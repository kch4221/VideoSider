import type { TranscriptSegment } from './types';

export interface DanmakuItem {
  timeSec: number;
  mode: number;
  text: string;
}

export interface DanmakuHighlight {
  timeSec: number;
  bucketStartSec: number;
  bucketEndSec: number;
  count: number;
  score: number;
  topPhrases: Array<{ text: string; count: number }>;
  samples: string[];
  /** Clean verbatim original danmaku lines prioritized for direct quoting */
  topLines?: string[];
}

export interface HotCommentItem {
  text: string;
  likes: number;
  author?: string;
}

export interface TranscriptHighlightWindow {
  timeSec: number;
  snippet: string;
}

const DANMAKU_TAG_RE = /<d\s+[^>]*p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi;
const URL_RE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|cn|tv|net|org)\b)/i;
const PURE_SYMBOL_OR_DIGIT_RE = /^[\s\p{P}\p{S}\d]+$/u;
const REPEATED_SINGLE_CHAR_RE = /^(.)\1{4,}$/u;
const CLASSIC_NUMERIC_MEME_RE = /^(?:233+|666+|555+|888+|999+|2333+w*)$/i;
const LAUGH_REPEAT_RE = /^(?:哈{2,}|嘿{2,}|嘻{2,}|呵呵+|草{2,}|w{3,})$/i;
const EXPRESSIVE_TEXT_RE = /[?!？！…—]|但是|不过|结果|竟然|居然|反转|离谱|厉害|震惊|终于|千万|记住|关键|核心|but|however|actually|wait|wow|crazy|insane/i;

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function parseBilibiliDanmakuXml(xml: string): DanmakuItem[] {
  if (!xml || typeof xml !== 'string') return [];
  const items: DanmakuItem[] = [];
  DANMAKU_TAG_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = DANMAKU_TAG_RE.exec(xml)) !== null) {
    const attrs = match[1].split(',');
    const timeSec = parseFloat(attrs[0]);
    if (!Number.isFinite(timeSec) || timeSec < 0) continue;
    const mode = parseInt(attrs[1] ?? '1', 10) || 1;
    const text = decodeXmlEntities(match[2]).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    items.push({ timeSec, mode, text });
  }
  return items;
}

