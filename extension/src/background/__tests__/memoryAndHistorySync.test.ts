import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../shared/storage';
import type { AppSettings, VideoInfo } from '../../shared/types';
import { BILIBILI_HISTORY_SYNC_INTERVAL_MS, type WatchHistoryEntry } from '../../shared/watchHistory';
import { BilibiliHistorySynchronizer } from '../historySync';
import { CompanionMemoryUpdater } from '../memoryUpdater';

function makeSettings(overrides?: Partial<AppSettings>): AppSettings {
  const base = structuredClone(DEFAULT_SETTINGS);
  return {
    ...base,
    providers: [
      {
        id: 'test-llm',
        name: 'Test LLM',
        type: 'openai-compatible',
        baseUrl: 'https://llm.example.com/v1',
        apiKey: 'test-key-placeholder',
        model: 'test-model',
      },
    ],
    activeProviderId: 'test-llm',
    ...overrides,
  };
}

function makeVideo(overrides?: Partial<VideoInfo>): VideoInfo {
  return {
    platform: 'bilibili',
    videoId: 'BV1memTest',
    rawId: 'BV1memTest',
    bvid: 'BV1memTest',
    aid: '12345',
    cid: 67890,
    title: '深度 AI 工程视频',
    author: '硬核UP',
    description: '深入探讨本地模型与工程实践',
    url: 'https://www.bilibili.com/video/BV1memTest',
    duration: 900,
    ...overrides,
  };
}

