import { sanitizeVideoDescription } from './danmaku';
import { md5 } from './md5';
import { formatTimestamp } from './timestamps';
import type { Platform, SubtitleTrack, TranscriptSegment, TranscriptSource } from './types';

export interface ParsedVideoUrl {
  platform: Platform;
  videoId: string;
  rawId: string;
  bvid?: string;
  aid?: string;
  page?: number;
}

export function parseVideoUrl(urlString: string): ParsedVideoUrl | null {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();

  // YouTube
  if (host === 'youtu.be') {
    const id = url.pathname.replace(/^\/+/, '').split('/')[0];
    if (id && /^[a-zA-Z0-9_-]{6,}$/.test(id)) {
      return { platform: 'youtube', videoId: id, rawId: id };
    }
    return null;
  }

  if (host.endsWith('youtube.com')) {
    if (url.pathname === '/watch') {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{6,}$/.test(v)) {
        return { platform: 'youtube', videoId: v, rawId: v };
      }
    }
    const shortsMatch = url.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{6,})/);
    if (shortsMatch) {
      return { platform: 'youtube', videoId: shortsMatch[1], rawId: shortsMatch[1] };
    }
    const liveMatch = url.pathname.match(/^\/live\/([a-zA-Z0-9_-]{6,})/);
    if (liveMatch) {
      return { platform: 'youtube', videoId: liveMatch[1], rawId: liveMatch[1] };
    }
    return null;
  }

  // Bilibili
  if (host.endsWith('bilibili.com')) {
    const bvMatch = url.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
    if (bvMatch) {
      const bvid = bvMatch[1];
      const pRaw = Number.parseInt(url.searchParams.get('p') || '1', 10);
      const page = Number.isFinite(pRaw) && pRaw > 0 ? pRaw : 1;
      const videoId = page > 1 ? `${bvid}_p${page}` : bvid;
      return { platform: 'bilibili', videoId, rawId: bvid, bvid, page };
    }

    const avMatch = url.pathname.match(/\/video\/av(\d+)/i);
    if (avMatch) {
      const aid = avMatch[1];
      const pRaw = Number.parseInt(url.searchParams.get('p') || '1', 10);
      const page = Number.isFinite(pRaw) && pRaw > 0 ? pRaw : 1;
      const rawId = `av${aid}`;
      const videoId = page > 1 ? `${rawId}_p${page}` : rawId;
      return { platform: 'bilibili', videoId, rawId, aid, page };
    }

    const bangumiMatch = url.pathname.match(/\/bangumi\/play\/((?:ep|ss)\d+)/i);
    if (bangumiMatch) {
      const id = bangumiMatch[1];
      return { platform: 'bilibili', videoId: id, rawId: id, page: 1 };
    }

    // Watch Later / Medialist / Collection URLs: /list/watchlater?bvid=BV1xx&p=2
    const queryBvid = url.searchParams.get('bvid');
    if (queryBvid && /^BV[0-9A-Za-z]+$/i.test(queryBvid)) {
      const pRaw = Number.parseInt(url.searchParams.get('p') || '1', 10);
      const page = Number.isFinite(pRaw) && pRaw > 0 ? pRaw : 1;
      const videoId = page > 1 ? `${queryBvid}_p${page}` : queryBvid;
      return { platform: 'bilibili', videoId, rawId: queryBvid, bvid: queryBvid, page };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// YouTube Caption Extraction & Parsing
// ---------------------------------------------------------------------------

function safeFromCodePoint(codePoint: number, fallback: string): string {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return fallback;
  }
  return String.fromCodePoint(codePoint);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => safeFromCodePoint(Number.parseInt(hex, 16), match))
    .replace(/&#(\d+);/g, (match, dec) => safeFromCodePoint(Number.parseInt(dec, 10), match));
}

function cleanCaptionText(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/<[^>]+>/g, '')
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseYouTubeJson3(data: unknown): TranscriptSegment[] {
  if (!data || typeof data !== 'object') return [];
  const events = (data as { events?: unknown[] }).events;
  if (!Array.isArray(events)) return [];

  const segments: TranscriptSegment[] = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const event = ev as {
      tStartMs?: number;
      dDurationMs?: number;
      segs?: Array<{ utf8?: string }>;
    };
    if (!Array.isArray(event.segs) || typeof event.tStartMs !== 'number') continue;

    const rawText = event.segs.map((s) => s?.utf8 ?? '').join('');
    const text = cleanCaptionText(rawText);
    if (!text) continue;

    const start = Math.max(0, event.tStartMs / 1000);
    const durSec = typeof event.dDurationMs === 'number' && event.dDurationMs > 0 ? event.dDurationMs / 1000 : 2.5;
    const end = start + durSec;

    // Deduplicate rolling ASR captions that repeat exact previous text within 1s
    const prev = segments[segments.length - 1];
    if (prev && prev.text === text && Math.abs(prev.start - start) < 1.0) {
      prev.end = Math.max(prev.end, end);
      continue;
    }

    segments.push({ start, end, text });
  }

  return normalizeSegments(segments);
}

