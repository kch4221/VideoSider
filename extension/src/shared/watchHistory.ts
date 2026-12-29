import { sanitizeVideoDescription } from './danmaku';
import { getVideoKey, type Platform, type VideoInfo } from './types';

export const WATCH_HISTORY_STORAGE_KEY = 'videosider_watch_history_v1';
export const MAX_WATCH_HISTORY_ENTRIES = 180;
export const MAX_ACTIVE_DELTA_PER_TICK_SEC = 5;
export const BILIBILI_HISTORY_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_DESCRIPTION_SNIPPET_CHARS = 200;
const MAX_MEMORY_SUMMARY_SNIPPET_CHARS = 160;

export type WatchHistorySource = 'local' | 'cloud_sync';

export interface WatchHistoryEntry {
  videoKey: string;
  platform: Platform;
  title: string;
  author: string;
  descriptionSnippet: string;
  durationSec: number;
  watchedActiveSec: number;
  lastPositionSec: number;
  lastWatchedAt: number;
  source: WatchHistorySource;
  memorySummarized: boolean;
  memorySummarySnippet?: string;
}

export interface RecentWatchHistoryItem {
  title: string;
  author: string;
  platform: Platform;
}

let historyWriteQueue: Promise<void> = Promise.resolve();

function sanitizeSnippet(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 3)).trim()}...`;
}

function toSafeNonNegative(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return fallback;
  return raw;
}

export function normalizeWatchHistoryEntry(raw: unknown): WatchHistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const videoKey = typeof obj.videoKey === 'string' ? obj.videoKey.trim() : '';
  if (!videoKey) return null;

  const platform: Platform = obj.platform === 'youtube' ? 'youtube' : 'bilibili';
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : videoKey;
  const author = typeof obj.author === 'string' ? obj.author.trim() : '';
  const descriptionSnippet = sanitizeSnippet(obj.descriptionSnippet, MAX_DESCRIPTION_SNIPPET_CHARS);
  const durationSec = Math.round(toSafeNonNegative(obj.durationSec, 0));
  const watchedActiveSec = Number(toSafeNonNegative(obj.watchedActiveSec, 0).toFixed(2));
  const lastPositionSec = Number(toSafeNonNegative(obj.lastPositionSec, 0).toFixed(2));
  const lastWatchedAt =
    typeof obj.lastWatchedAt === 'number' && Number.isFinite(obj.lastWatchedAt) && obj.lastWatchedAt > 0
      ? Math.round(obj.lastWatchedAt)
      : Date.now();
  const source: WatchHistorySource = obj.source === 'cloud_sync' ? 'cloud_sync' : 'local';
  const memorySummarized = Boolean(obj.memorySummarized);
  const memorySummarySnippet =
    typeof obj.memorySummarySnippet === 'string' && obj.memorySummarySnippet.trim()
      ? sanitizeSnippet(obj.memorySummarySnippet, MAX_MEMORY_SUMMARY_SNIPPET_CHARS)
      : undefined;

  return {
    videoKey,
    platform,
    title,
    author,
    descriptionSnippet,
    durationSec,
    watchedActiveSec,
    lastPositionSec,
    lastWatchedAt,
    source,
    memorySummarized,
    ...(memorySummarySnippet ? { memorySummarySnippet } : {}),
  };
}

export function pruneWatchHistoryEntries(
  entries: WatchHistoryEntry[],
  maxEntries = MAX_WATCH_HISTORY_ENTRIES
): WatchHistoryEntry[] {
  const safeMax = Math.max(1, Math.floor(maxEntries));
  const byKey = new Map<string, WatchHistoryEntry>();

  for (const raw of entries) {
    const normalized = normalizeWatchHistoryEntry(raw);
    if (!normalized) continue;
    const prev = byKey.get(normalized.videoKey);
    if (!prev) {
      byKey.set(normalized.videoKey, normalized);
      continue;
    }
    const newer = normalized.lastWatchedAt >= prev.lastWatchedAt ? normalized : prev;
    const older = newer === normalized ? prev : normalized;
    byKey.set(normalized.videoKey, {
      ...newer,
      title: newer.title || older.title,
      author: newer.author || older.author,
      descriptionSnippet: newer.descriptionSnippet || older.descriptionSnippet,
      durationSec: newer.durationSec > 0 ? newer.durationSec : older.durationSec,
      watchedActiveSec: Math.max(prev.watchedActiveSec, normalized.watchedActiveSec),
      source: prev.source === 'local' || normalized.source === 'local' ? 'local' : 'cloud_sync',
      memorySummarized: prev.memorySummarized || normalized.memorySummarized,
      ...(newer.memorySummarySnippet || older.memorySummarySnippet
        ? { memorySummarySnippet: newer.memorySummarySnippet || older.memorySummarySnippet }
        : {}),
    });
  }

  return Array.from(byKey.values())
    .sort((a, b) => b.lastWatchedAt - a.lastWatchedAt)
    .slice(0, safeMax);
}

export function mergeLocalWatchProgress(
  existing: WatchHistoryEntry | undefined,
  params: {
    video: Pick<VideoInfo, 'platform' | 'videoId' | 'title' | 'author' | 'description' | 'duration'>;
    activeDeltaSec: number;
    lastPositionSec: number;
    durationSec?: number;
    watchedAt?: number;
  }
): WatchHistoryEntry {
  const videoKey = getVideoKey(params.video);
  const safeDelta = toSafeNonNegative(params.activeDeltaSec, 0);
  const safePos = toSafeNonNegative(params.lastPositionSec, existing?.lastPositionSec ?? 0);
  const effDur = toSafeNonNegative(
    params.durationSec ?? params.video.duration,
    existing?.durationSec ?? 0
  );
  const descSnippet =
    sanitizeVideoDescription(params.video.description, MAX_DESCRIPTION_SNIPPET_CHARS) ||
    existing?.descriptionSnippet ||
    '';

  const watchedActiveSec = Number(((existing?.watchedActiveSec ?? 0) + safeDelta).toFixed(2));
  const lastWatchedAt =
    typeof params.watchedAt === 'number' && Number.isFinite(params.watchedAt) && params.watchedAt > 0
      ? Math.round(params.watchedAt)
      : Date.now();

  return {
    videoKey,
    platform: params.video.platform,
    title: params.video.title?.trim() || existing?.title || params.video.videoId,
    author: params.video.author?.trim() || existing?.author || '',
    descriptionSnippet: sanitizeSnippet(descSnippet, MAX_DESCRIPTION_SNIPPET_CHARS),
    durationSec: Math.round(effDur),
    watchedActiveSec,
    lastPositionSec: Number(safePos.toFixed(2)),
    lastWatchedAt,
    source: 'local',
    memorySummarized: Boolean(existing?.memorySummarized),
    ...(existing?.memorySummarySnippet
      ? { memorySummarySnippet: existing.memorySummarySnippet }
      : {}),
  };
}

/**
 * Merges Bilibili cloud watch history entries into local watch history WITHOUT
 * overwriting locally measured `watchedActiveSec`, `memorySummarized`, or
 * `memorySummarySnippet`. Existing local entries keep `source: 'local'`.
 */
export function mergeCloudHistoryEntries(
  localEntries: WatchHistoryEntry[],
  cloudEntries: WatchHistoryEntry[],
  maxEntries = MAX_WATCH_HISTORY_ENTRIES
): WatchHistoryEntry[] {
  const byKey = new Map<string, WatchHistoryEntry>();

  for (const rawLocal of localEntries) {
    const norm = normalizeWatchHistoryEntry(rawLocal);
    if (norm) byKey.set(norm.videoKey, norm);
  }

  for (const rawCloud of cloudEntries) {
    const cloud = normalizeWatchHistoryEntry(rawCloud);
    if (!cloud) continue;
    const local = byKey.get(cloud.videoKey);
    if (!local) {
      byKey.set(cloud.videoKey, {
        ...cloud,
        source: 'cloud_sync',
        watchedActiveSec: 0,
        memorySummarized: false,
      });
      continue;
    }

    byKey.set(cloud.videoKey, {
      ...local,
      title: local.title && local.title !== local.videoKey ? local.title : cloud.title,
      author: local.author || cloud.author,
      descriptionSnippet: local.descriptionSnippet || cloud.descriptionSnippet,
      durationSec: local.durationSec > 0 ? local.durationSec : cloud.durationSec,
      lastPositionSec:
        cloud.lastWatchedAt > local.lastWatchedAt && cloud.lastPositionSec > 0
          ? cloud.lastPositionSec
          : local.lastPositionSec,
      lastWatchedAt: Math.max(local.lastWatchedAt, cloud.lastWatchedAt),
      // Strictly preserve local measurement & memory flags
      watchedActiveSec: local.watchedActiveSec,
      source: local.source === 'local' ? 'local' : 'cloud_sync',
      memorySummarized: local.memorySummarized,
      ...(local.memorySummarySnippet ? { memorySummarySnippet: local.memorySummarySnippet } : {}),
    });
  }

  return pruneWatchHistoryEntries(Array.from(byKey.values()), maxEntries);
}

interface BilibiliHistoryCursorItem {
  title?: string;
  author_name?: string;
  duration?: number;
  progress?: number;
  view_at?: number;
  history?: {
    business?: string;
    bvid?: string;
    oid?: number | string;
    page?: number;
  };
}

export function parseBilibiliCloudHistoryResponse(apiJson: unknown): {
  entries: WatchHistoryEntry[];
  notLoggedIn: boolean;
  error?: string;
} {
  if (!apiJson || typeof apiJson !== 'object') {
    return { entries: [], notLoggedIn: false, error: '无效的 B站历史记录响应' };
  }
  const resp = apiJson as {
    code?: number;
    message?: string;
    data?: { list?: unknown[] };
  };

  if (resp.code === -101) {
    return { entries: [], notLoggedIn: true };
  }
  if (resp.code !== 0) {
    return {
      entries: [],
      notLoggedIn: false,
      error: resp.message || `B站历史接口错误 (code=${String(resp.code)})`,
    };
  }

  const list = resp.data?.list;
  if (!Array.isArray(list)) {
    return { entries: [], notLoggedIn: false };
  }

  const entries: WatchHistoryEntry[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as BilibiliHistoryCursorItem;
    const hist = item.history;
    if (!hist) continue;
    if (hist.business && hist.business !== 'archive') continue;

    const bvid = typeof hist.bvid === 'string' ? hist.bvid.trim() : '';
    const oid = hist.oid !== undefined && hist.oid !== null ? String(hist.oid).trim() : '';
    const rawId = bvid || (oid ? `av${oid}` : '');
    if (!rawId) continue;

    const page = typeof hist.page === 'number' && hist.page > 1 ? Math.floor(hist.page) : 1;
    const videoId = page > 1 ? `${rawId}_p${page}` : rawId;
    const durationSec =
      typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
        ? Math.round(item.duration)
        : 0;
    const rawProgress =
      typeof item.progress === 'number' && Number.isFinite(item.progress) ? item.progress : 0;
    const lastPositionSec = rawProgress === -1 ? durationSec : Math.max(0, rawProgress);
    const lastWatchedAt =
      typeof item.view_at === 'number' && Number.isFinite(item.view_at) && item.view_at > 0
        ? Math.round(item.view_at * 1000)
        : Date.now();

    entries.push({
      videoKey: `bilibili:${videoId}`,
      platform: 'bilibili',
      title: (item.title || rawId).trim(),
      author: (item.author_name || '').trim(),
      descriptionSnippet: '',
      durationSec,
      watchedActiveSec: 0,
      lastPositionSec,
      lastWatchedAt,
      source: 'cloud_sync',
      memorySummarized: false,
    });
  }

  return {
    entries: pruneWatchHistoryEntries(entries, MAX_WATCH_HISTORY_ENTRIES),
    notLoggedIn: false,
  };
}

export function getRecentWatchHistoryForPrompt(
  entries: WatchHistoryEntry[],
  excludeVideoKey?: string,
  limit = 5
): RecentWatchHistoryItem[] {
  if (!Array.isArray(entries) || entries.length === 0 || limit <= 0) return [];
  const sorted = [...entries].sort((a, b) => b.lastWatchedAt - a.lastWatchedAt);
  const out: RecentWatchHistoryItem[] = [];
  for (const entry of sorted) {
    if (excludeVideoKey && entry.videoKey === excludeVideoKey) continue;
    const title = entry.title?.trim();
    if (!title) continue;
    out.push({
      title,
      author: entry.author?.trim() || '',
      platform: entry.platform,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function loadWatchHistory(): Promise<WatchHistoryEntry[]> {
  try {
    const raw = await chrome.storage.local.get(WATCH_HISTORY_STORAGE_KEY);
    const list = raw[WATCH_HISTORY_STORAGE_KEY];
    if (!Array.isArray(list)) return [];
    return pruneWatchHistoryEntries(list as WatchHistoryEntry[], MAX_WATCH_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export async function saveWatchHistory(entries: WatchHistoryEntry[]): Promise<void> {
  const pruned = pruneWatchHistoryEntries(entries, MAX_WATCH_HISTORY_ENTRIES);
  try {
    await chrome.storage.local.set({ [WATCH_HISTORY_STORAGE_KEY]: pruned });
  } catch {
    // Best-effort storage write
  }
}

export function recordLocalWatchProgress(params: {
  video: Pick<VideoInfo, 'platform' | 'videoId' | 'title' | 'author' | 'description' | 'duration'>;
  activeDeltaSec: number;
  lastPositionSec: number;
  durationSec?: number;
  watchedAt?: number;
}): Promise<WatchHistoryEntry> {
  const videoKey = getVideoKey(params.video);
  let savedEntry!: WatchHistoryEntry;

  const run = async () => {
    const existingList = await loadWatchHistory();
    const existing = existingList.find((e) => e.videoKey === videoKey);
    savedEntry = mergeLocalWatchProgress(existing, params);
    const nextList = [savedEntry, ...existingList.filter((e) => e.videoKey !== videoKey)];
    await saveWatchHistory(nextList);
  };

  historyWriteQueue = historyWriteQueue.then(run, run);
  return historyWriteQueue.then(() => savedEntry);
}

export function markWatchHistoryMemorySummarized(
  videoKey: string,
  snippet?: string
): Promise<WatchHistoryEntry | null> {
  let updated: WatchHistoryEntry | null = null;
  const cleanSnippet = snippet
    ? sanitizeSnippet(snippet, MAX_MEMORY_SUMMARY_SNIPPET_CHARS)
    : undefined;

  const run = async () => {
    const list = await loadWatchHistory();
    const idx = list.findIndex((e) => e.videoKey === videoKey);
    if (idx < 0) return;
    updated = {
      ...list[idx],
      memorySummarized: true,
      ...(cleanSnippet ? { memorySummarySnippet: cleanSnippet } : {}),
    };
    const next = [...list];
    next[idx] = updated;
    await saveWatchHistory(next);
  };

  historyWriteQueue = historyWriteQueue.then(run, run);
  return historyWriteQueue.then(() => updated);
}

export function mergeAndSaveCloudHistory(
  cloudEntries: WatchHistoryEntry[]
): Promise<WatchHistoryEntry[]> {
  let merged: WatchHistoryEntry[] = [];

  const run = async () => {
    const localEntries = await loadWatchHistory();
    merged = mergeCloudHistoryEntries(localEntries, cloudEntries, MAX_WATCH_HISTORY_ENTRIES);
    await saveWatchHistory(merged);
  };

  historyWriteQueue = historyWriteQueue.then(run, run);
  return historyWriteQueue.then(() => merged);
}

/**
 * Tracks real active video playback seconds while strictly ignoring paused time
 * and seek jumps exceeding `maxDeltaPerTickSec` (default 5s).
 */
export class ActiveWatchTimeTracker {
  private readonly maxDeltaPerTickSec: number;
  private lastMediaTimeSec: number | null = null;
  private lastPositionSec = 0;
  private pendingDeltaSec = 0;
  private totalAccumulatedSec = 0;

  constructor(options?: { maxDeltaPerTickSec?: number }) {
    this.maxDeltaPerTickSec = Math.max(
      1,
      options?.maxDeltaPerTickSec ?? MAX_ACTIVE_DELTA_PER_TICK_SEC
    );
  }

  public reset(initialAccumulatedSec = 0): void {
    this.lastMediaTimeSec = null;
    this.lastPositionSec = 0;
    this.pendingDeltaSec = 0;
    this.totalAccumulatedSec = toSafeNonNegative(initialAccumulatedSec, 0);
  }

  public onPause(): void {
    this.lastMediaTimeSec = null;
  }

  public onSeek(): void {
    this.lastMediaTimeSec = null;
  }

  public onTick(sample: { currentTime: number; paused: boolean; nowMs?: number }): number {
    if (!Number.isFinite(sample.currentTime) || sample.currentTime < 0) {
      this.lastMediaTimeSec = null;
      return 0;
    }

    this.lastPositionSec = sample.currentTime;

    if (sample.paused) {
      this.lastMediaTimeSec = null;
      return 0;
    }

    if (this.lastMediaTimeSec === null) {
      this.lastMediaTimeSec = sample.currentTime;
      return 0;
    }

    const delta = sample.currentTime - this.lastMediaTimeSec;
    this.lastMediaTimeSec = sample.currentTime;

    // Ignore backwards seeks, stalled frames, or forward seek jumps > 5s per tick
    if (delta <= 0 || delta > this.maxDeltaPerTickSec) {
      return 0;
    }

    this.pendingDeltaSec += delta;
    this.totalAccumulatedSec += delta;
    return delta;
  }

  public consumePendingDelta(): number {
    const out = this.pendingDeltaSec;
    this.pendingDeltaSec = 0;
    return Number(out.toFixed(2));
  }

  public getPendingDelta(): number {
    return Number(this.pendingDeltaSec.toFixed(2));
  }

  public getTotalAccumulatedSec(): number {
    return Number(this.totalAccumulatedSec.toFixed(2));
  }

  public getLastPositionSec(): number {
    return Number(this.lastPositionSec.toFixed(2));
  }
}
