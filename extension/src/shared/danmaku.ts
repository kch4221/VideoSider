import type { CompanionScheduleBudget } from './live2dSettings';
import { formatTimestamp } from './timestamps';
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
  spikeRatio?: number;
  leadingEdgeSec?: number;
  topPhrases: Array<{ text: string; count: number }>;
  samples: string[];
  /** Clean verbatim original danmaku lines prioritized for inspiration */
  topLines?: string[];
}

export interface DanmakuWindowBin {
  index: number;
  startSec: number;
  endSec: number;
  count: number;
  spikeRatio: number;
  consensusScore: number;
  densityScore: number;
  leadingEdgeSec: number;
  topPhrases: Array<{ text: string; count: number }>;
  samples: string[];
  topLines: string[];
}

export interface DanmakuHistogram {
  binSizeSec: number;
  durationSec: number;
  totalValidCount: number;
  baselinePerBin: number;
  bins: DanmakuWindowBin[];
}

export interface HotCommentItem {
  text: string;
  likes: number;
  author?: string;
}

export interface TranscriptHighlightWindow {
  timeSec: number;
  snippet: string;
  startSec?: number;
  endSec?: number;
  reactionSec?: number;
  timestampedLines?: string[];
}

export const MIN_USABLE_DANMAKU_COUNT = 5;
export const MIN_DANMAKU_WINDOWS = 2;
export const MAX_VIDEO_DESCRIPTION_CHARS = 480;
export const DEFAULT_TOP_COMMENTS_LIMIT = 10;
export const MAX_HOT_COMMENT_CHARS = 100;

const DANMAKU_TAG_RE = /<d\s+[^>]*p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi;
const URL_RE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|cn|tv|net|org)\b)/i;
const PURE_SYMBOL_OR_DIGIT_RE = /^[\s\p{P}\p{S}\d]+$/u;
const REPEATED_SINGLE_CHAR_RE = /^(.)\1{4,}$/u;
const CLASSIC_NUMERIC_MEME_RE = /^(?:233+|666+|555+|888+|999+|2333+w*)$/i;
const LAUGH_REPEAT_RE = /^(?:哈{2,}|嘿{2,}|嘻{2,}|呵呵+|草{2,}|w{3,})$/i;
const EXPRESSIVE_TEXT_RE =
  /[?!？！…—]|但是|不过|结果|竟然|居然|反转|离谱|厉害|震惊|终于|千万|记住|关键|核心|but|however|actually|wait|wow|crazy|insane/i;
const SUBTITLE_PUNCHLINE_RE =
  /[?!？！…—]|但是|不过|其实|结果|竟然|居然|反转|离谱|厉害|震惊|千万|记住|关键|核心|原来|以为|没想到|哈哈|笑死|翻车|绝了|离大谱|真的|太|绝对|肯定|暴涨|暴跌|为什么|怎么会/i;

export function computeAdaptiveDanmakuBinSizeSec(durationSec?: number): number {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return 10;
  }
  if (durationSec <= 600) return 10;
  if (durationSec <= 1800) return 15;
  if (durationSec <= 3600) return 20;
  return 30;
}

export function isDanmakuTooSparseForCompanion(params: {
  histogram: DanmakuHistogram;
  highlights: DanmakuHighlight[];
  budget: Pick<CompanionScheduleBudget, 'targetCues'>;
}): boolean {
  if (params.histogram.totalValidCount < MIN_USABLE_DANMAKU_COUNT) return true;
  if (params.histogram.bins.length < MIN_DANMAKU_WINDOWS) return true;
  if (params.highlights.length < Math.min(MIN_DANMAKU_WINDOWS, params.budget.targetCues)) {
    return true;
  }
  return false;
}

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
    return Math.max(4, Math.min(Math.round(durationSec) - 4, rounded));
  }
  return Math.max(0, rounded);
}

function clampSubtitleReactionTime(timeSec: number, effectiveDuration: number): number {
  const rounded = Math.round(timeSec);
  if (effectiveDuration > 30) {
    const upper = Math.max(4, Math.round(effectiveDuration) - 3);
    return Math.max(4, Math.min(upper, rounded));
  }
  const upper = Math.max(2, Math.round(effectiveDuration) - 1);
  return Math.max(2, Math.min(upper, rounded));
}