export function parseYouTubeXml(xml: string): TranscriptSegment[] {
  if (!xml || typeof xml !== 'string') return [];
  const segments: TranscriptSegment[] = [];

  // Format 1: <text start="1.23" dur="4.56">Hello</text>
  const textTagRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  for (const m of xml.matchAll(textTagRe)) {
    const attrs = m[1];
    const startMatch = attrs.match(/start="([\d.]+)"/i);
    if (!startMatch) continue;
    const durMatch = attrs.match(/dur="([\d.]+)"/i);
    const start = Number.parseFloat(startMatch[1]);
    const dur = durMatch ? Number.parseFloat(durMatch[1]) : 2.5;
    const text = cleanCaptionText(m[2]);
    if (text && Number.isFinite(start)) {
      segments.push({ start, end: start + (Number.isFinite(dur) ? dur : 2.5), text });
    }
  }

  if (segments.length > 0) {
    return normalizeSegments(segments);
  }

  // Format 2: srv3 / timedtext <p t="1230" d="4560"><s>Hello</s></p>
  const pTagRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  for (const m of xml.matchAll(pTagRe)) {
    const attrs = m[1];
    const tMatch = attrs.match(/\bt="(\d+)"/i);
    if (!tMatch) continue;
    const dMatch = attrs.match(/\bd="(\d+)"/i);
    const start = Number.parseInt(tMatch[1], 10) / 1000;
    const dur = dMatch ? Number.parseInt(dMatch[1], 10) / 1000 : 2.5;
    const text = cleanCaptionText(m[2]);
    if (text && Number.isFinite(start)) {
      segments.push({ start, end: start + dur, text });
    }
  }

  return normalizeSegments(segments);
}

function parseVttTimestampToSeconds(ts: string): number {
  const parts = ts.replace(',', '.').split(':');
  if (parts.length === 3) {
    return Number.parseInt(parts[0], 10) * 3600 + Number.parseInt(parts[1], 10) * 60 + Number.parseFloat(parts[2]);
  }
  if (parts.length === 2) {
    return Number.parseInt(parts[0], 10) * 60 + Number.parseFloat(parts[1]);
  }
  return Number.parseFloat(parts[0]);
}

