export type BilibiliThemePreset =
  | 'green-cartoon'
  | 'cream-cartoon'
  | 'green-solid'
  | 'cream-solid';

export type CartoonWallpaperPreset = 'green-cartoon' | 'cream-cartoon';
export type WallpaperSourceKind = 'override' | 'default';
export type BundledWallpaperSources = Partial<
  Record<CartoonWallpaperPreset, WallpaperSourceKind>
>;

export const CARTOON_WALLPAPER_PRESETS: readonly CartoonWallpaperPreset[] = [
  'green-cartoon',
  'cream-cartoon',
];

export const CARTOON_WALLPAPER_FALLBACK_MAP: Record<
  CartoonWallpaperPreset,
  BilibiliThemePreset
> = {
  'green-cartoon': 'green-solid',
  'cream-cartoon': 'cream-solid',
};

export type GlassStrength = 'fast' | 'airy' | 'standard' | 'frosted';

export interface BilibiliThemeSettings {
  enabled: boolean;
  preset: BilibiliThemePreset;
  glassStrength: GlassStrength;
}

export interface BilibiliThemePresetMeta {
  id: BilibiliThemePreset;
  label: string;
  shortLabel: string;
  description: string;
  tone: 'green' | 'cream';
  isCartoon: boolean;
  wallpaperPath: string | null;
  swatchColors: [string, string, string];
}

export interface GlassStrengthMeta {
  id: GlassStrength;
  label: string;
  description: string;
  blurPx: number;
  saturatePct: number;
  cardAlpha: number;
  cardStrongAlpha: number;
  popoverAlpha: number;
  hazeAlpha: number;
}

export interface BilibiliThemeTokens {
  tone: 'green' | 'cream';
  baseColor: string;
  solidGradient: string;
  hazeGradient: string;
  glassBg: string;
  glassBgSoft: string;
  glassBgStrong: string;
  glassPopoverBg: string;
  glassBorder: string;
  glassBorderStrong: string;
  specularTop: string;
  specularBottom: string;
  shadow: string;
  shadowHover: string;
  text1: string;
  text2: string;
  text3: string;
  textLink: string;
  lineLight: string;
  lineRegular: string;
  blurPx: number;
  saturatePct: number;
}

export const BILIBILI_THEME_STORAGE_KEY = 'videosider_bilibili_theme_v1';
export const BILIBILI_THEME_STYLE_ID = 'videosider-bili-eyecare-theme';
export const BILIBILI_THEME_CACHE_LS_KEY = '__videosider_bili_theme_cache_v1__';

/**
 * Top-sky backdrops for original tracked cartoon-animal default wallpapers
 * (`extension/public/wallpapers/eyecare-green-default.jpg` / `eyecare-cream-default.jpg`).
 * Smoothly blends base sky `#E2F0E1` / `#F8F2DC` into the sampled top pixel row
 * so <= 16:9 viewports (e.g. 16:10 MacBooks) extend the sky seamlessly with zero crop.
 */
export const GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR = '#E2F0E1';
const GREEN_CARTOON_DEFAULT_TOP_SKY_GRADIENT =
  'linear-gradient(180deg, #E2F0E1 0%, #D9EBD7 12%, #D8EBD7 100%)';

export const CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR = '#F8F2DC';
const CREAM_CARTOON_DEFAULT_TOP_SKY_GRADIENT =
  'linear-gradient(180deg, #F8F2DC 0%, #F4EED1 12%, #F4EED0 100%)';

/**
 * Top-sky backdrops for local gitignored custom override wallpapers
 * (`extension/public/wallpapers/eyecare-green.jpg` / `eyecare-cream.jpg`).
 */
export const GREEN_CARTOON_OVERRIDE_TOP_SKY_COLOR = '#E0EEDC';
const GREEN_CARTOON_OVERRIDE_TOP_SKY_GRADIENT =
  'linear-gradient(90deg, #DBE9D6 0%, #DCEAD8 20%, #E2EFDE 35%, #E3F1DF 65%, #DEECDA 85%, #DDEBD9 100%)';

export const CREAM_CARTOON_OVERRIDE_TOP_SKY_COLOR = '#F4EFD2';
const CREAM_CARTOON_OVERRIDE_TOP_SKY_GRADIENT =
  'linear-gradient(90deg, #F8F3DB 0%, #F6F1D4 10%, #F4EECE 20%, #F1EBCC 35%, #F6F1D4 50%, #F4EFD1 65%, #F5F0D5 85%, #F6F1D8 100%)';

export const GREEN_CARTOON_TOP_SKY_COLOR = GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR;
export const CREAM_CARTOON_TOP_SKY_COLOR = CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR;