function binToHighlight(bin: DanmakuWindowBin): DanmakuHighlight {
  return {
    timeSec: bin.leadingEdgeSec,
    leadingEdgeSec: bin.leadingEdgeSec,
    bucketStartSec: bin.startSec,
    bucketEndSec: bin.endSec,
    count: bin.count,
    score: bin.densityScore,
    spikeRatio: bin.spikeRatio,
    topPhrases: bin.topPhrases,
    samples: bin.samples,
    topLines: bin.topLines,
  };
}

/**
 * Fast single-pass O(N) time-window density histogram over danmaku items.
 */
export function buildDanmakuHistogram(
  items: DanmakuItem[],
  options?: { durationSec?: number; binSizeSec?: number }
): DanmakuHistogram {
  let maxItemTime = 0;
  for (const item of items) {
    if (item && Number.isFinite(item.timeSec) && item.timeSec > maxItemTime) {
      maxItemTime = item.timeSec;
    }
  }
  const effDuration =
    typeof options?.durationSec === 'number' &&
    Number.isFinite(options.durationSec) &&
    options.durationSec > 0
      ? options.durationSec
      : Math.max(maxItemTime, 60);
  const bucketSize = Math.max(5, options?.binSizeSec ?? computeAdaptiveDanmakuBinSizeSec(effDuration));

  interface BucketAcc {
    idx: number;
    items: DanmakuItem[];
    clusters: Map<string, { count: number; rep: string }>;
  }

  const buckets = new Map<number, BucketAcc>();
  let totalValid = 0;

  for (const item of items) {
    if (!item || !Number.isFinite(item.timeSec) || item.timeSec < 0) continue;
    if (
      typeof options?.durationSec === 'number' &&
      Number.isFinite(options.durationSec) &&
      options.durationSec > 0 &&
      item.timeSec > options.durationSec + 2
    ) {
      continue;
    }
    const cleanText = sanitizeDanmakuQuote(item.text);
    if (isNoiseDanmaku(cleanText)) continue;

    totalValid += 1;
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

  const numTotalBins = Math.max(1, Math.ceil(effDuration / bucketSize));
  const baselinePerBin = Math.max(1, totalValid / numTotalBins);

  const bins: DanmakuWindowBin[] = [];
  for (const bucket of buckets.values()) {
    const count = bucket.items.length;
    if (count === 0) continue;

    const startSec = bucket.idx * bucketSize;
    const endSec = (bucket.idx + 1) * bucketSize;

    const repeated = Array.from(bucket.clusters.values())
      .filter((c) => c.count >= 2)
      .sort((a, b) => b.count - a.count);

    const maxClusterCount = repeated.length > 0 ? repeated[0].count : 1;
    const consensusBonus = repeated.reduce((sum, c) => sum + (c.count - 1), 0);
    const concentrationBonus = (maxClusterCount / count) * 2.0;
    const consensusScore = Number((consensusBonus * 1.6 + concentrationBonus).toFixed(2));
    const spikeRatio = Number((count / baselinePerBin).toFixed(2));
    const spikeBoost = Math.min(2.5, Math.max(0, spikeRatio - 1.0) * 0.45);
    const densityScore = Number((count * (1.0 + spikeBoost) + consensusScore).toFixed(2));

    // Leading-edge placement so the companion speaks as the burst starts rather than late
    const sortedTimes = bucket.items.map((x) => x.timeSec).sort((a, b) => a - b);
    const earlySample = sortedTimes[Math.floor(sortedTimes.length * 0.18)];
    const maxLead = startSec + Math.round(bucketSize * 0.35);
    const rawLead = Math.max(startSec, Math.min(maxLead, Math.round(earlySample - 1)));
    const leadingEdgeSec = clampHighlightTime(rawLead, effDuration);

    const topPhrases = repeated.slice(0, 3).map((c) => ({ text: c.rep, count: c.count }));
    const sampleSet = new Set<string>();
    for (const p of topPhrases) sampleSet.add(p.text);
    for (const it of bucket.items) {
      if (sampleSet.size >= 5) break;
      sampleSet.add(it.text);
    }

    const rankedClusters = Array.from(bucket.clusters.entries())
      .map(([normKey, c]) => {
        const generic = isGenericFillerDanmaku(c.rep);
        const len = c.rep.length;
        const idealLenBonus = len >= 3 && len <= 20 ? 2 : len <= 26 ? 1 : 0;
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

    bins.push({
      index: bucket.idx,
      startSec,
      endSec,
      count,
      spikeRatio,
      consensusScore,
      densityScore,
      leadingEdgeSec,
      topPhrases,
      samples: Array.from(sampleSet),
      topLines,
    });
  }

  bins.sort((a, b) => a.index - b.index);
  return {
    binSizeSec: bucketSize,
    durationSec: effDuration,
    totalValidCount: totalValid,
    baselinePerBin: Number(baselinePerBin.toFixed(2)),
    bins,
  };
}

/**
 * Selects peak windows via greedy non-maximum suppression enforcing `minGapSec`
 * (or `extremeSpikeMinGapSec` for extreme spikes) and favoring an early opening peak (<= 45s).
 */
export function selectPeakWindowsFromHistogram(
  histogram: DanmakuHistogram,
  options: {
    targetCount: number;
    minGapSec: number;
    extremeSpikeMinGapSec?: number;
    favorOpeningPeak?: boolean;
  }
): DanmakuHighlight[] {
  const safeTarget = Math.max(0, Math.floor(options.targetCount));
  if (safeTarget === 0 || histogram.bins.length === 0) return [];
  const safeGap = Math.max(0, options.minGapSec);
  const favorOpeningPeak = options.favorOpeningPeak ?? true;

  const ranked = [...histogram.bins].sort(
    (a, b) => b.densityScore - a.densityScore || b.count - a.count || a.leadingEdgeSec - b.leadingEdgeSec
  );

  const isExtremeSpike = (bin: DanmakuWindowBin) => bin.spikeRatio >= 2.8 && bin.count >= 8;
  const fitsGap = (cand: DanmakuWindowBin, existing: DanmakuWindowBin) => {
    const reqGap =
      options.extremeSpikeMinGapSec !== undefined &&
      options.extremeSpikeMinGapSec < safeGap &&
      (isExtremeSpike(cand) || isExtremeSpike(existing))
        ? Math.max(0, options.extremeSpikeMinGapSec)
        : safeGap;
    return Math.abs(cand.leadingEdgeSec - existing.leadingEdgeSec) >= reqGap;
  };

  const selected: DanmakuWindowBin[] = [];

  if (favorOpeningPeak && histogram.durationSec >= 40 && safeTarget >= 2) {
    const openingThreshold = Math.max(2, Math.ceil(histogram.baselinePerBin * 0.7));
    const openingCandidates = ranked.filter(
      (b) => b.leadingEdgeSec >= 4 && b.leadingEdgeSec <= 45 && b.count >= openingThreshold
    );
    if (openingCandidates.length > 0) {
      selected.push(openingCandidates[0]);
    } else {
      const anyOpening = ranked.filter((b) => b.leadingEdgeSec >= 4 && b.leadingEdgeSec <= 45);
      if (anyOpening.length > 0) {
        selected.push(anyOpening[0]);
      }
    }
  }

  for (const cand of ranked) {
    if (selected.length >= safeTarget) break;
    if (selected.some((p) => p.index === cand.index)) continue;
    if (selected.some((p) => !fitsGap(cand, p))) continue;
    selected.push(cand);
  }

  return selected
    .sort((a, b) => a.leadingEdgeSec - b.leadingEdgeSec)
    .map(binToHighlight);
}

export interface SelectDanmakuHighlightsOptions {
  durationSec?: number;
  targetCount: number;
  minGapSec: number;
  extremeSpikeMinGapSec?: number;
  bucketSizeSec?: number;
  favorOpeningPeak?: boolean;
}

export function selectDanmakuHighlights(
  items: DanmakuItem[],
  options: SelectDanmakuHighlightsOptions
): DanmakuHighlight[] {
  const targetCount = Math.max(0, Math.floor(options.targetCount));
  if (targetCount === 0 || !Array.isArray(items) || items.length === 0) return [];
  const histogram = buildDanmakuHistogram(items, {
    durationSec: options.durationSec,
    binSizeSec: options.bucketSizeSec,
  });
  return selectPeakWindowsFromHistogram(histogram, {
    targetCount,
    minGapSec: options.minGapSec,
    extremeSpikeMinGapSec: options.extremeSpikeMinGapSec,
    favorOpeningPeak: options.favorOpeningPeak,
  });
}

interface BilibiliReplyNode {
  rpid?: number | string;
  like?: number;
  content?: { message?: string };
  member?: { uname?: string };
}

export function sanitizeVideoDescription(
  raw?: string | null,
  maxLen = MAX_VIDEO_DESCRIPTION_CHARS
): string {
  if (!raw || typeof raw !== 'string') return '';
  const safeMax = Math.max(0, Math.floor(maxLen));
  if (safeMax === 0) return '';

  const cleanedRaw = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\ufeff]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const rawLines = cleanedRaw
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  if (rawLines.length === 0) return '';

  const nonUrlLines = rawLines.filter((line) => !/^(?:https?:\/\/|www\.)\S+$/i.test(line));
  const chosenLines = nonUrlLines.length > 0 ? nonUrlLines : rawLines;
  const joined = chosenLines.join('\n').replace(/\n{2,}/g, '\n').trim();
  if (joined.length <= safeMax) return joined;

  const limit = Math.max(1, safeMax - 3);
  const window = joined.slice(0, limit);
  const cut = Math.max(
    window.lastIndexOf('\n'),
    window.lastIndexOf('。'),
    window.lastIndexOf('！'),
    window.lastIndexOf('？'),
    window.lastIndexOf('；'),
    window.lastIndexOf('，'),
    window.lastIndexOf('. '),
    window.lastIndexOf('! '),
    window.lastIndexOf('? ')
  );
  const base = cut >= Math.floor(limit * 0.6) ? window.slice(0, cut + 1).trim() : window.trim();
  return `${base}...`;
}

export function parseYouTubeLikeCount(raw?: string | null): number {
  if (!raw || typeof raw !== 'string') return 0;
  const normalized = raw.replace(/[\s,]+/g, '').trim();
  if (!normalized) return 0;
  const match = normalized.match(/^([\d]+(?:\.[\d]+)?)([kKmMbB万亿])?/);
  if (!match) return 0;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value < 0) return 0;
  const unit = match[2];
  let mult = 1;
  if (unit === 'k' || unit === 'K') mult = 1_000;
  else if (unit === 'm' || unit === 'M') mult = 1_000_000;
  else if (unit === 'b' || unit === 'B') mult = 1_000_000_000;
  else if (unit === '万') mult = 10_000;
  else if (unit === '亿') mult = 100_000_000;
  return Math.round(value * mult);
}

function trimCommentText(raw: string, maxLen = MAX_HOT_COMMENT_CHARS): string {
  const clean = raw
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxLen) return clean;
  const cutLen = Math.max(1, maxLen - 3);
  return `${clean.slice(0, cutLen).trim()}...`;
}

