import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ActiveWatchTimeTracker,
  getRecentWatchHistoryForPrompt,
  loadWatchHistory,
  markWatchHistoryMemorySummarized,
  MAX_WATCH_HISTORY_ENTRIES,
  mergeAndSaveCloudHistory,
  mergeCloudHistoryEntries,
  parseBilibiliCloudHistoryResponse,
  pruneWatchHistoryEntries,
  recordLocalWatchProgress,
  WATCH_HISTORY_STORAGE_KEY,
  type WatchHistoryEntry,
} from '../watchHistory';

function makeLocalEntry(overrides?: Partial<WatchHistoryEntry>): WatchHistoryEntry {
  return {
    videoKey: 'bilibili:BV1local1',
    platform: 'bilibili',
    title: '本地观看视频',
    author: 'UP甲',
    descriptionSnippet: '简介摘要',
    durationSec: 600,
    watchedActiveSec: 420,
    lastPositionSec: 400,
    lastWatchedAt: 1_700_000_000_000,
    source: 'local',
    memorySummarized: true,
    memorySummarySnippet: '《本地观看视频》- UP甲：讲透了核心机制',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ActiveWatchTimeTracker', () => {
  it('counts only real active playing time and ignores pause and seek jumps > 5s', () => {
    const tracker = new ActiveWatchTimeTracker();

    // First playing sample sets anchor only
    expect(tracker.onTick({ currentTime: 10, paused: false })).toBe(0);
    // Normal playback tick (+2s)
    expect(tracker.onTick({ currentTime: 12, paused: false })).toBeCloseTo(2, 5);
    expect(tracker.onTick({ currentTime: 14.5, paused: false })).toBeCloseTo(2.5, 5);
    // Paused ticks do not accumulate and clear anchor
    expect(tracker.onTick({ currentTime: 14.5, paused: true })).toBe(0);
    expect(tracker.onTick({ currentTime: 20, paused: true })).toBe(0);
    // First tick after resume only re-anchors
    expect(tracker.onTick({ currentTime: 20, paused: false })).toBe(0);
    // Large forward seek jump (> 5s) ignored
    expect(tracker.onTick({ currentTime: 120, paused: false })).toBe(0);
    // Backward seek ignored
    expect(tracker.onTick({ currentTime: 50, paused: false })).toBe(0);
    // Next normal tick resumes counting (+3s)
    expect(tracker.onTick({ currentTime: 53, paused: false })).toBeCloseTo(3, 5);

    expect(tracker.getTotalAccumulatedSec()).toBeCloseTo(7.5, 5);
    expect(tracker.consumePendingDelta()).toBeCloseTo(7.5, 5);
    expect(tracker.getPendingDelta()).toBe(0);
  });
});