describe('CompanionMemoryUpdater', () => {
  it('triggers at >= 10m default (and custom threshold), deduplicates in-flight & persisted runs, caps Markdown at 1200 chars, and never triggers STT', async () => {
    let savedMemory = '## 兴趣偏好\n- 早期兴趣\n';
    let history: WatchHistoryEntry[] = [
      {
        videoKey: 'bilibili:BV1memTest',
        platform: 'bilibili',
        title: '深度 AI 工程视频',
        author: '硬核UP',
        descriptionSnippet: '简介',
        durationSec: 900,
        watchedActiveSec: 620,
        lastPositionSec: 620,
        lastWatchedAt: Date.now(),
        source: 'local',
        memorySummarized: false,
      },
    ];
    let currentSettings = makeSettings();
    const fetchSubtitles = vi.fn(async () => ({
      transcript: {
        videoKey: 'bilibili:BV1memTest',
        segments: [{ start: 10, end: 20, text: '这里是官方字幕内容' }],
        source: 'bilibili-cc' as const,
        sourceLabel: 'B站字幕',
        fetchedAt: Date.now(),
      },
    }));
    const fetchMaterials = vi.fn(async () => ({
      danmakuItems: [
        { timeSec: 20, mode: 1, text: '太硬核了' },
        { timeSec: 22, mode: 1, text: '太硬核了' },
      ],
      hotComments: [{ text: '收藏夹吃灰预定', likes: 666 }],
    }));

    const oversizedMd = [
      '## 兴趣偏好',
      '- AI 工程、本地推理、性能优化',
      '',
      '## 常看 UP 主与风格',
      '- 硬核UP：结构清晰、实测扎实',
      '',
      '## 近期深度观看',
      ...Array.from(
        { length: 14 },
        (_, i) => `- 《深度 AI 工程视频${i}》- 硬核UP：非常精彩的总结内容要点${'很长'.repeat(28)}`
      ),
      '',
      '## 陪看互动风格',
      '- 俏皮简洁、有梗不啰嗦',
    ].join('\n');

    const streamLlm = vi.fn(async (_p, messages, callbacks) => {
      expect(messages[1].content).toContain('这里是官方字幕内容');
      expect(messages[1].content).toContain('收藏夹吃灰预定');
      await new Promise((r) => setTimeout(r, 20));
      callbacks.onDelta(oversizedMd);
      callbacks.onDone();
    });

    const activeCounts: number[] = [];
    const updater = new CompanionMemoryUpdater({
      loadSettings: async () => currentSettings,
      loadVideoCache: async () => null,
      loadWatchHistory: async () => history,
      markWatchHistoryMemorySummarized: async (videoKey, snippet) => {
        history = history.map((h) =>
          h.videoKey === videoKey
            ? { ...h, memorySummarized: true, memorySummarySnippet: snippet }
            : h
        );
        return history.find((h) => h.videoKey === videoKey) ?? null;
      },
      loadCompanionMemory: async () => savedMemory,
      saveCompanionMemory: async (md) => {
        savedMemory = md;
        return md;
      },
      fetchPlatformSubtitles: fetchSubtitles,
      fetchBilibiliMaterials: fetchMaterials,
      streamLlm,
      onActiveCountChange: (c) => activeCounts.push(c),
    });

    // Below 10-minute default threshold -> no-op
    const below = await updater.triggerUpdate({ video: makeVideo(), watchedActiveSec: 599 });
    expect(below).toEqual({ ok: true, updated: false, skipped: 'below_threshold' });
    expect(streamLlm).not.toHaveBeenCalled();

    // Concurrent calls crossing threshold -> deduplicated to 1 LLM invocation!
    const [r1, r2] = await Promise.all([
      updater.triggerUpdate({ video: makeVideo(), watchedActiveSec: 600 }),
      updater.triggerUpdate({ video: makeVideo(), watchedActiveSec: 605 }),
    ]);
    expect(r1.updated).toBe(true);
    expect(r2.skipped).toBe('deduplicated');
    expect(streamLlm).toHaveBeenCalledTimes(1);
    expect(fetchSubtitles).toHaveBeenCalledTimes(1);
    expect(fetchMaterials).toHaveBeenCalledTimes(1);
    expect(savedMemory.length).toBeLessThanOrEqual(1200);
    expect(history[0].memorySummarized).toBe(true);
    expect(activeCounts).toEqual([1, 0]);

    // Subsequent call after completion -> skipped
    const r3 = await updater.triggerUpdate({ video: makeVideo(), watchedActiveSec: 900 });
    expect(r3.updated).toBe(false);
    expect(r3.skipped).toBe('deduplicated');

    // Custom 5-minute threshold works on a new video
    currentSettings = makeSettings({ memoryWatchThresholdMinutes: 5 });
    const v2 = makeVideo({ videoId: 'BV2custom5', bvid: 'BV2custom5', title: '五分钟触发测试' });
    const r4 = await updater.triggerUpdate({ video: v2, watchedActiveSec: 300 });
    expect(r4.updated).toBe(true);
    expect(streamLlm).toHaveBeenCalledTimes(2);
  });

  it('gracefully no-ops when disabled or when no LLM model is configured', async () => {
    const streamLlm = vi.fn();
    const updaterDisabled = new CompanionMemoryUpdater({
      loadSettings: async () => makeSettings({ companionMemoryEnabled: false }),
      loadVideoCache: async () => null,
      loadWatchHistory: async () => [],
      markWatchHistoryMemorySummarized: async () => null,
      loadCompanionMemory: async () => '',
      saveCompanionMemory: async (m) => m,
      fetchPlatformSubtitles: async () => ({}),
      fetchBilibiliMaterials: async () => ({ danmakuItems: [], hotComments: [] }),
      streamLlm,
    });
    expect(
      await updaterDisabled.triggerUpdate({ video: makeVideo(), watchedActiveSec: 900 })
    ).toEqual({ ok: true, updated: false, skipped: 'disabled' });
    expect(streamLlm).not.toHaveBeenCalled();

    const updaterNoLlm = new CompanionMemoryUpdater({
      loadSettings: async () =>
        makeSettings({
          providers: [
            {
              id: 'empty',
              name: 'Empty',
              type: 'openai-compatible',
              baseUrl: 'https://x',
              apiKey: '',
              model: '',
            },
          ],
          activeProviderId: 'empty',
        }),
      loadVideoCache: async () => null,
      loadWatchHistory: async () => [],
      markWatchHistoryMemorySummarized: async () => null,
      loadCompanionMemory: async () => '',
      saveCompanionMemory: async (m) => m,
      fetchPlatformSubtitles: async () => ({}),
      fetchBilibiliMaterials: async () => ({ danmakuItems: [], hotComments: [] }),
      streamLlm,
    });
    expect(
      await updaterNoLlm.triggerUpdate({ video: makeVideo(), watchedActiveSec: 900 })
    ).toEqual({ ok: true, updated: false, skipped: 'no_llm' });
    expect(streamLlm).not.toHaveBeenCalled();
  });
});