export function normalizeHotComments(
  items: HotCommentItem[],
  limit = DEFAULT_TOP_COMMENTS_LIMIT
): HotCommentItem[] {
  if (!Array.isArray(items) || items.length === 0 || limit <= 0) return [];
  const seen = new Set<string>();
  const out: HotCommentItem[] = [];
  for (const item of items) {
    if (!item || typeof item.text !== 'string') continue;
    const rawTrimmed = item.text.replace(/\s+/g, ' ').trim();
    if (rawTrimmed.length < 3) continue;
    const text = trimCommentText(rawTrimmed, MAX_HOT_COMMENT_CHARS);
    const dedupeKey = text.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const likes =
      typeof item.likes === 'number' && Number.isFinite(item.likes) ? Math.max(0, Math.round(item.likes)) : 0;
    const author =
      typeof item.author === 'string' && item.author.trim() ? item.author.trim() : undefined;
    out.push({ text, likes, ...(author ? { author } : {}) });
  }
  out.sort((a, b) => b.likes - a.likes);
  return out.slice(0, Math.max(0, limit));
}

export function extractBilibiliHotComments(
  apiJson: unknown,
  limit = DEFAULT_TOP_COMMENTS_LIMIT
): HotCommentItem[] {
  if (!apiJson || typeof apiJson !== 'object') return [];
  const data = (apiJson as { data?: Record<string, unknown> }).data;
  if (!data || typeof data !== 'object') return [];

  const buckets = [data.top_replies, data.hots, data.replies];
  const seenIds = new Set<string>();
  const comments: HotCommentItem[] = [];

  for (const list of buckets) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const node = raw as BilibiliReplyNode;
      const msg =
        typeof node.content?.message === 'string'
          ? node.content.message.replace(/\s+/g, ' ').trim()
          : '';
      if (msg.length < 3) continue;
      if (node.rpid !== undefined) {
        const idKey = `id:${node.rpid}`;
        if (seenIds.has(idKey)) continue;
        seenIds.add(idKey);
      }
      const likes =
        typeof node.like === 'number' && Number.isFinite(node.like) ? Math.max(0, node.like) : 0;
      const author = typeof node.member?.uname === 'string' ? node.member.uname.trim() : undefined;
      comments.push({ text: msg, likes, author });
    }
  }

  return normalizeHotComments(comments, limit);
}