export const BILIBILI_THEME_PRESETS: BilibiliThemePresetMeta[] = [
  {
    id: 'green-cartoon',
    label: '护眼绿 · 卡通插画',
    shortLabel: '护眼绿插画',
    description: '浅绿森林小动物水彩插画 + 柔和玻璃卡片',
    tone: 'green',
    isCartoon: true,
    wallpaperPath: 'wallpapers/eyecare-green.jpg',
    swatchColors: ['#DCECE0', '#EBF4EC', '#9DC3A8'],
  },
  {
    id: 'cream-cartoon',
    label: '护眼浅黄 · 卡通插画',
    shortLabel: '护眼浅黄插画',
    description: '奶油草地小动物水彩插画 + 暖色玻璃卡片',
    tone: 'cream',
    isCartoon: true,
    wallpaperPath: 'wallpapers/eyecare-cream.jpg',
    swatchColors: ['#F6F1D4', '#EFE8C2', '#DEC98A'],
  },
  {
    id: 'green-solid',
    label: '纯色护眼绿',
    shortLabel: '纯色护眼绿',
    description: '极简豆沙青绿柔光渐变 + 液态玻璃',
    tone: 'green',
    isCartoon: false,
    wallpaperPath: null,
    swatchColors: ['#E4EFE6', '#D7E7DB', '#EEF5EF'],
  },
  {
    id: 'cream-solid',
    label: '纯色护眼浅黄',
    shortLabel: '纯色护眼浅黄',
    description: '极简奶油浅黄柔光渐变 + 液态玻璃',
    tone: 'cream',
    isCartoon: false,
    wallpaperPath: null,
    swatchColors: ['#F7F2DC', '#EDE5C2', '#FAF6E6'],
  },
];

/**
 * Tuned for silky 60fps on Bilibili:
 * - 'fast': zero backdrop-filter (native GPU speed, crisp milky translucent glass)
 * - 'airy': light 8px blur on top chrome/popovers only
 * - 'standard': balanced 10px blur on top chrome/popovers only (default)
 * - 'frosted': 14px soft frost on top chrome/popovers only
 * Repeating feed cards, recommendation items, and comments NEVER use backdrop-filter.
 */
export const GLASS_STRENGTH_OPTIONS: GlassStrengthMeta[] = [
  {
    id: 'fast',
    label: '极速',
    description: '关闭背景模糊，纯透明玻璃质感，原生 60fps 极致流畅',
    blurPx: 0,
    saturatePct: 100,
    cardAlpha: 0.84,
    cardStrongAlpha: 0.92,
    popoverAlpha: 0.96,
    hazeAlpha: 0.28,
  },
  {
    id: 'airy',
    label: '清透',
    description: '轻量 8px 顶栏模糊，壁纸通透轻盈',
    blurPx: 8,
    saturatePct: 125,
    cardAlpha: 0.74,
    cardStrongAlpha: 0.84,
    popoverAlpha: 0.92,
    hazeAlpha: 0.22,
  },
  {
    id: 'standard',
    label: '标准',
    description: '10px 流畅液态玻璃，性能与阅读清晰度均衡',
    blurPx: 10,
    saturatePct: 135,
    cardAlpha: 0.8,
    cardStrongAlpha: 0.88,
    popoverAlpha: 0.94,
    hazeAlpha: 0.3,
  },
  {
    id: 'frosted',
    label: '柔雾',
    description: '14px 柔和磨砂，文字对比度最高',
    blurPx: 14,
    saturatePct: 145,
    cardAlpha: 0.85,
    cardStrongAlpha: 0.91,
    popoverAlpha: 0.96,
    hazeAlpha: 0.38,
  },
];

const VALID_PRESETS = new Set<BilibiliThemePreset>(
  BILIBILI_THEME_PRESETS.map((p) => p.id)
);
const VALID_STRENGTHS = new Set<GlassStrength>(
  GLASS_STRENGTH_OPTIONS.map((g) => g.id)
);

export function getBundledAvailableWallpapers(): CartoonWallpaperPreset[] {
  if (
    typeof __AVAILABLE_WALLPAPER_PRESETS__ === 'undefined' ||
    !Array.isArray(__AVAILABLE_WALLPAPER_PRESETS__)
  ) {
    return [];
  }
  return __AVAILABLE_WALLPAPER_PRESETS__.filter(
    (id): id is CartoonWallpaperPreset =>
      id === 'green-cartoon' || id === 'cream-cartoon'
  );
}

export function getBundledWallpaperSources(): BundledWallpaperSources {
  if (
    typeof __BUNDLED_WALLPAPER_SOURCES__ === 'undefined' ||
    !__BUNDLED_WALLPAPER_SOURCES__ ||
    typeof __BUNDLED_WALLPAPER_SOURCES__ !== 'object'
  ) {
    return {};
  }
  const out: BundledWallpaperSources = {};
  for (const key of CARTOON_WALLPAPER_PRESETS) {
    const val = __BUNDLED_WALLPAPER_SOURCES__[key];
    if (val === 'override' || val === 'default') {
      out[key] = val;
    }
  }
  return out;
}

