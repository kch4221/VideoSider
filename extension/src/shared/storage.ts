import type { AppSettings, FloatingCardGeometry, ProviderProfile, VideoCacheEntry } from './types';

const SETTINGS_KEY = 'videosider_settings_v1';
const VIDEO_CACHE_KEY = 'videosider_video_cache_v1';
const CARD_GEOMETRY_KEY = 'videosider_card_geometry_v1';
const CARD_OPEN_KEY = 'videosider_card_open_v1';
const MAX_CACHED_VIDEOS = 25;
// Stay well below Chrome's 10MB chrome.storage.local quota
const MAX_CACHE_BYTES = 4 * 1024 * 1024;

let cacheWriteQueue: Promise<void> = Promise.resolve();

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
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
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

export function pruneVideoCacheMap(
  map: Record<string, VideoCacheEntry>,
  protectedKey?: string,
  maxEntries = MAX_CACHED_VIDEOS,
  maxBytes = MAX_CACHE_BYTES
): Record<string, VideoCacheEntry> {
  const next: Record<string, VideoCacheEntry> = { ...map };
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
  while (Object.keys(next).length > 1 && encoder.encode(JSON.stringify(next)).length > maxBytes) {
    const oldest = sortedOldestFirst().find((k) => k !== protectedKey);
    if (!oldest) break;
    delete next[oldest];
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
    const updated: Record<string, VideoCacheEntry> = {
      ...existing,
      [videoKey]: { ...entry, updatedAt: Date.now() },
    };

    let pruned = pruneVideoCacheMap(updated, videoKey);
    try {
      await chrome.storage.local.set({ [VIDEO_CACHE_KEY]: pruned });
    } catch {
      // On storage quota error, aggressively shrink to only the newest entry and retry once
      pruned = { [videoKey]: updated[videoKey] };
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
    await chrome.storage.local.remove(VIDEO_CACHE_KEY);
  };
  cacheWriteQueue = cacheWriteQueue.then(run, run);
  return cacheWriteQueue;
}