describe('watchHistory persistence, bounding, and cloud sync merge', () => {
  it('bounds entries at MAX_WATCH_HISTORY_ENTRIES sorted by lastWatchedAt descending', () => {
    const many: WatchHistoryEntry[] = Array.from({ length: MAX_WATCH_HISTORY_ENTRIES + 25 }, (_, i) =>
      makeLocalEntry({
        videoKey: `bilibili:BV${i}`,
        title: `Video ${i}`,
        lastWatchedAt: 1000 + i,
      })
    );
    const pruned = pruneWatchHistoryEntries(many);
    expect(pruned).toHaveLength(MAX_WATCH_HISTORY_ENTRIES);
    expect(pruned[0].videoKey).toBe(`bilibili:BV${MAX_WATCH_HISTORY_ENTRIES + 24}`);
    expect(pruned[pruned.length - 1].videoKey).toBe('bilibili:BV25');

    const recent5 = getRecentWatchHistoryForPrompt(pruned, pruned[0].videoKey, 5);
    expect(recent5).toHaveLength(5);
    expect(recent5[0].title).toBe(`Video ${MAX_WATCH_HISTORY_ENTRIES + 23}`);
  });

  it('parses Bilibili cloud history API response and detects not-logged-in code -101', () => {
    expect(parseBilibiliCloudHistoryResponse({ code: -101 })).toEqual({
      entries: [],
      notLoggedIn: true,
    });

    const parsed = parseBilibiliCloudHistoryResponse({
      code: 0,
      data: {
        list: [
          {
            title: '云端观看A',
            author_name: '作者A',
            duration: 500,
            progress: -1,
            view_at: 1700000100,
            history: { business: 'archive', bvid: 'BV1cloudA', page: 2 },
          },
          {
            title: '直播间忽略',
            history: { business: 'live', oid: 999 },
          },
        ],
      },
    });
    expect(parsed.notLoggedIn).toBe(false);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({
      videoKey: 'bilibili:BV1cloudA_p2',
      platform: 'bilibili',
      title: '云端观看A',
      author: '作者A',
      durationSec: 500,
      lastPositionSec: 500,
      watchedActiveSec: 0,
      source: 'cloud_sync',
      memorySummarized: false,
    });
  });

  it('merges cloud history without overwriting local watchedActiveSec or memorySummarized flags', () => {
    const local = [makeLocalEntry()];
    const cloud: WatchHistoryEntry[] = [
      makeLocalEntry({
        watchedActiveSec: 0,
        lastPositionSec: 550,
        lastWatchedAt: 1_700_000_500_000,
        source: 'cloud_sync',
        memorySummarized: false,
        memorySummarySnippet: undefined,
      }),
      makeLocalEntry({
        videoKey: 'bilibili:BV1brandNew',
        title: '全新云端视频',
        watchedActiveSec: 0,
        lastWatchedAt: 1_700_000_600_000,
        source: 'cloud_sync',
        memorySummarized: false,
      }),
    ];

    const merged = mergeCloudHistoryEntries(local, cloud);
    expect(merged).toHaveLength(2);
    expect(merged[0].videoKey).toBe('bilibili:BV1brandNew');
    expect(merged[0].source).toBe('cloud_sync');
    expect(merged[0].watchedActiveSec).toBe(0);

    const existing = merged.find((e) => e.videoKey === 'bilibili:BV1local1')!;
    expect(existing.source).toBe('local');
    expect(existing.watchedActiveSec).toBe(420);
    expect(existing.memorySummarized).toBe(true);
    expect(existing.memorySummarySnippet).toBe('《本地观看视频》- UP甲：讲透了核心机制');
    expect(existing.lastPositionSec).toBe(550);
  });

  it('persists local watch progress, marks memorySummarized, and merges cloud sync cleanly via chrome.storage.local', async () => {
    const store: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => (key in store ? { [key]: store[key] } : {})),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(store, patch);
          }),
        },
      },
    });

    const video = {
      platform: 'bilibili' as const,
      videoId: 'BV1persist',
      rawId: 'BV1persist',
      title: '持久化测试',
      author: '测试作者',
      description: '一段视频简介',
      url: 'https://www.bilibili.com/video/BV1persist',
      duration: 900,
    };

    const e1 = await recordLocalWatchProgress({
      video,
      activeDeltaSec: 120,
      lastPositionSec: 120,
    });
    expect(e1.watchedActiveSec).toBe(120);

    const e2 = await recordLocalWatchProgress({
      video,
      activeDeltaSec: 500,
      lastPositionSec: 620,
    });
    expect(e2.watchedActiveSec).toBe(620);

    await markWatchHistoryMemorySummarized('bilibili:BV1persist', '核心收获摘要');
    await mergeAndSaveCloudHistory([
      makeLocalEntry({
        videoKey: 'bilibili:BV1persist',
        watchedActiveSec: 0,
        memorySummarized: false,
        source: 'cloud_sync',
      }),
    ]);

    const loaded = await loadWatchHistory();
    expect(Array.isArray(store[WATCH_HISTORY_STORAGE_KEY])).toBe(true);
    expect(loaded[0].watchedActiveSec).toBe(620);
    expect(loaded[0].memorySummarized).toBe(true);
    expect(loaded[0].memorySummarySnippet).toBe('核心收获摘要');
  });
});