export function getCartoonTopSkyBackdrop(
  preset: CartoonWallpaperPreset,
  sourceKind?: WallpaperSourceKind
): { color: string; gradient: string } {
  const isOverride = sourceKind === 'override';
  if (preset === 'cream-cartoon') {
    return isOverride
      ? {
          color: CREAM_CARTOON_OVERRIDE_TOP_SKY_COLOR,
          gradient: CREAM_CARTOON_OVERRIDE_TOP_SKY_GRADIENT,
        }
      : {
          color: CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR,
          gradient: CREAM_CARTOON_DEFAULT_TOP_SKY_GRADIENT,
        };
  }
  return isOverride
    ? {
        color: GREEN_CARTOON_OVERRIDE_TOP_SKY_COLOR,
        gradient: GREEN_CARTOON_OVERRIDE_TOP_SKY_GRADIENT,
      }
    : {
        color: GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR,
        gradient: GREEN_CARTOON_DEFAULT_TOP_SKY_GRADIENT,
      };
}

export function isWallpaperPresetAvailable(
  preset: BilibiliThemePreset,
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): boolean {
  if (preset === 'green-cartoon' || preset === 'cream-cartoon') {
    return availableWallpapers.includes(preset);
  }
  return true;
}

export function resolveEffectiveThemePreset(
  preset: BilibiliThemePreset,
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): BilibiliThemePreset {
  if (!VALID_PRESETS.has(preset)) {
    return resolveEffectiveThemePreset('green-cartoon', availableWallpapers);
  }
  if (
    (preset === 'green-cartoon' || preset === 'cream-cartoon') &&
    !availableWallpapers.includes(preset)
  ) {
    return CARTOON_WALLPAPER_FALLBACK_MAP[preset];
  }
  return preset;
}

export function getAvailableThemePresets(
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): BilibiliThemePresetMeta[] {
  return BILIBILI_THEME_PRESETS.filter(
    (p) => !p.isCartoon || availableWallpapers.includes(p.id)
  );
}

export function getDefaultBilibiliThemePreset(
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): BilibiliThemePreset {
  return resolveEffectiveThemePreset('green-cartoon', availableWallpapers);
}

export function getDefaultBilibiliTheme(
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): BilibiliThemeSettings {
  return {
    enabled: true,
    preset: getDefaultBilibiliThemePreset(availableWallpapers),
    glassStrength: 'standard',
  };
}

export const DEFAULT_BILIBILI_THEME: BilibiliThemeSettings = getDefaultBilibiliTheme();

export function resolveWallpaperUrlForPreset(
  preset: BilibiliThemePreset,
  getUrl: (path: string) => string | null,
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): string | null {
  const effectivePreset = resolveEffectiveThemePreset(preset, availableWallpapers);
  const meta = getBilibiliPresetMeta(effectivePreset);
  if (!meta.isCartoon || !meta.wallpaperPath) {
    return null;
  }
  return getUrl(meta.wallpaperPath);
}

export function normalizeBilibiliThemeSettings(
  raw: unknown,
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): BilibiliThemeSettings {
  const defaults = getDefaultBilibiliTheme(availableWallpapers);
  if (!raw || typeof raw !== 'object') {
    return { ...defaults };
  }
  const obj = raw as Partial<BilibiliThemeSettings>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : defaults.enabled;
  const rawPreset: BilibiliThemePreset =
    typeof obj.preset === 'string' && VALID_PRESETS.has(obj.preset as BilibiliThemePreset)
      ? (obj.preset as BilibiliThemePreset)
      : defaults.preset;
  const preset = resolveEffectiveThemePreset(rawPreset, availableWallpapers);
  const glassStrength =
    typeof obj.glassStrength === 'string' &&
    VALID_STRENGTHS.has(obj.glassStrength as GlassStrength)
      ? (obj.glassStrength as GlassStrength)
      : defaults.glassStrength;

  return { enabled, preset, glassStrength };
}

export function getBilibiliPresetMeta(preset: BilibiliThemePreset): BilibiliThemePresetMeta {
  return (
    BILIBILI_THEME_PRESETS.find((p) => p.id === preset) ?? BILIBILI_THEME_PRESETS[0]
  );
}

export function getGlassStrengthMeta(strength: GlassStrength): GlassStrengthMeta {
  return (
    GLASS_STRENGTH_OPTIONS.find((g) => g.id === strength) ??
    GLASS_STRENGTH_OPTIONS.find((g) => g.id === 'standard')!
  );
}