export function parseYouTubeVtt(vtt: string): TranscriptSegment[] {
  if (!vtt || typeof vtt !== 'string') return [];
  const lines = vtt.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const tsRe = /((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/;
  const segments: TranscriptSegment[] = [];

  let i = 0;
  while (i < lines.length) {
    const match = lines[i].trim().match(tsRe);
    if (!match) {
      i += 1;
      continue;
    }

    const start = parseVttTimestampToSeconds(match[1]);
    const end = parseVttTimestampToSeconds(match[2]);
    i += 1;

    const cueLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== '') {
      const cleaned = cleanCaptionText(lines[i]);
      if (cleaned) cueLines.push(cleaned);
      i += 1;
    }

    if (cueLines.length === 0 || !Number.isFinite(start)) continue;

    // Strip repeated rolling ASR header line when YouTube repeats previous cue on line 1
    const prev = segments[segments.length - 1];
    const text =
      prev && cueLines.length >= 2 && cueLines[0] === prev.text
        ? cueLines.slice(1).join(' ').trim()
        : cueLines.join(' ').trim();

    if (!text) continue;
    if (prev && prev.text === text && start <= prev.end + 0.6) {
      prev.end = Math.max(prev.end, Number.isFinite(end) ? end : start + 2);
      continue;
    }

    segments.push({
      start: Math.max(0, start),
      end: Math.max(start, Number.isFinite(end) ? end : start + 2.5),
      text,
    });
  }

  return normalizeSegments(segments);
}

/**
 * Build a YouTube timedtext URL while strictly preserving all query params
 * (including `pot`, `signature`, `expire`, `caps`, `lang`, `kind`, etc.).
 */
export function buildYouTubeTimedtextUrl(
  baseUrl: string,
  fmt?: 'json3' | 'srv3' | 'vtt'
): string {
  try {
    const u = new URL(baseUrl, 'https://www.youtube.com');
    if (fmt) {
      u.searchParams.set('fmt', fmt);
    }
    return u.toString();
  } catch {
    if (!fmt) return baseUrl;
    return baseUrl.includes('fmt=')
      ? baseUrl.replace(/fmt=[^&]+/, `fmt=${fmt}`)
      : `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}fmt=${fmt}`;
  }
}

export function buildYouTubeTimedtextCandidates(trackUrl: string): string[] {
  const candidates = [
    buildYouTubeTimedtextUrl(trackUrl, 'json3'),
    buildYouTubeTimedtextUrl(trackUrl),
    buildYouTubeTimedtextUrl(trackUrl, 'srv3'),
    buildYouTubeTimedtextUrl(trackUrl, 'vtt'),
  ];
  return Array.from(new Set(candidates.filter(Boolean)));
}

export function parseYouTubeCaptionPayload(rawBody: string): TranscriptSegment[] {
  if (!rawBody || !rawBody.trim()) return [];
  const trimmed = rawBody.trim();
  if (trimmed.startsWith('{')) {
    try {
      const segs = parseYouTubeJson3(JSON.parse(trimmed));
      if (segs.length > 0) return segs;
    } catch {
      // fall through to other parsers
    }
  }
  if (trimmed.includes('<text') || trimmed.includes('<p ')) {
    const segs = parseYouTubeXml(trimmed);
    if (segs.length > 0) return segs;
  }
  if (trimmed.startsWith('WEBVTT') || trimmed.includes('-->')) {
    const segs = parseYouTubeVtt(trimmed);
    if (segs.length > 0) return segs;
  }
  return [];
}

interface RawYtCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  vssId?: string;
  name?: { simpleText?: string; runs?: Array<{ text?: string }> };
}

interface RawYtPlayerResponse {
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    shortDescription?: string;
    lengthSeconds?: string;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: RawYtCaptionTrack[];
    };
  };
}

export function extractTracksFromYtPlayerResponse(playerResponse: unknown): {
  tracks: SubtitleTrack[];
  videoId?: string;
  title?: string;
  author?: string;
  description?: string;
  duration?: number;
} {
  if (!playerResponse || typeof playerResponse !== 'object') {
    return { tracks: [] };
  }
  const resp = playerResponse as RawYtPlayerResponse;
  const rawTracks = resp.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  const tracks: SubtitleTrack[] = [];

  if (Array.isArray(rawTracks)) {
    for (let i = 0; i < rawTracks.length; i++) {
      const t = rawTracks[i];
      if (!t?.baseUrl) continue;
      const isAuto = t.kind === 'asr' || (t.vssId?.startsWith('a.') ?? false);
      const nameText =
        t.name?.simpleText ||
        t.name?.runs?.map((r) => r.text ?? '').join('') ||
        t.languageCode ||
        `Track ${i + 1}`;
      const languageCode = t.languageCode || 'unknown';
      tracks.push({
        id: t.vssId || `${languageCode}-${isAuto ? 'asr' : 'manual'}-${i}`,
        label: isAuto && !nameText.includes('自动') && !nameText.toLowerCase().includes('auto')
          ? `${nameText} (自动生成)`
          : nameText,
        languageCode,
        url: t.baseUrl,
        isAuto,
        source: isAuto ? 'youtube-auto' : 'youtube-official',
      });
    }
  }

  const lengthSeconds = resp.videoDetails?.lengthSeconds
    ? Number.parseFloat(resp.videoDetails.lengthSeconds)
    : undefined;

  const description = sanitizeVideoDescription(resp.videoDetails?.shortDescription);

  return {
    tracks,
    videoId: resp.videoDetails?.videoId,
    title: resp.videoDetails?.title,
    author: resp.videoDetails?.author,
    ...(description ? { description } : {}),
    duration: Number.isFinite(lengthSeconds) ? lengthSeconds : undefined,
  };
}