describe('BilibiliHistorySynchronizer', () => {
  it('throttles periodic syncs to 6h, deduplicates concurrent calls, skips when not logged in, and preserves local flags on merge', async () => {
    let nowMs = 1_700_000_000_000;
    let lastSyncAt: number | null = null;
    let syncEnabled = true;
    let fetchMode: 'ok' | 'not_logged_in' = 'ok';
    let localEntries: WatchHistoryEntry[] = [
      {
        videoKey: 'bilibili:BV1existing',
        platform: 'bilibili',
        title: '本地视频',
        author: 'UP',
        descriptionSnippet: '',
        durationSec: 600,
        watchedActiveSec: 450,
        lastPositionSec: 450,
        lastWatchedAt: nowMs - 10_000,
        source: 'local',
        memorySummarized: true,
        memorySummarySnippet: '已有摘要',
      },
    ];

    const fetchImpl = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      if (fetchMode === 'not_logged_in') {
        return new Response(JSON.stringify({ code: -101, message: '账号未登录' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            list: [
              {
                title: '本地视频',
                author_name: 'UP',
                duration: 600,
                progress: 500,
                view_at: Math.floor(nowMs / 1000),
                history: { business: 'archive', bvid: 'BV1existing', page: 1 },
              },
              {
                title: '云端新视频',
                author_name: '云UP',
                duration: 300,
                progress: 120,
                view_at: Math.floor(nowMs / 1000),
                history: { business: 'archive', bvid: 'BV1cloudNew', page: 1 },
              },
            ],
          },
        }),
        { status: 200 }
      );
    });

    const syncer = new BilibiliHistorySynchronizer({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      loadSettings: async () => ({ syncBilibiliHistory: syncEnabled, lastHistorySyncAt: lastSyncAt }),
      updateLastHistorySyncAt: async (ts) => {
        lastSyncAt = ts;
      },
      loadWatchHistory: async () => localEntries,
      mergeAndSaveCloudHistory: async (cloud) => {
        const { mergeCloudHistoryEntries } = await import('../../shared/watchHistory');
        localEntries = mergeCloudHistoryEntries(localEntries, cloud);
        return localEntries;
      },
      now: () => nowMs,
    });

    // Disabled -> skipped
    syncEnabled = false;
    expect((await syncer.sync({ force: false })).skipped).toBe('disabled');
    expect(fetchImpl).not.toHaveBeenCalled();

    // Concurrent force sync -> single network request
    syncEnabled = true;
    const [s1, s2] = await Promise.all([syncer.sync({ force: true }), syncer.sync({ force: true })]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(s1.syncedCount).toBe(2);
    expect(s2.syncedCount).toBe(2);
    expect(localEntries.find((e) => e.videoKey === 'bilibili:BV1existing')?.watchedActiveSec).toBe(450);
    expect(localEntries.find((e) => e.videoKey === 'bilibili:BV1existing')?.memorySummarized).toBe(true);
    expect(localEntries.some((e) => e.videoKey === 'bilibili:BV1cloudNew')).toBe(true);

    // Within 6h -> skipped as 'recent'
    nowMs += 60_000;
    expect((await syncer.sync({ force: false })).skipped).toBe('recent');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Past 6h and logged out -> silently skipped as 'not_logged_in'
    nowMs += BILIBILI_HISTORY_SYNC_INTERVAL_MS;
    fetchMode = 'not_logged_in';
    expect((await syncer.sync({ force: false })).skipped).toBe('not_logged_in');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
