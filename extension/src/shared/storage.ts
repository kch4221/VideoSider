import {
  DISPLAY_MODE_STORAGE_KEY,
  normalizeDisplayMode,
  type CardDisplayMode,
} from './bilibiliAnchor';
import {
  BILIBILI_THEME_STORAGE_KEY,
  DEFAULT_BILIBILI_THEME,
  normalizeBilibiliThemeSettings,
} from './bilibiliTheme';
import type { CompanionCue } from './companionPlanner';
import { isAutoCapturedFrame } from './frameCapture';
import {
  DEFAULT_DOUBAO_TTS_MODEL,
  DEFAULT_DOUBAO_TTS_VOICE,
  DEFAULT_LIVE2D_COMPANION_SETTINGS,
  normalizeLive2DCompanionSettings,
} from './live2dSettings';
import {
  DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
  DEFAULT_VOLCENGINE_ARK_LLM_MODEL,
  DEFAULT_VOLCENGINE_ARK_STT_MODEL,
  isVolcengineArkEndpoint,
  VOLCENGINE_ARK_LLM_PRESET_MODELS,
  VOLCENGINE_ARK_PROVIDER_ID,
} from './llm';
import type {
  AppSettings,
  ChatMessage,
  FloatingCardGeometry,
  ProviderProfile,
  VideoCacheEntry,
  VolcengineArkUnifiedConfig,
} from './types';

const SETTINGS_KEY = 'videosider_settings_v1';
const VIDEO_CACHE_KEY = 'videosider_video_cache_v1';
const COMPANION_CUES_CACHE_KEY = 'videosider_companion_cues_v2';
const CARD_GEOMETRY_KEY = 'videosider_card_geometry_v1';
const CARD_OPEN_KEY = 'videosider_card_open_v1';
const DOCK_LAUNCHER_TOP_KEY = 'videosider_dock_launcher_top_v1';
const MAX_CACHED_VIDEOS = 25;
const MAX_CACHED_COMPANION_SCRIPTS = 20;
// Stay well below Chrome's 10MB chrome.storage.local quota
const MAX_CACHE_BYTES = 4 * 1024 * 1024;
export const MAX_PERSISTED_IMAGES_PER_VIDEO = 4;
export const MAX_PERSISTED_IMAGE_DATA_URL_CHARS = 240_000;
export const DEFAULT_MEMORY_WATCH_THRESHOLD_MINUTES = 10;

export function normalizeMemoryWatchThresholdMinutes(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MEMORY_WATCH_THRESHOLD_MINUTES;
  return Math.max(1, Math.min(120, Math.round(num)));
}

let cacheWriteQueue: Promise<void> = Promise.resolve();

export const DEFAULT_VOLCENGINE_ARK_CONFIG: VolcengineArkUnifiedConfig = {
  enabled: false,
  apiKey: '',
  llmBaseUrl: DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
  llmModel: DEFAULT_VOLCENGINE_ARK_LLM_MODEL,
};

export const DEFAULT_PROVIDERS: ProviderProfile[] = [
  {
    id: 'magpie-local',
    name: 'Magpie 本地网关',
    type: 'magpie',
    baseUrl: 'http://127.0.0.1:3425',
    apiKey: '',
    model: '',
    models: [],
  },
  {
    id: VOLCENGINE_ARK_PROVIDER_ID,
    name: '火山方舟 (Volcengine Ark)',
    type: 'openai-compatible',
    baseUrl: DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
    apiKey: '',
    model: DEFAULT_VOLCENGINE_ARK_LLM_MODEL,
    models: [...VOLCENGINE_ARK_LLM_PRESET_MODELS],
  },
  {
    id: 'openai-compat',
    name: 'OpenAI 兼容接口',
    type: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'deepseek-chat'],
  },
  {
    id: 'anthropic-native',
    name: 'Anthropic Claude',
    type: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiKey: '',
    model: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022'],
  },
  {
    id: 'gemini-native',
    name: 'Google Gemini',
    type: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: '',
    model: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  activeProviderId: 'magpie-local',
  providers: DEFAULT_PROVIDERS,
  stt: {
    companionUrl: 'http://127.0.0.1:18425',
    engine: 'local',
    localModel: 'mlx-community/whisper-large-v3-turbo',
    language: '',
    cookiesBrowser: '',
    cloudBaseUrl: 'https://api.openai.com/v1',
    cloudApiKey: '',
    cloudModel: 'whisper-1',
  },
  bilibiliTheme: { ...DEFAULT_BILIBILI_THEME },
  live2dCompanion: { ...DEFAULT_LIVE2D_COMPANION_SETTINGS },
  volcengineArk: { ...DEFAULT_VOLCENGINE_ARK_CONFIG },
  companionMemoryEnabled: true,
  memoryWatchThresholdMinutes: DEFAULT_MEMORY_WATCH_THRESHOLD_MINUTES,
  syncBilibiliHistory: true,
  lastHistorySyncAt: null,
};