export interface SelectTranscriptHighlightsOptions {
  durationSec?: number;
  targetCount: number;
  minGapSec: number;
  favorOpeningWindow?: boolean;
}

/**
 * Partitions timestamped subtitle segments into candidate companion windows
 * matching `companionDensity` (favoring an early opening window <= 45s) and
 * anchors each window's reaction timestamp right after the speaker's punchline.
 */
export function selectSubtitleCompanionWindows(
  segments: TranscriptSegment[],
  options: SelectTranscriptHighlightsOptions
): TranscriptHighlightWindow[] {
  const safeTarget = Math.max(0, Math.floor(options.targetCount));
  if (safeTarget === 0 || !Array.isArray(segments) || segments.length === 0) return [];

  const valid = segments
    .filter(
      (s) =>
        s &&
        Number.isFinite(s.start) &&
        s.start >= 0 &&
        typeof s.text === 'string' &&
        s.text.trim().length > 0
    )
    .sort((a, b) => a.start - b.start);
  if (valid.length === 0) return [];

  const maxEnd = valid.reduce((acc, s) => Math.max(acc, Number.isFinite(s.end) ? s.end : s.start), 0);
  const effectiveDuration =
    typeof options.durationSec === 'number' && options.durationSec > maxEnd
      ? options.durationSec
      : Math.max(maxEnd, 30);

  const safeGap = Math.max(0, options.minGapSec);
  const windowSize = Math.max(15, Math.min(35, Math.round(safeGap * 0.85)));
  const favorOpeningWindow = options.favorOpeningWindow ?? true;

  const windowMap = new Map<number, TranscriptSegment[]>();
  for (const seg of valid) {
    const idx = Math.floor(seg.start / windowSize);
    let list = windowMap.get(idx);
    if (!list) {
      list = [];
      windowMap.set(idx, list);
    }
    list.push(seg);
  }

  interface SubWinAcc {
    idx: number;
    startSec: number;
    endSec: number;
    reactionSec: number;
    snippet: string;
    lines: string[];
    score: number;
  }

  const windows: SubWinAcc[] = [];
  for (const [idx, segs] of windowMap.entries()) {
    const combined = segs.map((s) => s.text.trim()).join(' ').replace(/\s+/g, ' ').trim();
    if (combined.length < 6) continue;

    let anchorIdx = 0;
    let bestSegScore = -1;
    for (let i = 0; i < segs.length; i++) {
      const t = segs[i].text.trim();
      const punchHits = (t.match(new RegExp(SUBTITLE_PUNCHLINE_RE.source, 'gi')) ?? []).length;
      const numHits = (t.match(/\d+/g) ?? []).length;
      const lenScore = Math.min(2, t.length / 18);
      const segScore = punchHits * 1.8 + Math.min(1.5, numHits * 0.6) + lenScore;
      if (segScore > bestSegScore) {
        bestSegScore = segScore;
        anchorIdx = i;
      }
    }
    const anchorSeg = segs[anchorIdx];
    const segDur = Number.isFinite(anchorSeg.end) ? anchorSeg.end - anchorSeg.start : 0;
    const rawReaction = segDur > 0.4 && segDur <= 6.0 ? anchorSeg.end + 0.5 : anchorSeg.start + 2.0;
    const reactionSec = clampSubtitleReactionTime(rawReaction, effectiveDuration);

    let lineStart = 0;
    let lineEnd = segs.length;
    if (segs.length > 6) {
      lineStart = Math.max(0, Math.min(segs.length - 6, anchorIdx - 2));
      lineEnd = lineStart + 6;
    }
    const lines = segs
      .slice(lineStart, lineEnd)
      .map((s) => `[${formatTimestamp(s.start)}] ${s.text.trim()}`);

    const snippet = combined.length > 220 ? `${combined.slice(0, 217)}...` : combined;
    const expressiveHits = (combined.match(new RegExp(SUBTITLE_PUNCHLINE_RE.source, 'gi')) ?? []).length;
    const numberHits = (combined.match(/\d+/g) ?? []).length;
    const densityScore = Math.min(3, combined.length / 60);
    const score = Number((densityScore + expressiveHits * 1.4 + Math.min(2, numberHits * 0.5)).toFixed(2));
    const startSec = Math.round(segs[0].start);
    const endSec = Math.max(
      startSec,
      Math.round(Number.isFinite(segs[segs.length - 1].end) ? segs[segs.length - 1].end : segs[segs.length - 1].start)
    );

    windows.push({ idx, startSec, endSec, reactionSec, snippet, lines, score });
  }

  if (windows.length === 0) return [];

  const picked: SubWinAcc[] = [];
  if (favorOpeningWindow && effectiveDuration >= 30 && safeTarget >= 1) {
    const opening = windows
      .filter((w) => w.reactionSec <= 45)
      .sort((a, b) => b.score - a.score || a.reactionSec - b.reactionSec);
    if (opening.length > 0) {
      picked.push(opening[0]);
    }
  }

  const bandSize = effectiveDuration / Math.max(1, safeTarget);
  for (let b = 0; b < safeTarget; b++) {
    if (picked.length >= safeTarget) break;
    const bandStart = b * bandSize;
    const bandEnd = (b + 1) * bandSize;
    const bandCands = windows
      .filter((w) => w.reactionSec >= bandStart && w.reactionSec < bandEnd)
      .sort((a, b2) => b2.score - a.score);
    for (const cand of bandCands) {
      if (picked.some((p) => p.idx === cand.idx)) continue;
      if (picked.every((p) => Math.abs(p.reactionSec - cand.reactionSec) >= safeGap)) {
        picked.push(cand);
        break;
      }
    }
  }

  if (picked.length < safeTarget) {
    const byScore = [...windows].sort((a, b) => b.score - a.score || a.reactionSec - b.reactionSec);
    for (const cand of byScore) {
      if (picked.length >= safeTarget) break;
      if (picked.some((p) => p.idx === cand.idx)) continue;
      if (picked.some((p) => Math.abs(p.reactionSec - cand.reactionSec) < safeGap)) continue;
      picked.push(cand);
    }
  }

  return picked
    .sort((a, b) => a.reactionSec - b.reactionSec)
    .map((w) => ({
      timeSec: w.reactionSec,
      startSec: w.startSec,
      endSec: w.endSec,
      reactionSec: w.reactionSec,
      snippet: w.snippet,
      timestampedLines: w.lines,
    }));
}

export function selectYouTubeTranscriptHighlights(
  segments: TranscriptSegment[],
  options: SelectTranscriptHighlightsOptions
): TranscriptHighlightWindow[] {
  return selectSubtitleCompanionWindows(segments, options);
}