export function normalizeDanmakuForClustering(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/哈{3,}/g, '哈哈哈')
    .replace(/233+/g, '2333')
    .replace(/6{3,}/g, '666')
    .replace(/草{2,}/g, '草')
    .replace(/w{3,}/g, 'www')
    .replace(/？{2,}/g, '？')
    .replace(/!{2,}/g, '!')
    .replace(/！{2,}/g, '！')
    .replace(/[~～·•.,。，、：:;；!！?？'"“”‘’()（）[\]【】]+/g, '')
    .trim();
}

export function sanitizeDanmakuQuote(rawText: string): string {
  return (rawText || '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isGenericFillerDanmaku(rawText: string): boolean {
  const compact = sanitizeDanmakuQuote(rawText).replace(/\s+/g, '');
  if (!compact) return true;
  return CLASSIC_NUMERIC_MEME_RE.test(compact) || LAUGH_REPEAT_RE.test(compact);
}

export function isNoiseDanmaku(rawText: string): boolean {
  const text = sanitizeDanmakuQuote(rawText);
  if (text.length <= 1) return true;
  if (URL_RE.test(text)) return true;
  if (text.length > 60) return true;
  const compact = text.replace(/\s+/g, '');
  if (CLASSIC_NUMERIC_MEME_RE.test(compact) || LAUGH_REPEAT_RE.test(compact)) {
    return false;
  }
  if (PURE_SYMBOL_OR_DIGIT_RE.test(text)) return true;
  if (REPEATED_SINGLE_CHAR_RE.test(compact)) return true;
  return false;
}

function clampHighlightTime(timeSec: number, durationSec?: number): number {
  const rounded = Math.round(timeSec);
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 30) {
    return Math.max(6, Math.min(Math.round(durationSec) - 5, rounded));
  }
  return Math.max(0, rounded);
}

export interface SelectDanmakuHighlightsOptions {
  durationSec?: number;
  targetCount: number;
  minGapSec: number;
  bucketSizeSec?: number;
}

export function selectDanmakuHighlights(
  items: DanmakuItem[],
  options: SelectDanmakuHighlightsOptions
): DanmakuHighlight[] {
  const targetCount = Math.max(0, Math.floor(options.targetCount));
  if (targetCount === 0 || !Array.isArray(items) || items.length === 0) return [];

  const bucketSize = Math.max(5, options.bucketSizeSec ?? 15);
  const minGapSec = Math.max(0, options.minGapSec);

  interface BucketAcc {
    idx: number;
    items: DanmakuItem[];
    clusters: Map<string, { count: number; rep: string }>;
  }

  const buckets = new Map<number, BucketAcc>();

  for (const item of items) {
    if (!item || !Number.isFinite(item.timeSec) || item.timeSec < 0) continue;
    if (
      typeof options.durationSec === 'number' &&
      Number.isFinite(options.durationSec) &&
      options.durationSec > 0 &&
      item.timeSec > options.durationSec + 2
    ) {
      continue;
    }
    const cleanText = sanitizeDanmakuQuote(item.text);
    if (isNoiseDanmaku(cleanText)) continue;

    const idx = Math.floor(item.timeSec / bucketSize);
    let bucket = buckets.get(idx);
    if (!bucket) {
      bucket = { idx, items: [], clusters: new Map() };
      buckets.set(idx, bucket);
    }
    bucket.items.push({ ...item, text: cleanText });

    const norm = normalizeDanmakuForClustering(cleanText);
    const key = norm || cleanText.toLowerCase();
    const existing = bucket.clusters.get(key);
    if (existing) {
      existing.count += 1;
      if (cleanText.length < existing.rep.length && cleanText.length >= 2) {
        existing.rep = cleanText;
      }
    } else {
      bucket.clusters.set(key, { count: 1, rep: cleanText });
    }
  }

  const candidates: DanmakuHighlight[] = [];
  for (const bucket of buckets.values()) {
    const count = bucket.items.length;
    if (count === 0) continue;

    const repeated = Array.from(bucket.clusters.values())
      .filter((c) => c.count >= 2)
      .sort((a, b) => b.count - a.count);

    const repeatedConsensusBonus = repeated.reduce((sum, c) => sum + (c.count - 1), 0);
    const score = Number((count + repeatedConsensusBonus * 1.5).toFixed(2));

    const sortedTimes = bucket.items.map((x) => x.timeSec).sort((a, b) => a - b);
    const medianTime = sortedTimes[Math.floor(sortedTimes.length / 2)];

    const topPhrases = repeated.slice(0, 3).map((c) => ({ text: c.rep, count: c.count }));
    const sampleSet = new Set<string>();
    for (const p of topPhrases) sampleSet.add(p.text);
    for (const it of bucket.items) {
      if (sampleSet.size >= 5) break;
      sampleSet.add(it.text);
    }

    // Build punchy verbatim original danmaku lines:
    // prioritize repeated substantive quotes -> punchy single-occurrence lines -> repeated generic laughs/memes
    const rankedClusters = Array.from(bucket.clusters.entries())
      .map(([normKey, c]) => {
        const generic = isGenericFillerDanmaku(c.rep);
        const len = c.rep.length;
        const idealLenBonus = len >= 3 && len <= 22 ? 2 : len <= 28 ? 1 : 0;
        const expressiveBonus = EXPRESSIVE_TEXT_RE.test(c.rep) ? 1.5 : 0;
        const repeatBonus = c.count >= 2 ? 4 + Math.min(8, c.count * 1.2) : 0;
        const punchScore = repeatBonus + idealLenBonus + expressiveBonus;
        return { normKey, text: c.rep, count: c.count, generic, punchScore };
      })
      .sort(
        (a, b) =>
          Number(a.generic) - Number(b.generic) ||
          b.punchScore - a.punchScore ||
          b.count - a.count ||
          a.text.length - b.text.length
      );

    const topLines: string[] = [];
    const seenLineKeys = new Set<string>();
    for (const rc of rankedClusters) {
      if (topLines.length >= 5) break;
      if (seenLineKeys.has(rc.normKey)) continue;
      if (rc.text.length > 30) continue;
      seenLineKeys.add(rc.normKey);
      topLines.push(rc.text);
    }

    candidates.push({
      timeSec: clampHighlightTime(medianTime, options.durationSec),
      bucketStartSec: bucket.idx * bucketSize,
      bucketEndSec: (bucket.idx + 1) * bucketSize,
      count,
      score,
      topPhrases,
      samples: Array.from(sampleSet),
      topLines,
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.count - a.count || a.timeSec - b.timeSec);

  const selected: DanmakuHighlight[] = [];
  for (const cand of candidates) {
    if (selected.length >= targetCount) break;
    if (selected.some((picked) => Math.abs(cand.timeSec - picked.timeSec) < minGapSec)) {
      continue;
    }
    selected.push(cand);
  }

  return selected.sort((a, b) => a.timeSec - b.timeSec);
}

interface BilibiliReplyNode {
  rpid?: number | string;
  like?: number;
  content?: { message?: string };
  member?: { uname?: string };
}

export function extractBilibiliHotComments(apiJson: unknown, limit = 8): HotCommentItem[] {
  if (!apiJson || typeof apiJson !== 'object') return [];
  const data = (apiJson as { data?: Record<string, unknown> }).data;
  if (!data || typeof data !== 'object') return [];

  const buckets = [data.top_replies, data.hots, data.replies];
  const seenKeys = new Set<string>();
  const comments: HotCommentItem[] = [];

  for (const list of buckets) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const node = raw as BilibiliReplyNode;
      const msg = typeof node.content?.message === 'string'
        ? node.content.message.replace(/\s+/g, ' ').trim()
        : '';
      if (msg.length < 4) continue;
      const truncated = msg.length > 120 ? `${msg.slice(0, 117)}...` : msg;
      const dedupeKey = node.rpid !== undefined ? `id:${node.rpid}` : `tx:${truncated}`;
      if (seenKeys.has(dedupeKey) || seenKeys.has(`tx:${truncated}`)) continue;
      seenKeys.add(dedupeKey);
      seenKeys.add(`tx:${truncated}`);

      const likes = typeof node.like === 'number' && Number.isFinite(node.like) ? Math.max(0, node.like) : 0;
      const author = typeof node.member?.uname === 'string' ? node.member.uname.trim() : undefined;
      comments.push({ text: truncated, likes, author });
    }
  }

  comments.sort((a, b) => b.likes - a.likes);
  return comments.slice(0, Math.max(0, limit));
}

export interface SelectTranscriptHighlightsOptions {
  durationSec?: number;
  targetCount: number;
  minGapSec: number;
}

export function selectYouTubeTranscriptHighlights(
  segments: TranscriptSegment[],
  options: SelectTranscriptHighlightsOptions
): TranscriptHighlightWindow[] {
  const targetCount = Math.max(0, Math.floor(options.targetCount));
  if (targetCount === 0 || !Array.isArray(segments) || segments.length === 0) return [];

  const valid = segments
    .filter((s) => s && Number.isFinite(s.start) && s.start >= 0 && typeof s.text === 'string' && s.text.trim().length > 0)
    .sort((a, b) => a.start - b.start);
  if (valid.length === 0) return [];

  const maxEnd = valid.reduce((acc, s) => Math.max(acc, Number.isFinite(s.end) ? s.end : s.start), 0);
  const effectiveDuration =
    typeof options.durationSec === 'number' && options.durationSec > maxEnd
      ? options.durationSec
      : Math.max(maxEnd, 30);

  const windowSize = 30;
  const minGapSec = Math.max(0, options.minGapSec);

  interface WindowAcc {
    idx: number;
    startSec: number;
    text: string;
    score: number;
  }

  const windowMap = new Map<number, { segs: TranscriptSegment[] }>();
  for (const seg of valid) {
    const idx = Math.floor(seg.start / windowSize);
    let w = windowMap.get(idx);
    if (!w) {
      w = { segs: [] };
      windowMap.set(idx, w);
    }
    w.segs.push(seg);
  }

  const windows: WindowAcc[] = [];
  for (const [idx, w] of windowMap.entries()) {
    const combined = w.segs.map((s) => s.text.trim()).join(' ').replace(/\s+/g, ' ').trim();
    if (combined.length < 10) continue;

    const snippet = combined.length > 180 ? `${combined.slice(0, 177)}...` : combined;
    const expressiveHits = (combined.match(new RegExp(EXPRESSIVE_TEXT_RE.source, 'gi')) ?? []).length;
    const numberHits = (combined.match(/\d+/g) ?? []).length;
    const densityScore = Math.min(3, combined.length / 60);
    const startSec = clampHighlightTime(w.segs[0].start, effectiveDuration);
    const score = Number((densityScore + expressiveHits * 1.4 + Math.min(2, numberHits * 0.5)).toFixed(2));

    windows.push({ idx, startSec, text: snippet, score });
  }

  if (windows.length === 0) return [];

  // Divide timeline into evenly spaced target bands so highlights span the whole video
  const picked: WindowAcc[] = [];
  const bandSize = effectiveDuration / Math.max(1, targetCount);

  for (let b = 0; b < targetCount; b++) {
    const bandStart = b * bandSize;
    const bandEnd = (b + 1) * bandSize;
    const bandCandidates = windows
      .filter((w) => w.startSec >= bandStart && w.startSec < bandEnd)
      .sort((a, b2) => b2.score - a.score);
    for (const cand of bandCandidates) {
      if (picked.every((p) => Math.abs(p.startSec - cand.startSec) >= minGapSec)) {
        picked.push(cand);
        break;
      }
    }
  }

  // Fill remaining slots with highest-scoring windows respecting minGapSec
  if (picked.length < targetCount) {
    const byScore = [...windows].sort((a, b) => b.score - a.score || a.startSec - b.startSec);
    for (const cand of byScore) {
      if (picked.length >= targetCount) break;
      if (picked.some((p) => p.idx === cand.idx)) continue;
      if (picked.some((p) => Math.abs(p.startSec - cand.startSec) < minGapSec)) continue;
      picked.push(cand);
    }
  }

  return picked
    .sort((a, b) => a.startSec - b.startSec)
    .map((w) => ({ timeSec: w.startSec, snippet: w.text }));
}