export function getBilibiliThemeTokens(
  settings: BilibiliThemeSettings,
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers()
): BilibiliThemeTokens {
  const effectivePreset = resolveEffectiveThemePreset(settings.preset, availableWallpapers);
  const presetMeta = getBilibiliPresetMeta(effectivePreset);
  const glassMeta = getGlassStrengthMeta(settings.glassStrength);
  const isCream = presetMeta.tone === 'cream';

  const cardA = glassMeta.cardAlpha;
  const cardTopA = Math.min(0.95, +(cardA + 0.08).toFixed(2));
  const cardBottomA = Math.max(0.66, +(cardA - 0.05).toFixed(2));
  const softA = Math.max(0.56, +(cardA - 0.14).toFixed(2));
  const strongA = glassMeta.cardStrongAlpha;
  const popA = glassMeta.popoverAlpha;
  const hazeTopA = glassMeta.hazeAlpha;
  const hazeMidA = +(glassMeta.hazeAlpha * 0.72).toFixed(2);
  const hazeBottomA = +(glassMeta.hazeAlpha * 0.45).toFixed(2);

  if (isCream) {
    return {
      tone: 'cream',
      baseColor: '#F5F0D6',
      solidGradient:
        'radial-gradient(110% 85% at 15% 10%, #FAF6E6 0%, #F4EFD2 48%, #ECE3BF 100%)',
      hazeGradient: `linear-gradient(180deg, rgba(248, 244, 224, ${hazeTopA}) 0%, rgba(244, 239, 210, ${hazeMidA}) 58%, rgba(238, 230, 196, ${hazeBottomA}) 100%)`,
      glassBg: `linear-gradient(145deg, rgba(255, 254, 246, ${cardTopA}) 0%, rgba(250, 246, 226, ${cardBottomA}) 100%)`,
      glassBgSoft: `rgba(253, 250, 235, ${softA})`,
      glassBgStrong: `linear-gradient(180deg, rgba(255, 254, 246, ${strongA}) 0%, rgba(249, 244, 222, ${Math.max(0.76, +(strongA - 0.05).toFixed(2))}) 100%)`,
      glassPopoverBg: `rgba(254, 252, 240, ${popA})`,
      glassBorder: 'rgba(255, 253, 240, 0.82)',
      glassBorderStrong: 'rgba(214, 198, 152, 0.62)',
      specularTop: 'rgba(255, 255, 255, 0.92)',
      specularBottom: 'rgba(176, 158, 110, 0.2)',
      shadow:
        '0 8px 24px -14px rgba(72, 58, 32, 0.14), 0 1px 4px rgba(72, 58, 32, 0.05)',
      shadowHover:
        '0 12px 28px -14px rgba(72, 58, 32, 0.19), 0 2px 8px rgba(72, 58, 32, 0.08)',
      text1: '#2A261E',
      text2: '#4F4739',
      text3: '#746A58',
      textLink: '#6F5828',
      lineLight: 'rgba(130, 114, 82, 0.16)',
      lineRegular: 'rgba(130, 114, 82, 0.24)',
      blurPx: glassMeta.blurPx,
      saturatePct: glassMeta.saturatePct,
    };
  }

  return {
    tone: 'green',
    baseColor: '#E4EFE6',
    solidGradient:
      'radial-gradient(110% 85% at 15% 10%, #EFF6F0 0%, #E3EFE5 50%, #D6E7DA 100%)',
    hazeGradient: `linear-gradient(180deg, rgba(235, 245, 237, ${hazeTopA}) 0%, rgba(227, 240, 230, ${hazeMidA}) 58%, rgba(219, 235, 223, ${hazeBottomA}) 100%)`,
    glassBg: `linear-gradient(145deg, rgba(255, 255, 255, ${cardTopA}) 0%, rgba(242, 250, 244, ${cardBottomA}) 100%)`,
    glassBgSoft: `rgba(246, 252, 247, ${softA})`,
    glassBgStrong: `linear-gradient(180deg, rgba(255, 255, 255, ${strongA}) 0%, rgba(240, 249, 243, ${Math.max(0.76, +(strongA - 0.05).toFixed(2))}) 100%)`,
    glassPopoverBg: `rgba(249, 253, 250, ${popA})`,
    glassBorder: 'rgba(255, 255, 255, 0.78)',
    glassBorderStrong: 'rgba(168, 198, 176, 0.58)',
    specularTop: 'rgba(255, 255, 255, 0.92)',
    specularBottom: 'rgba(104, 146, 118, 0.2)',
    shadow:
      '0 8px 24px -14px rgba(26, 54, 38, 0.14), 0 1px 4px rgba(26, 54, 38, 0.05)',
    shadowHover:
      '0 12px 28px -14px rgba(26, 54, 38, 0.19), 0 2px 8px rgba(26, 54, 38, 0.08)',
    text1: '#1E2A22',
    text2: '#3E5044',
    text3: '#617467',
    textLink: '#2E6A4E',
    lineLight: 'rgba(64, 102, 78, 0.15)',
    lineRegular: 'rgba(64, 102, 78, 0.24)',
    blurPx: glassMeta.blurPx,
    saturatePct: glassMeta.saturatePct,
  };
}

/**
 * Generates high-performance scoped CSS injected onto https://*.bilibili.com/* pages.
 *
 * Performance invariants:
 * - Fixed wallpaper uses pre-baked JPEG + GPU-promoted `contain: strict` with ZERO CSS `filter`.
 * - Real `backdrop-filter` is strictly limited to at most 2 coarse top-level chrome rules
 *   (sticky top nav header + transient popovers/modals), and completely omitted in `fast` mode.
 * - Repeating feed cards, recommendation items, comments, and video info panels achieve
 *   the Apple Liquid Glass look via translucent milky gradients + specular rim highlights
 *   with ZERO `backdrop-filter` GPU pass overhead and `contain: layout style` isolation.
 * - Video player, <video>, danmaku canvas, controls, and fullscreen stay 100% untouched.
 */