function normalizeVolcengineArkConfig(
  raw?: Partial<VolcengineArkUnifiedConfig> | null
): VolcengineArkUnifiedConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_VOLCENGINE_ARK_CONFIG };
  }
  const baseUrl =
    typeof raw.llmBaseUrl === 'string' && raw.llmBaseUrl.trim()
      ? raw.llmBaseUrl.trim()
      : DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL;
  const model =
    typeof raw.llmModel === 'string' && raw.llmModel.trim()
      ? raw.llmModel.trim()
      : DEFAULT_VOLCENGINE_ARK_LLM_MODEL;
  return {
    enabled: Boolean(raw.enabled),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    llmBaseUrl: baseUrl,
    llmModel: model,
  };
}

/**
 * Applies a single Volcengine Ark API Key across LLM (ark-code-latest preset),
 * Cloud STT (doubao-seed-asr-2.0), and Cloud TTS (doubao-seed-tts-2.0, 小何 2.0),
 * while preserving all other provider profiles so any service can still be overridden.
 */
export function applyVolcengineArkToAll(
  settings: AppSettings,
  options?: {
    apiKey?: string;
    llmBaseUrl?: string;
    llmModel?: string;
  }
): AppSettings {
  const prevArk = normalizeVolcengineArkConfig(settings.volcengineArk);
  const effKey = (options?.apiKey ?? prevArk.apiKey).trim();
  const effBase = (options?.llmBaseUrl ?? prevArk.llmBaseUrl).trim() || DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL;
  const effModel = (options?.llmModel ?? prevArk.llmModel).trim() || DEFAULT_VOLCENGINE_ARK_LLM_MODEL;

  const existingArkIdx = settings.providers.findIndex((p) => p.id === VOLCENGINE_ARK_PROVIDER_ID);
  const existingModels =
    existingArkIdx >= 0 && Array.isArray(settings.providers[existingArkIdx].models)
      ? settings.providers[existingArkIdx].models!
      : [];
  const mergedModels = Array.from(
    new Set([...VOLCENGINE_ARK_LLM_PRESET_MODELS, ...existingModels, effModel])
  );
  const arkProfile: ProviderProfile = {
    id: VOLCENGINE_ARK_PROVIDER_ID,
    name: existingArkIdx >= 0 ? settings.providers[existingArkIdx].name : '火山方舟 (Volcengine Ark)',
    type: 'openai-compatible',
    baseUrl: effBase,
    apiKey: effKey,
    model: effModel,
    models: mergedModels,
  };
  const providers =
    existingArkIdx >= 0
      ? settings.providers.map((p, i) => (i === existingArkIdx ? arkProfile : p))
      : [...settings.providers, arkProfile];

  const existingVoice =
    settings.live2dCompanion.ttsProvider === 'volcengine' &&
    settings.live2dCompanion.ttsVoice.trim()
      ? settings.live2dCompanion.ttsVoice.trim()
      : DEFAULT_DOUBAO_TTS_VOICE;

  return {
    ...settings,
    activeProviderId: VOLCENGINE_ARK_PROVIDER_ID,
    providers,
    stt: {
      ...settings.stt,
      engine: 'cloud',
      cloudBaseUrl: DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
      cloudApiKey: effKey,
      cloudModel: DEFAULT_VOLCENGINE_ARK_STT_MODEL,
    },
    live2dCompanion: {
      ...settings.live2dCompanion,
      ttsProvider: 'volcengine',
      ttsReuseSttArkKey: true,
      ttsApiKey: '',
      ttsBaseUrl: '',
      ttsModel: DEFAULT_DOUBAO_TTS_MODEL,
      ttsVoice: existingVoice,
    },
    volcengineArk: {
      enabled: true,
      apiKey: effKey,
      llmBaseUrl: effBase,
      llmModel: effModel,
    },
  };
}

