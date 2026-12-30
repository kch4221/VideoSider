import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearCompanionMemory,
  COMPANION_MEMORY_STORAGE_KEY,
  formatCompanionMemoryForExport,
  loadCompanionMemory,
  MAX_COMPANION_MEMORY_CHARS,
  sanitizeCompanionMemoryMarkdown,
  saveCompanionMemory,
} from '../companionMemory';
import {
  applyVolcengineArkToAll,
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeMemoryWatchThresholdMinutes,
  pruneVideoCacheMap,
  sanitizeVideoCacheEntryForStorage,
  updateUnifiedVolcengineArkKey,
} from '../storage';
import {
  DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
  DEFAULT_VOLCENGINE_ARK_LLM_MODEL,
  DEFAULT_VOLCENGINE_ARK_STT_MODEL,
  VOLCENGINE_ARK_PROVIDER_ID,
} from '../llm';
import { DEFAULT_DOUBAO_TTS_MODEL, DEFAULT_DOUBAO_TTS_VOICE } from '../live2dSettings';
import {
  BILIBILI_THEME_STORAGE_KEY,
  getBundledAvailableWallpapers,
  resolveEffectiveThemePreset,
} from '../bilibiliTheme';
import type { VideoCacheEntry } from '../types';

function makeEntry(id: string, updatedAt: number, textSize = 50): VideoCacheEntry {
  return {
    videoInfo: {
      platform: 'youtube',
      videoId: id,
      rawId: id,
      title: `Video ${id}`,
      author: 'Author',
      url: `https://www.youtube.com/watch?v=${id}`,
    },
    transcript: {
      videoKey: `youtube:${id}`,
      segments: [{ start: 0, end: 5, text: 'x'.repeat(textSize) }],
      source: 'youtube-official',
      sourceLabel: 'YouTube 官方字幕',
      fetchedAt: updatedAt,
    },
    updatedAt,
  };
}