function extractBalancedJsonObject(source: string, startBraceIndex: number): string | null {
  if (source[startBraceIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(startBraceIndex, i + 1);
      }
    }
  }
  return null;
}

export function extractYouTubePlayerResponseFromHtml(html: string): RawYtPlayerResponse | null {
  const markers = [
    'var ytInitialPlayerResponse = ',
    'window["ytInitialPlayerResponse"] = ',
    'ytInitialPlayerResponse = ',
  ];

  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const braceIdx = html.indexOf('{', idx + marker.length);
    if (braceIdx === -1) continue;
    const jsonStr = extractBalancedJsonObject(html, braceIdx);
    if (!jsonStr) continue;
    try {
      return JSON.parse(jsonStr) as RawYtPlayerResponse;
    } catch {
      continue;
    }
  }
  return null;
}

export function pickPreferredSubtitleTrack(tracks: SubtitleTrack[]): SubtitleTrack | null {
  if (tracks.length === 0) return null;

  const scoreTrack = (t: SubtitleTrack): number => {
    const lang = t.languageCode.toLowerCase();
    let score = t.isAuto ? 0 : 100;
    if (lang === 'zh-cn' || lang === 'zh-hans' || lang === 'ai-zh' || lang === 'zh') score += 50;
    else if (lang.startsWith('zh')) score += 45;
    else if (lang === 'en' || lang.startsWith('en-')) score += 30;
    else score += 10;
    return score;
  };

  return [...tracks].sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
}

// ---------------------------------------------------------------------------
// Bilibili WBI Signing & Subtitle Parsing
// ---------------------------------------------------------------------------

export const BILIBILI_MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

export function extractWbiKeyFromUrl(url: string): string {
  const segment = url.split('/').pop() ?? '';
  const dotIdx = segment.indexOf('.');
  return dotIdx >= 0 ? segment.slice(0, dotIdx) : segment;
}

export function getBilibiliMixinKey(imgKey: string, subKey: string): string {
  const combined = imgKey + subKey;
  return BILIBILI_MIXIN_KEY_ENC_TAB.map((idx) => combined[idx] ?? '')
    .join('')
    .slice(0, 32);
}

export function signBilibiliWbiParams(
  params: Record<string, string | number>,
  imgKey: string,
  subKey: string,
  wtsSeconds?: number
): string {
  const mixinKey = getBilibiliMixinKey(imgKey, subKey);
  const wts = wtsSeconds ?? Math.floor(Date.now() / 1000);
  const fullParams: Record<string, string> = {};

  for (const [k, v] of Object.entries(params)) {
    fullParams[k] = String(v).replace(/[!'()*]/g, '');
  }
  fullParams.wts = String(wts);

  const query = Object.keys(fullParams)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(fullParams[key]).replace(/\+/g, '%20')}`)
    .join('&');

  const wRid = md5(query + mixinKey);
  return `${query}&w_rid=${wRid}`;
}

export interface RawBilibiliSubtitleItem {
  id?: number | string;
  id_str?: string;
  lan?: string;
  lan_doc?: string;
  subtitle_url?: string;
  ai_type?: number;
}

export function parseBilibiliTrackList(rawList: unknown): SubtitleTrack[] {
  if (!Array.isArray(rawList)) return [];
  const tracks: SubtitleTrack[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] as RawBilibiliSubtitleItem;
    if (!item?.subtitle_url) continue;
    const url = item.subtitle_url.startsWith('//')
      ? `https:${item.subtitle_url}`
      : item.subtitle_url.startsWith('http')
        ? item.subtitle_url
        : `https://${item.subtitle_url}`;
    const lan = item.lan || `track-${i}`;
    const isAi = lan.startsWith('ai-') || item.ai_type === 1;
    const label = item.lan_doc || lan;
    tracks.push({
      id: item.id_str || String(item.id ?? `${lan}-${i}`),
      label,
      languageCode: lan,
      url,
      isAuto: isAi,
      source: isAi ? 'bilibili-ai' : 'bilibili-cc',
    });
  }
  return tracks;
}

