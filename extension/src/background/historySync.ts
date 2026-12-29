import type { SyncBilibiliHistoryResponse } from '../shared/messages';
import type { AppSettings } from '../shared/types';
import {
  BILIBILI_HISTORY_SYNC_INTERVAL_MS,
  parseBilibiliCloudHistoryResponse,
  type WatchHistoryEntry,
} from '../shared/watchHistory';

export const BILIBILI_HISTORY_CURSOR_URL =
  'https://api.bilibili.com/x/web-interface/history/cursor?ps=30&type=archive';

export interface HistorySyncDeps {
  fetchImpl?: typeof fetch;
  loadSettings: () => Promise<Pick<AppSettings, 'syncBilibiliHistory' | 'lastHistorySyncAt'>>;
  updateLastHistorySyncAt: (timestamp: number) => Promise<void>;
  loadWatchHistory: () => Promise<WatchHistoryEntry[]>;
  mergeAndSaveCloudHistory: (entries: WatchHistoryEntry[]) => Promise<WatchHistoryEntry[]>;
  now?: () => number;
  syncIntervalMs?: number;
  timeoutMs?: number;
}

export class BilibiliHistorySynchronizer {
  private readonly deps: HistorySyncDeps;
  private inFlightPromise: Promise<SyncBilibiliHistoryResponse> | null = null;

  constructor(deps: HistorySyncDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  public async sync(options?: { force?: boolean }): Promise<SyncBilibiliHistoryResponse> {
    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    const force = Boolean(options?.force);
    const task = this.executeSync(force).finally(() => {
      this.inFlightPromise = null;
    });
    this.inFlightPromise = task;
    return task;
  }

  private async executeSync(force: boolean): Promise<SyncBilibiliHistoryResponse> {
    const settings = await this.deps.loadSettings();
    const lastSyncAt =
      typeof settings.lastHistorySyncAt === 'number' && Number.isFinite(settings.lastHistorySyncAt)
        ? settings.lastHistorySyncAt
        : null;

    if (!force && settings.syncBilibiliHistory === false) {
      const existing = await this.deps.loadWatchHistory();
      return {
        ok: true,
        syncedCount: 0,
        totalCount: existing.length,
        skipped: 'disabled',
        lastSyncAt,
      };
    }

    const intervalMs = this.deps.syncIntervalMs ?? BILIBILI_HISTORY_SYNC_INTERVAL_MS;
    if (!force && lastSyncAt !== null && this.now() - lastSyncAt < intervalMs) {
      const existing = await this.deps.loadWatchHistory();
      return {
        ok: true,
        syncedCount: 0,
        totalCount: existing.length,
        skipped: 'recent',
        lastSyncAt,
      };
    }

    const fetchFn = this.deps.fetchImpl ?? fetch;
    const timeoutMs = this.deps.timeoutMs ?? 8000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetchFn(BILIBILI_HISTORY_CURSOR_URL, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (!resp.ok) {
        const existing = await this.deps.loadWatchHistory();
        return {
          ok: false,
          syncedCount: 0,
          totalCount: existing.length,
          lastSyncAt,
          error: `B站历史接口请求失败 (HTTP ${resp.status})`,
        };
      }

      const json = await resp.json();
      const parsed = parseBilibiliCloudHistoryResponse(json);

      if (parsed.notLoggedIn) {
        const existing = await this.deps.loadWatchHistory();
        return {
          ok: true,
          syncedCount: 0,
          totalCount: existing.length,
          skipped: 'not_logged_in',
          lastSyncAt,
        };
      }

      if (parsed.error) {
        const existing = await this.deps.loadWatchHistory();
        return {
          ok: false,
          syncedCount: 0,
          totalCount: existing.length,
          lastSyncAt,
          error: parsed.error,
        };
      }

      const merged = await this.deps.mergeAndSaveCloudHistory(parsed.entries);
      const syncedAt = this.now();
      await this.deps.updateLastHistorySyncAt(syncedAt);

      return {
        ok: true,
        syncedCount: parsed.entries.length,
        totalCount: merged.length,
        lastSyncAt: syncedAt,
      };
    } catch (err) {
      const existing = await this.deps.loadWatchHistory();
      return {
        ok: false,
        syncedCount: 0,
        totalCount: existing.length,
        lastSyncAt,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