describe('pruneVideoCacheMap', () => {
  it('evicts oldest entries when exceeding maxEntries while preserving protectedKey', () => {
    const map: Record<string, VideoCacheEntry> = {
      a: makeEntry('a', 100),
      b: makeEntry('b', 200),
      c: makeEntry('c', 300),
      d: makeEntry('d', 400),
    };

    const pruned = pruneVideoCacheMap(map, 'a', 2, 1024 * 1024);
    expect(Object.keys(pruned).sort()).toEqual(['a', 'd']);
  });

  it('evicts oldest entries when serialized cache exceeds maxBytes budget', () => {
    const map: Record<string, VideoCacheEntry> = {
      old1: makeEntry('old1', 100, 2000),
      old2: makeEntry('old2', 200, 2000),
      newest: makeEntry('newest', 300, 2000),
    };

    const pruned = pruneVideoCacheMap(map, 'newest', 25, 3500);
    expect(Object.keys(pruned)).toEqual(['newest']);
  });

  it('caps persisted image attachments per video and drops oversized data URLs', () => {
    const entry = makeEntry('imgvid', 500);
    const smallImg = 'data:image/jpeg;base64,' + 'A'.repeat(200);
    const hugeImg = 'data:image/jpeg;base64,' + 'B'.repeat(500_000);

    entry.chatHistory = [
      { id: 'u1', role: 'user', content: 'msg 1', createdAt: 1, images: [{ dataUrl: smallImg, timestampSec: 10 }] },
      { id: 'u2', role: 'user', content: 'msg 2', createdAt: 2, images: [{ dataUrl: smallImg, timestampSec: 20 }] },
      { id: 'u3', role: 'user', content: 'msg 3', createdAt: 3, images: [{ dataUrl: hugeImg, timestampSec: 30 }] },
      { id: 'u4', role: 'user', content: 'msg 4', createdAt: 4, images: [{ dataUrl: smallImg, timestampSec: 40 }] },
      { id: 'u5', role: 'user', content: 'msg 5', createdAt: 5, images: [{ dataUrl: smallImg, timestampSec: 50 }] },
    ];

    const sanitized = sanitizeVideoCacheEntryForStorage(entry, {
      maxImagesPerVideo: 2,
      maxImageDataUrlChars: 1000,
    });

    // Only the 2 newest valid compact images (u5 and u4) are kept; hugeImg (u3) and older (u1, u2) are stripped
    expect(sanitized.chatHistory?.map((m) => Boolean(m.images?.length))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it('strips persisted images under tight byte quota pressure to protect chrome.storage.local', () => {
    const imgData = 'data:image/jpeg;base64,' + 'C'.repeat(4000);
    const protectedEntry = makeEntry('cur', 500, 50);
    protectedEntry.chatHistory = [
      { id: 'u1', role: 'user', content: '看图', createdAt: 1, images: [{ dataUrl: imgData, timestampSec: 12 }] },
    ];

    const pruned = pruneVideoCacheMap({ cur: protectedEntry }, 'cur', 25, 2000);
    expect(pruned.cur.chatHistory?.[0].content).toBe('看图');
    expect(pruned.cur.chatHistory?.[0].images).toBeUndefined();
  });

  it('always strips silent auto-captured pause frames when persisting chat history', () => {
    const imgData = 'data:image/jpeg;base64,' + 'D'.repeat(200);
    const entry = makeEntry('autopause', 500);
    entry.chatHistory = [
      {
        id: 'u1',
        role: 'user',
        content: '这是什么',
        createdAt: 1,
        images: [{ dataUrl: imgData, timestampSec: 12, source: 'auto_pause', isAutoCaptured: true }],
      },
      {
        id: 'u2',
        role: 'user',
        content: '手动截图',
        createdAt: 2,
        images: [{ dataUrl: imgData, timestampSec: 18, source: 'manual', isAutoCaptured: false }],
      },
    ];
    const sanitized = sanitizeVideoCacheEntryForStorage(entry);
    expect(sanitized.chatHistory?.[0].images).toBeUndefined();
    expect(sanitized.chatHistory?.[1].images).toHaveLength(1);
  });
});

describe('Volcengine Ark one-key unified config & per-service override preservation', () => {
  it('configures LLM, Cloud STT, and Cloud TTS together with a single Ark key while keeping other providers', () => {
    const base = structuredClone(DEFAULT_SETTINGS);
    const applied = applyVolcengineArkToAll(base, { apiKey: 'test-unified-ark-key' });

    expect(applied.volcengineArk?.enabled).toBe(true);
    expect(applied.volcengineArk?.apiKey).toBe('test-unified-ark-key');
    expect(applied.activeProviderId).toBe(VOLCENGINE_ARK_PROVIDER_ID);

    const arkProvider = applied.providers.find((p) => p.id === VOLCENGINE_ARK_PROVIDER_ID);
    expect(arkProvider?.type).toBe('openai-compatible');
    expect(arkProvider?.baseUrl).toBe(DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL);
    expect(arkProvider?.model).toBe(DEFAULT_VOLCENGINE_ARK_LLM_MODEL);
    expect(arkProvider?.apiKey).toBe('test-unified-ark-key');

    // Other providers remain untouched for per-service overrides
    expect(applied.providers.some((p) => p.id === 'magpie-local')).toBe(true);
    expect(applied.providers.some((p) => p.id === 'anthropic-native')).toBe(true);
    expect(applied.providers.some((p) => p.id === 'gemini-native')).toBe(true);

    // Cloud STT & Cloud TTS configured together
    expect(applied.stt.engine).toBe('cloud');
    expect(applied.stt.cloudBaseUrl).toBe(DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL);
    expect(applied.stt.cloudApiKey).toBe('test-unified-ark-key');
    expect(applied.stt.cloudModel).toBe(DEFAULT_VOLCENGINE_ARK_STT_MODEL);
    expect(applied.live2dCompanion.ttsProvider).toBe('volcengine');
    expect(applied.live2dCompanion.ttsReuseSttArkKey).toBe(true);
    expect(applied.live2dCompanion.ttsModel).toBe(DEFAULT_DOUBAO_TTS_MODEL);
    expect(applied.live2dCompanion.ttsVoice).toBe(DEFAULT_DOUBAO_TTS_VOICE);
  });

  it('propagates key edits only to services still targeting Volcengine Ark, preserving overrides', () => {
    const unified = applyVolcengineArkToAll(structuredClone(DEFAULT_SETTINGS), {
      apiKey: 'ark-v1',
    });
    const overridden = {
      ...unified,
      activeProviderId: 'openai-compat',
      providers: unified.providers.map((p) =>
        p.id === 'openai-compat' ? { ...p, apiKey: 'sk-custom-openai' } : p
      ),
    };
    const updated = updateUnifiedVolcengineArkKey(overridden, 'ark-v2');
    expect(updated.stt.cloudApiKey).toBe('ark-v2');
    expect(updated.providers.find((p) => p.id === VOLCENGINE_ARK_PROVIDER_ID)?.apiKey).toBe('ark-v2');
    expect(updated.providers.find((p) => p.id === 'openai-compat')?.apiKey).toBe('sk-custom-openai');
    expect(updated.activeProviderId).toBe('openai-compat');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Settings backward compatibility & companionMemory persistence', () => {
  it('fills backward-compatible defaults for companionMemoryEnabled, memoryWatchThresholdMinutes, syncBilibiliHistory, and lastHistorySyncAt', async () => {
    const store: Record<string, unknown> = {
      videosider_settings_v1: {
        theme: 'dark',
        activeProviderId: 'magpie-local',
      },
    };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) {
              if (k in store) out[k] = store[k];
            }
            return out;
          }),
          set: vi.fn(async (patch: Record<string, unknown>) => {
            Object.assign(store, patch);
          }),
          remove: vi.fn(async (key: string | string[]) => {
            for (const k of Array.isArray(key) ? key : [key]) delete store[k];
          }),
        },
      },
    });

    const loaded = await loadSettings();
    expect(loaded.companionMemoryEnabled).toBe(true);
    expect(loaded.memoryWatchThresholdMinutes).toBe(10);
    expect(loaded.syncBilibiliHistory).toBe(true);
    expect(loaded.lastHistorySyncAt).toBeNull();
    expect(normalizeMemoryWatchThresholdMinutes('bad')).toBe(10);
    expect(normalizeMemoryWatchThresholdMinutes(0)).toBe(1);
    expect(normalizeMemoryWatchThresholdMinutes(200)).toBe(120);
    expect(normalizeMemoryWatchThresholdMinutes(15)).toBe(15);

    const savedMd = await saveCompanionMemory(
      `\`\`\`markdown\n## 兴趣偏好\n- AI 工程与猫咪\n\n## 常看 UP 主与风格\n- 硬核科普\n\n## 近期深度观看\n${Array.from({ length: 12 }, (_, i) => `- 《视频${i + 1}》- UP：这是一条很长的总结要点内容用于测试自动截断逻辑${'啊'.repeat(25)}`).join('\n')}\n\n## 陪看互动风格\n- 轻松俏皮\n\`\`\``
    );
    expect(savedMd.length).toBeLessThanOrEqual(MAX_COMPANION_MEMORY_CHARS);
    expect(savedMd).not.toContain('```');
    expect(store[COMPANION_MEMORY_STORAGE_KEY]).toBe(savedMd);
    expect(await loadCompanionMemory()).toBe(savedMd);
    expect(formatCompanionMemoryForExport(savedMd).endsWith('\n')).toBe(true);
    expect(sanitizeCompanionMemoryMarkdown('<think>secret</think>## 兴趣偏好\n- 编程')).toBe(
      '## 兴趣偏好\n- 编程'
    );

    await clearCompanionMemory();
    expect(await loadCompanionMemory()).toBe('');
    expect(formatCompanionMemoryForExport('')).toContain('## 兴趣偏好');
  });

  it('resolves stored cartoon presets against bundled available wallpapers cleanly on load', async () => {
    const available = getBundledAvailableWallpapers();
    for (const storedPreset of ['green-cartoon', 'cream-cartoon'] as const) {
      const store: Record<string, unknown> = {
        [BILIBILI_THEME_STORAGE_KEY]: {
          enabled: true,
          preset: storedPreset,
          glassStrength: 'standard',
        },
      };
      vi.stubGlobal('chrome', {
        storage: {
          local: {
            get: vi.fn(async (keys: string | string[]) => {
              const list = Array.isArray(keys) ? keys : [keys];
              const out: Record<string, unknown> = {};
              for (const k of list) {
                if (k in store) out[k] = store[k];
              }
              return out;
            }),
            set: vi.fn(async () => {}),
            remove: vi.fn(async () => {}),
          },
        },
      });
      const loaded = await loadSettings();
      expect(loaded.bilibiliTheme.preset).toBe(
        resolveEffectiveThemePreset(storedPreset, available)
      );
      expect(loaded.bilibiliTheme.enabled).toBe(true);
    }
  });
});