export function buildBilibiliThemeCss(
  settings: BilibiliThemeSettings,
  wallpaperUrl?: string | null,
  availableWallpapers: readonly string[] = getBundledAvailableWallpapers(),
  wallpaperSources: BundledWallpaperSources = getBundledWallpaperSources()
): string {
  if (!settings.enabled) {
    return '';
  }

  const effectivePreset = resolveEffectiveThemePreset(settings.preset, availableWallpapers);
  const effectiveSettings: BilibiliThemeSettings = {
    ...settings,
    preset: effectivePreset,
  };
  const presetMeta = getBilibiliPresetMeta(effectivePreset);
  const t = getBilibiliThemeTokens(effectiveSettings, availableWallpapers);

  const safeWallpaperUrl =
    presetMeta.isCartoon && wallpaperUrl
      ? wallpaperUrl.replace(/["\\()\n\r]/g, '')
      : null;

  const isGreenCartoon = effectivePreset === 'green-cartoon' && Boolean(safeWallpaperUrl);
  const isCreamCartoon = effectivePreset === 'cream-cartoon' && Boolean(safeWallpaperUrl);
  const isSideMarginCartoon = isGreenCartoon || isCreamCartoon;
  const cartoonBackdrop = isSideMarginCartoon
    ? getCartoonTopSkyBackdrop(
        effectivePreset as CartoonWallpaperPreset,
        wallpaperSources[effectivePreset as CartoonWallpaperPreset]
      )
    : null;
  const wallpaperBaseColor = cartoonBackdrop ? cartoonBackdrop.color : t.baseColor;

  const wallpaperBgImage = safeWallpaperUrl
    ? cartoonBackdrop
      ? `${t.hazeGradient}, url("${safeWallpaperUrl}"), ${cartoonBackdrop.gradient}`
      : `${t.hazeGradient}, url("${safeWallpaperUrl}")`
    : t.solidGradient;

  const sideMarginAspectMediaRule = isSideMarginCartoon
    ? `
/* Prevent horizontal cropping of far-left/far-right side-margin artwork on <= 16:9 viewports (e.g. 16:10 MacBooks) */
@media (max-aspect-ratio: 16/9) {
  html[data-videosider-bili-theme="on"]::before {
    background-size: 100% auto;
    background-position: center bottom;
    background-repeat: no-repeat;
  }
}
`
    : '';

  const hasBlur = t.blurPx > 0;
  const headerBlurDecls = hasBlur
    ? `  backdrop-filter: blur(${t.blurPx}px) saturate(${t.saturatePct}%) !important;\n  -webkit-backdrop-filter: blur(${t.blurPx}px) saturate(${t.saturatePct}%) !important;`
    : '';
  const popoverBlurPx = Math.min(14, t.blurPx);
  const popoverBlurDecls = hasBlur
    ? `  backdrop-filter: blur(${popoverBlurPx}px) saturate(${t.saturatePct}%) !important;\n  -webkit-backdrop-filter: blur(${popoverBlurPx}px) saturate(${t.saturatePct}%) !important;`
    : '';

  return `
/* VideoSider Bilibili Eye-Care + Apple Liquid Glass Theme (${effectiveSettings.preset} / ${effectiveSettings.glassStrength}) */
html[data-videosider-bili-theme="on"] {
  --vs-bili-base: ${t.baseColor};
  --vs-bili-glass-bg: ${t.glassBg};
  --vs-bili-glass-soft: ${t.glassBgSoft};
  --vs-bili-glass-strong: ${t.glassBgStrong};
  --vs-bili-glass-popover: ${t.glassPopoverBg};
  --vs-bili-glass-border: ${t.glassBorder};
  --vs-bili-glass-border-strong: ${t.glassBorderStrong};
  --vs-bili-specular-top: ${t.specularTop};
  --vs-bili-specular-bottom: ${t.specularBottom};
  --vs-bili-shadow: ${t.shadow};
  --vs-bili-shadow-hover: ${t.shadowHover};
  --vs-bili-blur: ${t.blurPx}px;
  --vs-bili-saturate: ${t.saturatePct}%;

  /* Harmonize Bilibili design tokens for crisp readability over glass */
  --bg1: transparent;
  --bg1_float: ${t.glassPopoverBg};
  --bg2: ${t.glassBgSoft};
  --bg3: ${t.glassBgSoft};
  --Bg1: transparent;
  --Bg2: ${t.glassBgSoft};
  --Bg3: ${t.glassBgSoft};
  --bg_regular: ${t.glassBgSoft};
  --graph_bg_thin: ${t.glassBgSoft};
  --graph_bg_regular: ${t.glassBgSoft};
  --graph_bg_thick: ${t.glassPopoverBg};
  --line_light: ${t.lineLight};
  --line_regular: ${t.lineRegular};
  --text1: ${t.text1};
  --text2: ${t.text2};
  --text3: ${t.text3};
  --text_link: ${t.textLink};

  background-color: ${wallpaperBaseColor} !important;
  min-height: 100%;
}

/* Fixed Eye-Care Cartoon Wallpaper / Soft Gradient Layer (GPU-promoted, zero CSS filter) */
html[data-videosider-bili-theme="on"]::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-color: ${wallpaperBaseColor};
  background-image: ${wallpaperBgImage};
  background-size: cover;
  background-position: center bottom;
  background-repeat: no-repeat;
  transform: translateZ(0);
  contain: strict;
}
${sideMarginAspectMediaRule}
/* Hide wallpaper backdrop in document fullscreen so native video fullscreen stays pure black */
html[data-videosider-bili-theme="on"]:fullscreen::before,
html[data-videosider-bili-theme="on"]:-webkit-full-screen::before {
  display: none !important;
}

/* Clear opaque Bilibili page roots & right-sidebar/recommendation wrappers so the wallpaper breathes cleanly behind Liquid Glass cards */
html[data-videosider-bili-theme="on"] body,
html[data-videosider-bili-theme="on"] #app,
html[data-videosider-bili-theme="on"] #i_cecream,
html[data-videosider-bili-theme="on"] #mirror-vdcon,
html[data-videosider-bili-theme="on"] .video-container-v1,
html[data-videosider-bili-theme="on"] .left-container,
html[data-videosider-bili-theme="on"] .left-container-under-player,
html[data-videosider-bili-theme="on"] .right-container,
html[data-videosider-bili-theme="on"] .right-container-inner,
html[data-videosider-bili-theme="on"] .right-container-inner.scroll-sticky,
html[data-videosider-bili-theme="on"] .right-container-inner .is-in-large-ab,
html[data-videosider-bili-theme="on"] #reco_list,
html[data-videosider-bili-theme="on"] .recommend-list-v1,
html[data-videosider-bili-theme="on"] .rec-list,
html[data-videosider-bili-theme="on"] .next-play,
html[data-videosider-bili-theme="on"] .next-play .rec-title,
html[data-videosider-bili-theme="on"] .right-container .bili-video-card__skeleton,
html[data-videosider-bili-theme="on"] .bili-layout,
html[data-videosider-bili-theme="on"] .bili-feed4,
html[data-videosider-bili-theme="on"] .bili-feed4-layout,
html[data-videosider-bili-theme="on"] .feed2,
html[data-videosider-bili-theme="on"] .bili-grid,
html[data-videosider-bili-theme="on"] .search-layout,
html[data-videosider-bili-theme="on"] .search-page,
html[data-videosider-bili-theme="on"] .search-page-wrapper,
html[data-videosider-bili-theme="on"] .search-content,
html[data-videosider-bili-theme="on"] .bangumi-container,
html[data-videosider-bili-theme="on"] .plp-l,
html[data-videosider-bili-theme="on"] .plp-r,
html[data-videosider-bili-theme="on"] .main-container,
html[data-videosider-bili-theme="on"] .large-header,
html[data-videosider-bili-theme="on"] .bili-header,
html[data-videosider-bili-theme="on"] .bili-dyn-home--member,
html[data-videosider-bili-theme="on"] .bili-dyn-list,
html[data-videosider-bili-theme="on"] .bili-dyn-list__items,
html[data-videosider-bili-theme="on"] .bili-dyn-list__item,
html[data-videosider-bili-theme="on"] .bili-dyn-item__main,
html[data-videosider-bili-theme="on"] .bili-dyn-item__body,
html[data-videosider-bili-theme="on"] #comment,
html[data-videosider-bili-theme="on"] bili-comments {
  background-color: transparent !important;
  background-image: none !important;
}

/* Top Sticky Navigation Bar — Single Top-Level Frosted Liquid Glass Surface */
html[data-videosider-bili-theme="on"] .bili-header .bili-header__bar.slide-down,
html[data-videosider-bili-theme="on"] .bili-header .bili-header__bar.fixed-header,
html[data-videosider-bili-theme="on"] #biliMainHeader .bili-header__bar {
  background: var(--vs-bili-glass-strong) !important;
${headerBlurDecls}
  border-bottom: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    0 6px 20px -12px rgba(24, 42, 30, 0.14) !important;
}

/* Channel Bar & Search Header — Translucent Milky Glass (Zero backdrop-filter overhead) */
html[data-videosider-bili-theme="on"] .bili-header .bili-header__channel,
html[data-videosider-bili-theme="on"] .header-channel-fixed,
html[data-videosider-bili-theme="on"] .search-header {
  background: var(--vs-bili-glass-strong) !important;
  border-bottom: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow: inset 0 1px 0 var(--vs-bili-specular-top) !important;
}

/* Video Page Panels, UP Card, Danmaku Box, Multi-P & Comments — Zero-Blur Milky Liquid Glass */
html[data-videosider-bili-theme="on"] #viewbox_report,
html[data-videosider-bili-theme="on"] .video-info-container,
html[data-videosider-bili-theme="on"] .video-toolbar-container,
html[data-videosider-bili-theme="on"] .video-desc-container,
html[data-videosider-bili-theme="on"] .video-tag-container,
html[data-videosider-bili-theme="on"] .up-panel-container,
html[data-videosider-bili-theme="on"] .members-info-container,
html[data-videosider-bili-theme="on"] #danmukuBox,
html[data-videosider-bili-theme="on"] .multi-page-v1,
html[data-videosider-bili-theme="on"] .video-pod,
html[data-videosider-bili-theme="on"] .base-video-sections-v1,
html[data-videosider-bili-theme="on"] .video-sections-v1,
html[data-videosider-bili-theme="on"] #commentapp:not(:empty),
html[data-videosider-bili-theme="on"] .search-conditions,
html[data-videosider-bili-theme="on"] .search-input-wrap,
html[data-videosider-bili-theme="on"] .nav-search-content {
  background: var(--vs-bili-glass-bg) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    var(--vs-bili-shadow) !important;
  border-radius: 16px !important;
  color: ${t.text1};
}

html[data-videosider-bili-theme="on"] #viewbox_report,
html[data-videosider-bili-theme="on"] .video-info-container,
html[data-videosider-bili-theme="on"] .video-toolbar-container,
html[data-videosider-bili-theme="on"] .video-desc-container,
html[data-videosider-bili-theme="on"] .video-tag-container,
html[data-videosider-bili-theme="on"] .up-panel-container,
html[data-videosider-bili-theme="on"] #danmukuBox,
html[data-videosider-bili-theme="on"] .multi-page-v1,
html[data-videosider-bili-theme="on"] .video-pod,
html[data-videosider-bili-theme="on"] #commentapp:not(:empty) {
  padding: 12px 14px !important;
  margin-bottom: 12px !important;
}

/* Keep comment section & <bili-comments> Shadow DOM web component fully expandable and lazy-load safe */
html[data-videosider-bili-theme="on"] #commentapp,
html[data-videosider-bili-theme="on"] #comment,
html[data-videosider-bili-theme="on"] bili-comments {
  display: block;
  height: auto !important;
  overflow: visible !important;
  contain: none !important;
}

/* While #commentapp awaits lazy hydration, never paint an empty white pill or collapse it to 0px for IntersectionObserver */
html[data-videosider-bili-theme="on"] #commentapp:empty {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
  min-height: 1px;
}

/* Keep nested inner wrappers transparent so cards never double-stack borders or shadows */
html[data-videosider-bili-theme="on"] #danmukuBox .danmaku-box,
html[data-videosider-bili-theme="on"] #danmukuBox .bui-collapse,
html[data-videosider-bili-theme="on"] .up-panel-container .up-info-container,
html[data-videosider-bili-theme="on"] .video-pod .video-pod__body,
html[data-videosider-bili-theme="on"] .video-pod .video-pod__header,
html[data-videosider-bili-theme="on"] .video-page-card-small .card-box,
html[data-videosider-bili-theme="on"] #commentapp .comment-container,
html[data-videosider-bili-theme="on"] #commentapp .bili-comment-container {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
}

/* Homepage Feed & Search Repeating Video Cards — Zero-Blur Milky Liquid Glass + Style Containment */
html[data-videosider-bili-theme="on"] .bili-video-card__wrap,
html[data-videosider-bili-theme="on"] .bili-live-card__wrap {
  background: var(--vs-bili-glass-bg) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    var(--vs-bili-shadow) !important;
  border-radius: 16px !important;
  overflow: hidden;
  contain: style;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

html[data-videosider-bili-theme="on"] .bili-video-card__wrap:hover,
html[data-videosider-bili-theme="on"] .bili-live-card__wrap:hover {
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    var(--vs-bili-shadow-hover) !important;
  border-color: var(--vs-bili-glass-border-strong) !important;
}

html[data-videosider-bili-theme="on"] .bili-video-card__info {
  padding: 10px 12px 12px !important;
}

/* Individual Right-Sidebar Recommendation Cards — Translucent Liquid Glass over Open Wallpaper (zero layout containment so lazy-load observers & popovers stay untouched) */
html[data-videosider-bili-theme="on"] .video-page-card-small,
html[data-videosider-bili-theme="on"] .video-page-operator-card-small,
html[data-videosider-bili-theme="on"] .video-page-game-card-small,
html[data-videosider-bili-theme="on"] .rec-footer {
  background: var(--vs-bili-glass-bg) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    var(--vs-bili-shadow) !important;
  border-radius: 12px !important;
  padding: 7px 8px !important;
  margin-bottom: 8px !important;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

html[data-videosider-bili-theme="on"] .video-page-card-small:hover,
html[data-videosider-bili-theme="on"] .video-page-operator-card-small:hover,
html[data-videosider-bili-theme="on"] .video-page-game-card-small:hover {
  border-color: var(--vs-bili-glass-border-strong) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    var(--vs-bili-shadow-hover) !important;
}

/* Bilibili Dynamic Feed (t.bilibili.com) — Fast translucent alpha fill (no backdrop-filter, no layout containment) */
html[data-videosider-bili-theme="on"] .bili-dyn-item,
html[data-videosider-bili-theme="on"] .bili-dyn-publishing,
html[data-videosider-bili-theme="on"] .bili-dyn-up-list,
html[data-videosider-bili-theme="on"] .bili-dyn-my-info,
html[data-videosider-bili-theme="on"] .bili-dyn-live-users {
  background: var(--vs-bili-glass-bg) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    var(--vs-bili-shadow) !important;
  border-radius: 16px !important;
  color: ${t.text1};
}

html[data-videosider-bili-theme="on"] .bili-dyn-card-video,
html[data-videosider-bili-theme="on"] .bili-dyn-card-common,
html[data-videosider-bili-theme="on"] .bili-dyn-card-article,
html[data-videosider-bili-theme="on"] .bili-dyn-card-reserve {
  background: var(--vs-bili-glass-soft) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  border-radius: 12px !important;
}

html[data-videosider-bili-theme="on"] .bili-header__channel .channel-link,
html[data-videosider-bili-theme="on"] .video-tag-container .tag-link,
html[data-videosider-bili-theme="on"] .tag-panel .tag-link {
  background: var(--vs-bili-glass-soft) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  color: ${t.text2} !important;
}

/* Transient Popovers, Search Dropdown & Modals — Crisp Frosted Glass (0 active when idle) */
html[data-videosider-bili-theme="on"] .v-popover-content,
html[data-videosider-bili-theme="on"] .bili-popover,
html[data-videosider-bili-theme="on"] .search-panel,
html[data-videosider-bili-theme="on"] .bili-modal {
  background: var(--vs-bili-glass-popover) !important;
${popoverBlurDecls}
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    0 16px 40px -16px rgba(24, 42, 30, 0.24) !important;
  border-radius: 16px !important;
  color: ${t.text1} !important;
}

/* High-readability typography across Bilibili titles & metadata */
html[data-videosider-bili-theme="on"] .video-info-title,
html[data-videosider-bili-theme="on"] .video-title,
html[data-videosider-bili-theme="on"] .bili-video-card__info--tit,
html[data-videosider-bili-theme="on"] .bili-video-card__info--tit a,
html[data-videosider-bili-theme="on"] .up-info-container .up-name,
html[data-videosider-bili-theme="on"] .video-page-card-small .title {
  color: ${t.text1} !important;
}

html[data-videosider-bili-theme="on"] .video-info-detail,
html[data-videosider-bili-theme="on"] .bili-video-card__info--bottom,
html[data-videosider-bili-theme="on"] .video-page-card-small .stat,
html[data-videosider-bili-theme="on"] .video-page-card-small .upname {
  color: ${t.text2} !important;
}

/* ============================================================================
   CRITICAL VIDEO PLAYER PROTECTION
   Never blur, tint, wash out, or alter opacity on the video player, <video>,
   danmaku overlay, player controls, or fullscreen mode!
   Zero box-shadow repaints around the 60fps video + danmaku canvas.
   ============================================================================ */
html[data-videosider-bili-theme="on"] #bilibili-player:not(:fullscreen):not(:-webkit-full-screen) {
  border-radius: 12px;
  overflow: hidden;
  isolation: isolate;
}

html[data-videosider-bili-theme="on"] #bilibili-player,
html[data-videosider-bili-theme="on"] #playerWrap,
html[data-videosider-bili-theme="on"] .bpx-player-container,
html[data-videosider-bili-theme="on"] .bpx-player-primary-area,
html[data-videosider-bili-theme="on"] .bpx-player-video-area,
html[data-videosider-bili-theme="on"] .bpx-player-video-perch,
html[data-videosider-bili-theme="on"] .bpx-player-video-wrap,
html[data-videosider-bili-theme="on"] .bpx-player-video-wrap video,
html[data-videosider-bili-theme="on"] .bpx-player-dm-wrap,
html[data-videosider-bili-theme="on"] .bpx-player-dm-root,
html[data-videosider-bili-theme="on"] .bpx-player-control-wrap,
html[data-videosider-bili-theme="on"] .bpx-player-sending-area,
html[data-videosider-bili-theme="on"] #bilibili-player video {
  filter: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  opacity: 1 !important;
  mix-blend-mode: normal !important;
}

html[data-videosider-bili-theme="on"] #bilibili-player:fullscreen,
html[data-videosider-bili-theme="on"] #bilibili-player:-webkit-full-screen,
html[data-videosider-bili-theme="on"] .bpx-player-container[data-screen="full"],
html[data-videosider-bili-theme="on"] .bpx-player-container[data-screen="web"] {
  border-radius: 0 !important;
  box-shadow: none !important;
  background: #000 !important;
}
`.trim();
}

export async function loadBilibiliThemeSettings(
  availableWallpapers?: readonly string[]
): Promise<BilibiliThemeSettings> {
  try {
    const raw = await chrome.storage.local.get(BILIBILI_THEME_STORAGE_KEY);
    return normalizeBilibiliThemeSettings(
      raw[BILIBILI_THEME_STORAGE_KEY],
      availableWallpapers
    );
  } catch {
    return getDefaultBilibiliTheme(availableWallpapers);
  }
}

export async function saveBilibiliThemeSettings(
  settings: BilibiliThemeSettings,
  availableWallpapers?: readonly string[]
): Promise<void> {
  const normalized = normalizeBilibiliThemeSettings(settings, availableWallpapers);
  await chrome.storage.local.set({ [BILIBILI_THEME_STORAGE_KEY]: normalized });
}
