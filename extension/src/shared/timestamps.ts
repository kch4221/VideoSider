export function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    const hh = String(hours).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(/^[\[(【]|[\])】]$/g, '');
  const parts = cleaned.split(':');
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }
  if (!parts.every((p) => /^\d{1,2}$/.test(p))) {
    return null;
  }
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (parts.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

export interface TextSegmentToken {
  type: 'text' | 'timestamp';
  text: string;
  seconds?: number;
}

/**
 * Matches bracketed timestamps like [01:23], [1:02:03], 【01:23】, (01:23)
 * and range timestamps like [01:23 - 02:45] (captures the start timestamp).
 */
const TIMESTAMP_TOKEN_RE =
  /(?:\[|【|\()(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*[-–~至]\s*(\d{1,2}:\d{2}(?::\d{2})?))?(?:\]|】|\))/g;

export function tokenizeTimestamps(input: string): TextSegmentToken[] {
  const tokens: TextSegmentToken[] = [];
  let lastIndex = 0;

  for (const match of input.matchAll(TIMESTAMP_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ type: 'text', text: input.slice(lastIndex, idx) });
    }
    const startRaw = match[1];
    const endRaw = match[2];
    const seconds = parseTimestampToSeconds(startRaw);
    if (seconds !== null) {
      const display = endRaw ? `${startRaw}-${endRaw}` : startRaw;
      tokens.push({ type: 'timestamp', text: display, seconds });
    } else {
      tokens.push({ type: 'text', text: match[0] });
    }
    lastIndex = idx + match[0].length;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', text: input.slice(lastIndex) });
  }
  return tokens;
}