export function parseBilibiliSubtitleBody(data: unknown): TranscriptSegment[] {
  if (!data || typeof data !== 'object') return [];
  const body = (data as { body?: unknown[] }).body;
  if (!Array.isArray(body)) return [];

  const segments: TranscriptSegment[] = [];
  for (const row of body) {
    if (!row || typeof row !== 'object') continue;
    const item = row as { from?: number; to?: number; content?: string };
    if (typeof item.from !== 'number') continue;
    const text = cleanCaptionText(item.content ?? '');
    if (!text) continue;
    const start = Math.max(0, item.from);
    const end = typeof item.to === 'number' && item.to >= start ? item.to : start + 2;
    segments.push({ start, end, text });
  }
  return normalizeSegments(segments);
}

// ---------------------------------------------------------------------------
// Normalization & Context Budgeting
// ---------------------------------------------------------------------------

export function normalizeSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  const sorted = [...segments]
    .filter((s) => Number.isFinite(s.start) && s.text.trim().length > 0)
    .sort((a, b) => a.start - b.start);

  const normalized: TranscriptSegment[] = [];
  for (const seg of sorted) {
    const start = Math.max(0, Number(seg.start.toFixed(2)));
    const end = Math.max(start, Number((Number.isFinite(seg.end) ? seg.end : start + 2).toFixed(2)));
    normalized.push({ start, end, text: seg.text.trim() });
  }
  return normalized;
}

