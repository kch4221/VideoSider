import {
  BILIBILI_THEME_CACHE_LS_KEY,
  BILIBILI_THEME_STORAGE_KEY,
  BILIBILI_THEME_STYLE_ID,
  buildBilibiliThemeCss,
  DEFAULT_BILIBILI_THEME,
  getBilibiliPresetMeta,
  normalizeBilibiliThemeSettings,
  type BilibiliThemeSettings,
} from '../shared/bilibiliTheme';

const GLOBAL_FLAG = '__VIDEOSIDER_BILI_THEME_INIT__';
const win = window as unknown as Record<string, unknown>;

if (!win[GLOBAL_FLAG]) {
  win[GLOBAL_FLAG] = true;

  function resolveWallpaperUrl(settings: BilibiliThemeSettings): string | null {
    const meta = getBilibiliPresetMeta(settings.preset);
    if (!meta.isCartoon || !meta.wallpaperPath) return null;
    try {
      return chrome.runtime?.id ? chrome.runtime.getURL(meta.wallpaperPath) : null;
    } catch {
      return null;
    }
  }

  function readCachedThemeSync(): BilibiliThemeSettings {
    try {
      const raw = window.localStorage.getItem(BILIBILI_THEME_CACHE_LS_KEY);
      if (raw) {
        return normalizeBilibiliThemeSettings(JSON.parse(raw));
      }
    } catch {
      // ignore localStorage access restrictions
    }
    return { ...DEFAULT_BILIBILI_THEME };
  }

  function writeCachedThemeSync(settings: BilibiliThemeSettings): void {
    try {
      window.localStorage.setItem(BILIBILI_THEME_CACHE_LS_KEY, JSON.stringify(settings));
    } catch {
      // ignore localStorage quota/privacy errors
    }
  }

  function applyBilibiliTheme(settings: BilibiliThemeSettings): void {
    const root = document.documentElement;
    if (!root) return;

    const existingStyle = document.getElementById(
      BILIBILI_THEME_STYLE_ID
    ) as HTMLStyleElement | null;

    if (!settings.enabled) {
      root.dataset.videosiderBiliTheme = 'off';
      delete root.dataset.videosiderBiliPreset;
      delete root.dataset.videosiderBiliGlass;
      if (existingStyle) {
        existingStyle.remove();
      }
      return;
    }

    const wallpaperUrl = resolveWallpaperUrl(settings);
    const cssText = buildBilibiliThemeCss(settings, wallpaperUrl);

    root.dataset.videosiderBiliTheme = 'on';
    root.dataset.videosiderBiliPreset = settings.preset;
    root.dataset.videosiderBiliGlass = settings.glassStrength;

    let styleEl = existingStyle;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = BILIBILI_THEME_STYLE_ID;
      (document.head || root).appendChild(styleEl);
    }
    if (styleEl.textContent !== cssText) {
      styleEl.textContent = cssText;
    }
  }

  // 1. Synchronous zero-flash apply at document_start using local cache (defaults to green-cartoon ON)
  const initialSyncSettings = readCachedThemeSync();
  applyBilibiliTheme(initialSyncSettings);

  // 2. Reconcile immediately with authoritative chrome.storage.local
  try {
    chrome.storage.local.get(BILIBILI_THEME_STORAGE_KEY, (raw) => {
      if (chrome.runtime.lastError) return;
      const stored = normalizeBilibiliThemeSettings(raw?.[BILIBILI_THEME_STORAGE_KEY]);
      writeCachedThemeSync(stored);
      applyBilibiliTheme(stored);
    });
  } catch {
    // ignore if extension context unavailable
  }

  // 3. Live updates without refreshing the page whenever user toggles or changes preset
  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (Object.prototype.hasOwnProperty.call(changes, BILIBILI_THEME_STORAGE_KEY)) {
        const next = normalizeBilibiliThemeSettings(
          changes[BILIBILI_THEME_STORAGE_KEY]?.newValue
        );
        writeCachedThemeSync(next);
        applyBilibiliTheme(next);
      }
    });
  } catch {
    // ignore
  }
}