/**
 * Updates the unified Volcengine Ark key and propagates ONLY to services currently
 * pointing at Volcengine Ark, leaving manual per-service overrides intact.
 */
export function updateUnifiedVolcengineArkKey(
  settings: AppSettings,
  rawKey: string
): AppSettings {
  const prevArk = normalizeVolcengineArkConfig(settings.volcengineArk);
  const key = rawKey.trim();
  const nextArk: VolcengineArkUnifiedConfig = { ...prevArk, apiKey: key };
  if (!prevArk.enabled) {
    return { ...settings, volcengineArk: nextArk };
  }

  const nextProviders = settings.providers.map((p) =>
    p.id === VOLCENGINE_ARK_PROVIDER_ID &&
    p.type === 'openai-compatible' &&
    isVolcengineArkEndpoint(p.baseUrl)
      ? { ...p, apiKey: key }
      : p
  );
  const syncStt =
    isVolcengineArkEndpoint(settings.stt.cloudBaseUrl) ||
    settings.stt.cloudModel.toLowerCase().includes('doubao');

  return {
    ...settings,
    providers: nextProviders,
    stt: syncStt ? { ...settings.stt, cloudApiKey: key } : settings.stt,
    volcengineArk: nextArk,
  };
}

export async function loadSettings(): Promise<AppSettings> {
  const raw = await chrome.storage.local.get([SETTINGS_KEY, BILIBILI_THEME_STORAGE_KEY]);
  const saved = raw[SETTINGS_KEY] as Partial<AppSettings> | undefined;
  const storedBiliTheme = raw[BILIBILI_THEME_STORAGE_KEY];
  const bilibiliTheme = normalizeBilibiliThemeSettings(
    storedBiliTheme ?? saved?.bilibiliTheme
  );
  const live2dCompanion = normalizeLive2DCompanionSettings(saved?.live2dCompanion);

  if (!saved) {
    return {
      ...structuredClone(DEFAULT_SETTINGS),
      bilibiliTheme,
      live2dCompanion,
      volcengineArk: { ...DEFAULT_VOLCENGINE_ARK_CONFIG },
    };
  }
  const baseProviders =
    Array.isArray(saved.providers) && saved.providers.length > 0
      ? saved.providers
      : structuredClone(DEFAULT_PROVIDERS);
  const hasArkPreset = baseProviders.some((p) => p.id === VOLCENGINE_ARK_PROVIDER_ID);
  const defaultArkProvider = DEFAULT_PROVIDERS.find((p) => p.id === VOLCENGINE_ARK_PROVIDER_ID)!;
  const providers = hasArkPreset
    ? baseProviders
    : [...baseProviders, structuredClone(defaultArkProvider)];

  const activeProviderId =
    saved.activeProviderId && providers.some((p) => p.id === saved.activeProviderId)
      ? saved.activeProviderId
      : providers[0].id;

  return {
    theme: saved.theme ?? DEFAULT_SETTINGS.theme,
    activeProviderId,
    providers,
    stt: {
      ...DEFAULT_SETTINGS.stt,
      ...(saved.stt ?? {}),
    },
    bilibiliTheme,
    live2dCompanion,
    volcengineArk: normalizeVolcengineArkConfig(saved.volcengineArk),
    companionMemoryEnabled:
      typeof saved.companionMemoryEnabled === 'boolean'
        ? saved.companionMemoryEnabled
        : DEFAULT_SETTINGS.companionMemoryEnabled,
    memoryWatchThresholdMinutes: normalizeMemoryWatchThresholdMinutes(
      saved.memoryWatchThresholdMinutes
    ),
    syncBilibiliHistory:
      typeof saved.syncBilibiliHistory === 'boolean'
        ? saved.syncBilibiliHistory
        : DEFAULT_SETTINGS.syncBilibiliHistory,
    lastHistorySyncAt:
      typeof saved.lastHistorySyncAt === 'number' && Number.isFinite(saved.lastHistorySyncAt)
        ? saved.lastHistorySyncAt
        : null,
  };
}

