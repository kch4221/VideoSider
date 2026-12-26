import type { AppSettings, ProviderProfile, VideoCacheEntry } from './types';

const SETTINGS_KEY = 'videosider_settings_v1';
const VIDEO_CACHE_KEY = 'videosider_video_cache_v1';
const MAX_CACHED_VIDEOS = 40;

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
  defaultSummaryPreset: 'concise',
};

export async function loadSettings(): Promise<AppSettings> {
  const raw = await chrome.storage.local.get(SETTINGS_KEY);
  const saved = raw[SETTINGS_KEY] as Partial<AppSettings> | undefined;
  if (!saved) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const providers =
    Array.isArray(saved.providers) && saved.providers.length > 0
      ? saved.providers
      : structuredClone(DEFAULT_PROVIDERS);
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
    defaultSummaryPreset: saved.defaultSummaryPreset ?? DEFAULT_SETTINGS.defaultSummaryPreset,
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function loadVideoCache(videoKey: string): Promise<VideoCacheEntry | null> {
  const raw = await chrome.storage.local.get(VIDEO_CACHE_KEY);
  const map = (raw[VIDEO_CACHE_KEY] as Record<string, VideoCacheEntry> | undefined) ?? {};
  return map[videoKey] ?? null;
}

export async function saveVideoCache(videoKey: string, entry: VideoCacheEntry): Promise<void> {
  const raw = await chrome.storage.local.get(VIDEO_CACHE_KEY);
  const map = (raw[VIDEO_CACHE_KEY] as Record<string, VideoCacheEntry> | undefined) ?? {};
  map[videoKey] = { ...entry, updatedAt: Date.now() };

  // Evict oldest entries if exceeding cap
  const keys = Object.keys(map);
  if (keys.length > MAX_CACHED_VIDEOS) {
    keys
      .sort((a, b) => (map[a].updatedAt ?? 0) - (map[b].updatedAt ?? 0))
      .slice(0, keys.length - MAX_CACHED_VIDEOS)
      .forEach((k) => {
        delete map[k];
      });
  }

  await chrome.storage.local.set({ [VIDEO_CACHE_KEY]: map });
}

export async function clearAllVideoCache(): Promise<void> {
  await chrome.storage.local.remove(VIDEO_CACHE_KEY);
}