export function formatTranscriptPlainText(segments: TranscriptSegment[]): string {
  return segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`).join('\n');
}

export interface TranscriptContextResult {
  text: string;
  truncated: boolean;
  originalChars: number;
  finalChars: number;
  coverageNote?: string;
}

/**
 * Compact timestamped segments into readable timestamped blocks and enforce
 * a character budget so long videos (e.g. 2-hour podcasts) stay inside model limits
 * while preserving timeline coverage from beginning to end.
 */
export function buildTranscriptPromptContext(
  segments: TranscriptSegment[],
  options?: { maxChars?: number; groupSeconds?: number }
): TranscriptContextResult {
  const maxChars = options?.maxChars ?? 28_000;
  const groupSeconds = options?.groupSeconds ?? 25;

  if (segments.length === 0) {
    return { text: '', truncated: false, originalChars: 0, finalChars: 0 };
  }

  // Step 1: Group consecutive short segments into ~groupSeconds timestamped lines
  const lines: string[] = [];
  let bucketStart = segments[0].start;
  let bucketTexts: string[] = [];

  const flushBucket = () => {
    if (bucketTexts.length === 0) return;
    lines.push(`[${formatTimestamp(bucketStart)}] ${bucketTexts.join(' ')}`);
    bucketTexts = [];
  };

  for (const seg of segments) {
    if (bucketTexts.length > 0 && seg.start - bucketStart >= groupSeconds) {
      flushBucket();
      bucketStart = seg.start;
    }
    if (bucketTexts.length === 0) {
      bucketStart = seg.start;
    }
    bucketTexts.push(seg.text);
  }
  flushBucket();

  const fullText = lines.join('\n');
  const originalChars = fullText.length;

  if (originalChars <= maxChars) {
    return {
      text: fullText,
      truncated: false,
      originalChars,
      finalChars: originalChars,
    };
  }

  // Step 2: Uniformly sample lines across the timeline (always keeping first and last lines)
  const targetChars = Math.max(400, maxChars - 180);
  const avgLineLen = Math.max(20, originalChars / lines.length);
  const estimatedKeep = Math.max(2, Math.min(lines.length, Math.floor(targetChars / avgLineLen)));

  const selectedIndices = new Set<number>([0, lines.length - 1]);
  if (estimatedKeep > 2) {
    const step = (lines.length - 1) / (estimatedKeep - 1);
    for (let i = 1; i < estimatedKeep - 1; i++) {
      selectedIndices.add(Math.round(i * step));
    }
  }

  const ordered = Array.from(selectedIndices).sort((a, b) => a - b);
  const keptLines: string[] = [];
  let currentChars = 0;

  for (let i = 0; i < ordered.length; i++) {
    const idx = ordered[i];
    const prevIdx = i > 0 ? ordered[i - 1] : -1;
    const prefix = prevIdx >= 0 && idx - prevIdx > 1 ? '...\n' : '';
    const line = lines[idx];
    const addition = (keptLines.length > 0 ? '\n' : '') + prefix + line;

    if (currentChars + addition.length > targetChars) {
      if (keptLines.length === 0) {
        keptLines.push(line.slice(0, targetChars));
        currentChars = keptLines[0].length;
      }
      break;
    }
    keptLines.push(prefix + line);
    currentChars += addition.length;
  }

  const coverageNote = `（提示：原视频字幕较长，共 ${originalChars} 字符，已按时间轴均匀压缩采样至约 ${currentChars} 字符以覆盖全片起止内容）`;
  const finalText = `${coverageNote}\n\n${keptLines.join('\n')}`;

  return {
    text: finalText,
    truncated: true,
    originalChars,
    finalChars: finalText.length,
    coverageNote,
  };
}

export interface FocusedTranscriptWindowResult {
  text: string;
  startSec: number;
  endSec: number;
  segmentCount: number;
  truncated: boolean;
}

/**
 * Extract a high-detail timestamped transcript excerpt around `currentTime`
 * (default: [currentTime - 90s, currentTime + 20s]), trimming from the edges
 * farthest from `currentTime` if the excerpt exceeds `maxChars`.
 */
export function extractFocusedTranscriptWindow(
  segments: TranscriptSegment[],
  currentTime: number,
  options?: {
    windowBeforeSec?: number;
    windowAfterSec?: number;
    maxChars?: number;
  }
): FocusedTranscriptWindowResult {
  const windowBeforeSec = options?.windowBeforeSec ?? 90;
  const windowAfterSec = options?.windowAfterSec ?? 20;
  const maxChars = options?.maxChars ?? 4_500;

  if (!Number.isFinite(currentTime) || currentTime < 0 || segments.length === 0) {
    return {
      text: '',
      startSec: 0,
      endSec: 0,
      segmentCount: 0,
      truncated: false,
    };
  }

  const startSec = Math.max(0, currentTime - windowBeforeSec);
  const endSec = currentTime + windowAfterSec;

  const matching = segments.filter((seg) => seg.end >= startSec && seg.start <= endSec);
  if (matching.length === 0) {
    return {
      text: '',
      startSec,
      endSec,
      segmentCount: 0,
      truncated: false,
    };
  }

  const entries = matching.map((seg) => ({
    line: `[${formatTimestamp(seg.start)}] ${seg.text}`,
    dist: Math.abs((seg.start + seg.end) / 2 - currentTime),
    start: seg.start,
  }));

  const fullText = entries.map((e) => e.line).join('\n');
  if (fullText.length <= maxChars) {
    return {
      text: fullText,
      startSec,
      endSec,
      segmentCount: entries.length,
      truncated: false,
    };
  }

  // Keep segments closest to currentTime within maxChars, then restore chronological order
  const byProximity = [...entries].sort((a, b) => a.dist - b.dist);
  const picked: typeof entries = [];
  let chars = 0;
  for (const item of byProximity) {
    const cost = item.line.length + (picked.length > 0 ? 1 : 0);
    if (chars + cost > maxChars) {
      if (picked.length === 0) {
        picked.push({ ...item, line: item.line.slice(0, maxChars) });
      }
      break;
    }
    picked.push(item);
    chars += cost;
  }

  picked.sort((a, b) => a.start - b.start);
  return {
    text: picked.map((e) => e.line).join('\n'),
    startSec,
    endSec,
    segmentCount: picked.length,
    truncated: true,
  };
}

// ---------------------------------------------------------------------------
// Transcript Quality & Incomplete AI Subtitle Detection
// ---------------------------------------------------------------------------

export type TranscriptQualityStatus = 'ok' | 'incomplete' | 'low_quality';

export interface TranscriptQualityDetails {
  coverageRatio?: number;
  coveredEndSec: number;
  durationSec?: number;
  spokenChars: number;
  musicSegmentRatio: number;
  isAutoOrAi: boolean;
}

export interface TranscriptQualityAssessment {
  status: TranscriptQualityStatus;
  reason: string;
  details: TranscriptQualityDetails;
}

const BRACKETED_NON_SPEECH_RE =
  /[\[【(（「『]\s*(?:[^\]】)）」』]{0,20}?(?:音乐|配乐|背景音乐|纯音乐|bgm|歌声|唱歌|掌声|鼓掌|笑声|欢呼声?|音效|片头曲?|片尾曲?|间奏|前奏|尾奏|静音|无声|空白|杂音|噪声|叹气|咳嗽|脚步声|环境音|music|background\s*music|singing|applause|cheering|laughter|laughing|chuckles?|giggles?|sighs?|cough(?:ing)?|inaudible|silence|sound\s*effect|sfx|intro|outro|instrumental)[^\]】)）」』]{0,12})\s*[\]】)）」』]/gi;

const MUSIC_NOTE_SYMBOL_RE = /[♪♫♬♩🎵🎶]/g;

const STANDALONE_NON_SPEECH_TOKEN_RE =
  /^(?:音乐|配乐|背景音乐|纯音乐|bgm|歌声|唱歌|掌声|鼓掌|笑声|欢呼声?|音效|片头曲?|片尾曲?|间奏|前奏|尾奏|静音|无声|空白|杂音|噪声|环境音|music|music\s*playing|background\s*music|singing|applause|cheering|laughter|laughing|chuckles?|giggles?|sighs?|cough(?:ing)?|inaudible|silence|sound\s*effect|sfx|intro|outro|instrumental)$/i;

const PUNCT_AND_SPACE_RE = /[\s\p{P}\p{S}]+/gu;

function isCompanionSttSource(source?: TranscriptSource | string | null): boolean {
  if (!source) return false;
  const s = String(source).trim().toLowerCase();
  return (
    s === 'local-mlx-whisper' ||
    s === 'cloud-stt' ||
    s.includes('mlx-whisper') ||
    s.includes('cloud-stt') ||
    s.includes('云端 stt') ||
    s.includes('本地 stt')
  );
}

function isPlatformAutoOrAiSource(source?: TranscriptSource | string | null): boolean {
  if (!source || isCompanionSttSource(source)) return false;
  const s = String(source).trim().toLowerCase();
  if (s === 'bilibili-ai' || s === 'youtube-auto') return true;
  return /\b(ai|asr|auto)\b|ai-|自动|b站\s*ai/i.test(s);
}

function analyzeSegmentSpeech(rawText: string): {
  spokenChars: number;
  isNonSpeech: boolean;
} {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    return { spokenChars: 0, isNonSpeech: false };
  }

  const hadMusicSymbol = MUSIC_NOTE_SYMBOL_RE.test(trimmed);
  MUSIC_NOTE_SYMBOL_RE.lastIndex = 0;

  // 1. Remove bracketed SFX/music markers like [音乐], 【掌声】, [Music]
  const withoutBrackets = trimmed.replace(BRACKETED_NON_SPEECH_RE, ' ');
  const hadBracketedMarker = withoutBrackets !== trimmed;

  // 2. Remove musical note symbols like ♪ ♫ 🎵
  const withoutNotes = withoutBrackets.replace(MUSIC_NOTE_SYMBOL_RE, ' ').trim();

  // 3. Check if remaining text is just a bare non-speech label (e.g. "♪ 音乐 ♪" -> "音乐")
  const candidateToken = withoutNotes.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '').trim();
  if (!candidateToken || STANDALONE_NON_SPEECH_TOKEN_RE.test(candidateToken)) {
    return {
      spokenChars: 0,
      isNonSpeech: hadMusicSymbol || hadBracketedMarker || candidateToken.length > 0,
    };
  }

  // 4. Strip punctuation & whitespace to count meaningful spoken characters
  const spokenOnly = candidateToken.replace(PUNCT_AND_SPACE_RE, '');
  if (spokenOnly.length === 0) {
    return {
      spokenChars: 0,
      isNonSpeech: hadMusicSymbol || hadBracketedMarker,
    };
  }

  return {
    spokenChars: spokenOnly.length,
    isNonSpeech: false,
  };
}

/**
 * Assesses whether a loaded platform subtitle track is complete & usable for AI summary/chat,
 * or appears severely truncated / mostly music & non-speech (common with Bilibili AI subtitles).
 * Never flags user-triggered Companion STT transcripts (`local-mlx-whisper` / `cloud-stt`).
 */
export function assessTranscriptQuality(
  segments: TranscriptSegment[],
  durationSec?: number | null,
  source?: TranscriptSource | string | null
): TranscriptQualityAssessment {
  const validDuration =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : undefined;
  const isAutoOrAi = isPlatformAutoOrAiSource(source);

  let spokenChars = 0;
  let nonSpeechCount = 0;
  let lastSpokenEndSec = 0;
  let lastAnyEndSec = 0;
  let firstAnyStartSec = Number.POSITIVE_INFINITY;

  for (const seg of segments) {
    if (!seg || typeof seg.text !== 'string') continue;
    const start = Number.isFinite(seg.start) && seg.start >= 0 ? seg.start : 0;
    const end = Number.isFinite(seg.end) && seg.end >= start ? seg.end : start;
    if (start < firstAnyStartSec) firstAnyStartSec = start;
    if (end > lastAnyEndSec) lastAnyEndSec = end;

    const analysis = analyzeSegmentSpeech(seg.text);
    spokenChars += analysis.spokenChars;
    if (analysis.spokenChars > 0) {
      if (end > lastSpokenEndSec) lastSpokenEndSec = end;
    } else if (analysis.isNonSpeech) {
      nonSpeechCount += 1;
    }
  }

  if (!Number.isFinite(firstAnyStartSec)) {
    firstAnyStartSec = 0;
  }

  const totalCount = segments.length;
  const musicSegmentRatio =
    totalCount > 0 ? Number((nonSpeechCount / totalCount).toFixed(4)) : 0;
  const coveredEndSec =
    lastSpokenEndSec > 0 ? Math.round(lastSpokenEndSec) : Math.round(lastAnyEndSec);
  const coverageRatio =
    validDuration !== undefined
      ? Number(Math.min(1, Math.max(0, lastSpokenEndSec / validDuration)).toFixed(4))
      : undefined;

  const details: TranscriptQualityDetails = {
    coverageRatio,
    coveredEndSec,
    durationSec: validDuration !== undefined ? Math.round(validDuration) : undefined,
    spokenChars,
    musicSegmentRatio,
    isAutoOrAi,
  };

  // Never re-prompt on transcripts already extracted via Companion STT
  if (isCompanionSttSource(source)) {
    return {
      status: 'ok',
      reason: '',
      details,
    };
  }

  if (totalCount === 0) {
    return {
      status: 'incomplete',
      reason: '字幕内容为空',
      details,
    };
  }

  const totalSpanSec = Math.max(0, lastAnyEndSec - firstAnyStartSec);

  const hasCoverageGap =
    validDuration !== undefined &&
    validDuration >= 60 &&
    (lastSpokenEndSec / validDuration < 0.45 ||
      (totalSpanSec / validDuration < 0.4 && validDuration - totalSpanSec > 45));

  const isMostlyMusic =
    musicSegmentRatio >= 0.55 &&
    spokenChars < 80 &&
    (validDuration !== undefined
      ? validDuration >= 30
      : lastAnyEndSec >= 20 || totalCount >= 5);

  const isExtremelySparse =
    validDuration !== undefined &&
    validDuration >= 45 &&
    (spokenChars < 30 || spokenChars / (validDuration / 60) < 12);

  if (!hasCoverageGap && !isMostlyMusic && !isExtremelySparse) {
    return {
      status: 'ok',
      reason: '',
      details,
    };
  }

  const reasonParts: string[] = [];
  if (hasCoverageGap && validDuration !== undefined) {
    const endLabel = formatTimestamp(lastAnyEndSec > 0 ? lastAnyEndSec : coveredEndSec);
    reasonParts.push(`仅覆盖至 ${endLabel}（视频总长 ${formatTimestamp(validDuration)}）`);
  }
  if (isExtremelySparse || (isMostlyMusic && spokenChars < 80)) {
    reasonParts.push(`有效语音仅 ${spokenChars} 字`);
  }
  if (isMostlyMusic) {
    reasonParts.push('包含大量配乐标注');
  }

  return {
    status: hasCoverageGap ? 'incomplete' : 'low_quality',
    reason: reasonParts.join('，'),
    details,
  };
}