export async function updateLastHistorySyncAt(timestamp: number): Promise<void> {
  const safeTs = Number.isFinite(timestamp) && timestamp > 0 ? Math.round(timestamp) : Date.now();
  const current = await loadSettings();
  await saveSettings({
    ...current,
    lastHistorySyncAt: safeTs,
  });
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const normalizedBiliTheme = normalizeBilibiliThemeSettings(settings.bilibiliTheme);
  const normalizedCompanion = normalizeLive2DCompanionSettings(settings.live2dCompanion);
  await chrome.storage.local.set({
    [SETTINGS_KEY]: {
      ...settings,
      bilibiliTheme: normalizedBiliTheme,
      live2dCompanion: normalizedCompanion,
    },
    [BILIBILI_THEME_STORAGE_KEY]: normalizedBiliTheme,
  });
}

export async function loadDockLauncherTop(): Promise<number | null> {
  try {
    const raw = await chrome.storage.local.get(DOCK_LAUNCHER_TOP_KEY);
    const val = raw[DOCK_LAUNCHER_TOP_KEY];
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export async function saveDockLauncherTop(top: number): Promise<void> {
  try {
    await chrome.storage.local.set({ [DOCK_LAUNCHER_TOP_KEY]: Math.round(top) });
  } catch {
    // ignore
  }
}

export async function loadCardGeometry(): Promise<FloatingCardGeometry | null> {
  try {
    const raw = await chrome.storage.local.get(CARD_GEOMETRY_KEY);
    const saved = raw[CARD_GEOMETRY_KEY] as Partial<FloatingCardGeometry> | undefined;
    if (
      saved &&
      typeof saved.x === 'number' &&
      typeof saved.y === 'number' &&
      typeof saved.width === 'number' &&
      typeof saved.height === 'number' &&
      Number.isFinite(saved.x) &&
      Number.isFinite(saved.y) &&
      Number.isFinite(saved.width) &&
      Number.isFinite(saved.height)
    ) {
      return {
        x: saved.x,
        y: saved.y,
        width: saved.width,
        height: saved.height,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCardGeometry(geometry: FloatingCardGeometry): Promise<void> {
  try {
    await chrome.storage.local.set({ [CARD_GEOMETRY_KEY]: geometry });
  } catch {
    // ignore storage write errors
  }
}

export async function clearCardGeometry(): Promise<void> {
  try {
    await chrome.storage.local.remove(CARD_GEOMETRY_KEY);
  } catch {
    // ignore
  }
}

export async function loadCardOpenPreference(): Promise<boolean | null> {
  try {
    const raw = await chrome.storage.local.get(CARD_OPEN_KEY);
    return typeof raw[CARD_OPEN_KEY] === 'boolean' ? (raw[CARD_OPEN_KEY] as boolean) : null;
  } catch {
    return null;
  }
}

export async function saveCardOpenPreference(open: boolean): Promise<void> {
  try {
    await chrome.storage.local.set({ [CARD_OPEN_KEY]: open });
  } catch {
    // ignore
  }
}

export async function loadDisplayModePreference(): Promise<CardDisplayMode | null> {
  try {
    const raw = await chrome.storage.local.get(DISPLAY_MODE_STORAGE_KEY);
    return normalizeDisplayMode(raw[DISPLAY_MODE_STORAGE_KEY]);
  } catch {
    return null;
  }
}

export async function saveDisplayModePreference(mode: CardDisplayMode): Promise<void> {
  try {
    await chrome.storage.local.set({ [DISPLAY_MODE_STORAGE_KEY]: mode });
  } catch {
    // ignore
  }
}

function stripImagesFromChatHistory(history?: ChatMessage[]): ChatMessage[] | undefined {
  if (!Array.isArray(history)) return history;
  return history.map((msg) => {
    if (!msg.images || msg.images.length === 0) return msg;
    const { images: _dropped, ...rest } = msg;
    return rest;
  });
}

/**
 * Bound persisted image attachments per video so Chrome's storage.local quota is never blown:
 * - Drops oversized individual image data URLs (> maxImageDataUrlChars)
 * - Retains at most `maxImagesPerVideo` most recent image attachments per video
 */
export function sanitizeVideoCacheEntryForStorage(
  entry: VideoCacheEntry,
  options?: {
    maxImagesPerVideo?: number;
    maxImageDataUrlChars?: number;
  }
): VideoCacheEntry {
  const maxImages = options?.maxImagesPerVideo ?? MAX_PERSISTED_IMAGES_PER_VIDEO;
  const maxChars = options?.maxImageDataUrlChars ?? MAX_PERSISTED_IMAGE_DATA_URL_CHARS;

  if (!Array.isArray(entry.chatHistory) || entry.chatHistory.length === 0) {
    return entry;
  }

  let remainingImages = Math.max(0, maxImages);
  const nextHistory: ChatMessage[] = new Array(entry.chatHistory.length);

  // Walk newest -> oldest so the most recent thumbnails are preserved
  for (let i = entry.chatHistory.length - 1; i >= 0; i--) {
    const msg = entry.chatHistory[i];
    if (!msg.images || msg.images.length === 0) {
      nextHistory[i] = msg;
      continue;
    }

    const kept = msg.images.filter((img) => {
      if (remainingImages <= 0) return false;
      if (!img || typeof img.dataUrl !== 'string' || img.dataUrl.length === 0) return false;
      // Silently auto-captured pause frames must never be persisted into chat history bubbles
      if (isAutoCapturedFrame(img)) return false;
      if (img.dataUrl.length > maxChars) return false;
      remainingImages -= 1;
      return true;
    });

    if (kept.length > 0) {
      nextHistory[i] = { ...msg, images: kept };
    } else {
      const { images: _dropped, ...rest } = msg;
      nextHistory[i] = rest;
    }
  }

  return {
    ...entry,
    chatHistory: nextHistory,
  };
}

export function pruneVideoCacheMap(
  map: Record<string, VideoCacheEntry>,
  protectedKey?: string,
  maxEntries = MAX_CACHED_VIDEOS,
  maxBytes = MAX_CACHE_BYTES
): Record<string, VideoCacheEntry> {
  const next: Record<string, VideoCacheEntry> = {};
  for (const [k, v] of Object.entries(map)) {
    next[k] = sanitizeVideoCacheEntryForStorage(v);
  }

  const sortedOldestFirst = () =>
    Object.keys(next).sort((a, b) => (next[a]?.updatedAt ?? 0) - (next[b]?.updatedAt ?? 0));

  // Enforce entry count cap
  const keys = sortedOldestFirst();
  if (keys.length > maxEntries) {
    let toRemove = keys.length - maxEntries;
    for (const k of keys) {
      if (toRemove <= 0) break;
      if (k === protectedKey) continue;
      delete next[k];
      toRemove -= 1;
    }
  }

  // Enforce approximate byte budget
  const encoder = new TextEncoder();
  const serializedSize = () => encoder.encode(JSON.stringify(next)).length;

  // Step 1: Strip image attachments from non-protected entries first if over budget
  if (serializedSize() > maxBytes) {
    for (const k of sortedOldestFirst()) {
      if (k === protectedKey) continue;
      const entry = next[k];
      if (entry?.chatHistory?.some((m) => m.images && m.images.length > 0)) {
        next[k] = {
          ...entry,
          chatHistory: stripImagesFromChatHistory(entry.chatHistory),
        };
        if (serializedSize() <= maxBytes) break;
      }
    }
  }

  // Step 2: Evict oldest videos while keeping protectedKey
  while (Object.keys(next).length > 1 && serializedSize() > maxBytes) {
    const oldest = sortedOldestFirst().find((k) => k !== protectedKey);
    if (!oldest) break;
    delete next[oldest];
  }

  // Step 3: If protectedKey alone still exceeds byte budget, strip its persisted image attachments
  if (protectedKey && next[protectedKey] && serializedSize() > maxBytes) {
    next[protectedKey] = {
      ...next[protectedKey],
      chatHistory: stripImagesFromChatHistory(next[protectedKey].chatHistory),
    };
  }

  return next;
}

export async function loadVideoCache(videoKey: string): Promise<VideoCacheEntry | null> {
  const raw = await chrome.storage.local.get(VIDEO_CACHE_KEY);
  const map = raw[VIDEO_CACHE_KEY];
  if (!map || typeof map !== 'object') return null;
  return (map as Record<string, VideoCacheEntry>)[videoKey] ?? null;
}

export async function saveVideoCache(videoKey: string, entry: VideoCacheEntry): Promise<void> {
  const run = async () => {
    const raw = await chrome.storage.local.get(VIDEO_CACHE_KEY);
    const existing =
      raw[VIDEO_CACHE_KEY] && typeof raw[VIDEO_CACHE_KEY] === 'object'
        ? (raw[VIDEO_CACHE_KEY] as Record<string, VideoCacheEntry>)
        : {};
    const sanitizedEntry = sanitizeVideoCacheEntryForStorage({
      ...entry,
      updatedAt: Date.now(),
    });
    const updated: Record<string, VideoCacheEntry> = {
      ...existing,
      [videoKey]: sanitizedEntry,
    };

    let pruned = pruneVideoCacheMap(updated, videoKey);
    try {
      await chrome.storage.local.set({ [VIDEO_CACHE_KEY]: pruned });
    } catch {
      // On storage quota error, aggressively shrink to only the newest entry (without images) and retry once
      pruned = {
        [videoKey]: {
          ...sanitizedEntry,
          chatHistory: stripImagesFromChatHistory(sanitizedEntry.chatHistory),
        },
      };
      try {
        await chrome.storage.local.set({ [VIDEO_CACHE_KEY]: pruned });
      } catch {
        // Ignore if single entry still exceeds quota
      }
    }
  };

  cacheWriteQueue = cacheWriteQueue.then(run, run);
  return cacheWriteQueue;
}

export async function clearAllVideoCache(): Promise<void> {
  const run = async () => {
    await chrome.storage.local.remove([VIDEO_CACHE_KEY, COMPANION_CUES_CACHE_KEY]);
  };
  cacheWriteQueue = cacheWriteQueue.then(run, run);
  return cacheWriteQueue;
}

interface CompanionCueCacheRecord {
  cues: CompanionCue[];
  updatedAt: number;
}

export async function loadCompanionCueCache(cacheKey: string): Promise<CompanionCue[] | null> {
  try {
    const raw = await chrome.storage.local.get(COMPANION_CUES_CACHE_KEY);
    const map = raw[COMPANION_CUES_CACHE_KEY];
    if (!map || typeof map !== 'object') return null;
    const rec = (map as Record<string, CompanionCueCacheRecord>)[cacheKey];
    if (!rec || !Array.isArray(rec.cues) || rec.cues.length === 0) return null;
    return rec.cues;
  } catch {
    return null;
  }
}

export async function saveCompanionCueCache(cacheKey: string, cues: CompanionCue[]): Promise<void> {
  if (!cacheKey || cues.length === 0) return;
  try {
    const raw = await chrome.storage.local.get(COMPANION_CUES_CACHE_KEY);
    const existing =
      raw[COMPANION_CUES_CACHE_KEY] && typeof raw[COMPANION_CUES_CACHE_KEY] === 'object'
        ? (raw[COMPANION_CUES_CACHE_KEY] as Record<string, CompanionCueCacheRecord>)
        : {};
    const next: Record<string, CompanionCueCacheRecord> = {
      ...existing,
      [cacheKey]: { cues, updatedAt: Date.now() },
    };
    const keys = Object.keys(next).sort(
      (a, b) => (next[a]?.updatedAt ?? 0) - (next[b]?.updatedAt ?? 0)
    );
    let excess = keys.length - MAX_CACHED_COMPANION_SCRIPTS;
    for (const k of keys) {
      if (excess <= 0) break;
      if (k === cacheKey) continue;
      delete next[k];
      excess -= 1;
    }
    await chrome.storage.local.set({ [COMPANION_CUES_CACHE_KEY]: next });
  } catch {
    // ignore storage errors
  }
}
