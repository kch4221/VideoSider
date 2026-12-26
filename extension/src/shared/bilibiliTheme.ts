export type BilibiliThemePreset =
  | 'green-cartoon'
  | 'cream-cartoon'
  | 'green-solid'
  | 'cream-solid';

export type GlassStrength = 'airy' | 'standard' | 'frosted';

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

export const DEFAULT_BILIBILI_THEME: BilibiliThemeSettings = {
  enabled: true,
  preset: 'green-cartoon',
  glassStrength: 'standard',
};

export const BILIBILI_THEME_PRESETS: BilibiliThemePresetMeta[] = [
  {
    id: 'green-cartoon',
    label: '护眼青绿卡通',
    shortLabel: '青绿卡通',
    description: '柔和水彩青绿护眼插画 + 液态玻璃',
    tone: 'green',
    isCartoon: true,
    wallpaperPath: 'wallpapers/eyecare-green.jpg',
    swatchColors: ['#DCECE0', '#EBF4EC', '#9DC3A8'],
  },
  {
    id: 'cream-cartoon',
    label: '淡暖黄卡通',
    shortLabel: '暖黄卡通',
    description: '低对比暖羊皮纸插画 + 液态玻璃',
    tone: 'cream',
    isCartoon: true,
    wallpaperPath: 'wallpapers/eyecare-cream.jpg',
    swatchColors: ['#F6F0DC', '#EFE6C8', '#D8C99E'],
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
    label: '纯色淡暖黄',
    shortLabel: '纯色淡暖黄',
    description: '极简暖米纸柔光渐变 + 液态玻璃',
    tone: 'cream',
    isCartoon: false,
    wallpaperPath: null,
    swatchColors: ['#F7F1DE', '#EFE6C8', '#FAF5E6'],
  },
];

export const GLASS_STRENGTH_OPTIONS: GlassStrengthMeta[] = [
  {
    id: 'airy',
    label: '清透',
    description: '更通透，壁纸层次更明显',
    blurPx: 18,
    saturatePct: 155,
    cardAlpha: 0.54,
    cardStrongAlpha: 0.72,
    popoverAlpha: 0.88,
    hazeAlpha: 0.24,
  },
  {
    id: 'standard',
    label: '标准',
    description: '通透与阅读清晰度均衡',
    blurPx: 24,
    saturatePct: 170,
    cardAlpha: 0.64,
    cardStrongAlpha: 0.8,
    popoverAlpha: 0.92,
    hazeAlpha: 0.34,
  },
  {
    id: 'frosted',
    label: '柔雾',
    description: '更柔和磨砂，文字对比度最高',
    blurPx: 30,
    saturatePct: 185,
    cardAlpha: 0.75,
    cardStrongAlpha: 0.87,
    popoverAlpha: 0.95,
    hazeAlpha: 0.44,
  },
];

const VALID_PRESETS = new Set<BilibiliThemePreset>(
  BILIBILI_THEME_PRESETS.map((p) => p.id)
);
const VALID_STRENGTHS = new Set<GlassStrength>(
  GLASS_STRENGTH_OPTIONS.map((g) => g.id)
);

export function normalizeBilibiliThemeSettings(raw: unknown): BilibiliThemeSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_BILIBILI_THEME };
  }
  const obj = raw as Partial<BilibiliThemeSettings>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_BILIBILI_THEME.enabled;
  const preset =
    typeof obj.preset === 'string' && VALID_PRESETS.has(obj.preset as BilibiliThemePreset)
      ? (obj.preset as BilibiliThemePreset)
      : DEFAULT_BILIBILI_THEME.preset;
  const glassStrength =
    typeof obj.glassStrength === 'string' &&
    VALID_STRENGTHS.has(obj.glassStrength as GlassStrength)
      ? (obj.glassStrength as GlassStrength)
      : DEFAULT_BILIBILI_THEME.glassStrength;

  return { enabled, preset, glassStrength };
}

export function getBilibiliPresetMeta(preset: BilibiliThemePreset): BilibiliThemePresetMeta {
  return (
    BILIBILI_THEME_PRESETS.find((p) => p.id === preset) ?? BILIBILI_THEME_PRESETS[0]
  );
}

export function getGlassStrengthMeta(strength: GlassStrength): GlassStrengthMeta {
  return (
    GLASS_STRENGTH_OPTIONS.find((g) => g.id === strength) ?? GLASS_STRENGTH_OPTIONS[1]
  );
}

export function getBilibiliThemeTokens(settings: BilibiliThemeSettings): BilibiliThemeTokens {
  const presetMeta = getBilibiliPresetMeta(settings.preset);
  const glassMeta = getGlassStrengthMeta(settings.glassStrength);
  const isCream = presetMeta.tone === 'cream';

  const cardA = glassMeta.cardAlpha;
  const cardTopA = Math.min(0.94, +(cardA + 0.1).toFixed(2));
  const cardBottomA = Math.max(0.42, +(cardA - 0.06).toFixed(2));
  const softA = Math.max(0.42, +(cardA - 0.1).toFixed(2));
  const strongA = glassMeta.cardStrongAlpha;
  const popA = glassMeta.popoverAlpha;
  const hazeTopA = glassMeta.hazeAlpha;
  const hazeMidA = +(glassMeta.hazeAlpha * 0.72).toFixed(2);
  const hazeBottomA = +(glassMeta.hazeAlpha * 0.45).toFixed(2);

  if (isCream) {
    return {
      tone: 'cream',
      baseColor: '#F4EDDA',
      solidGradient:
        'radial-gradient(110% 85% at 15% 10%, #FAF5E7 0%, #F4EDDA 48%, #ECE2C6 100%)',
      hazeGradient: `linear-gradient(180deg, rgba(248, 243, 228, ${hazeTopA}) 0%, rgba(244, 237, 217, ${hazeMidA}) 58%, rgba(239, 230, 204, ${hazeBottomA}) 100%)`,
      glassBg: `linear-gradient(145deg, rgba(255, 253, 246, ${cardTopA}) 0%, rgba(251, 247, 234, ${cardBottomA}) 100%)`,
      glassBgSoft: `rgba(253, 250, 240, ${softA})`,
      glassBgStrong: `linear-gradient(180deg, rgba(255, 253, 246, ${strongA}) 0%, rgba(250, 245, 231, ${Math.max(0.68, +(strongA - 0.06).toFixed(2))}) 100%)`,
      glassPopoverBg: `rgba(254, 251, 242, ${popA})`,
      glassBorder: 'rgba(255, 252, 244, 0.72)',
      glassBorderStrong: 'rgba(220, 208, 178, 0.56)',
      specularTop: 'rgba(255, 255, 255, 0.88)',
      specularBottom: 'rgba(180, 162, 122, 0.22)',
      shadow:
        '0 12px 34px -16px rgba(72, 58, 32, 0.16), 0 2px 8px -2px rgba(72, 58, 32, 0.07)',
      shadowHover:
        '0 16px 40px -16px rgba(72, 58, 32, 0.22), 0 4px 12px -2px rgba(72, 58, 32, 0.10)',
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
    glassBgStrong: `linear-gradient(180deg, rgba(255, 255, 255, ${strongA}) 0%, rgba(240, 249, 243, ${Math.max(0.68, +(strongA - 0.06).toFixed(2))}) 100%)`,
    glassPopoverBg: `rgba(249, 253, 250, ${popA})`,
    glassBorder: 'rgba(255, 255, 255, 0.68)',
    glassBorderStrong: 'rgba(176, 205, 184, 0.54)',
    specularTop: 'rgba(255, 255, 255, 0.88)',
    specularBottom: 'rgba(104, 146, 118, 0.22)',
    shadow:
      '0 12px 34px -16px rgba(26, 54, 38, 0.16), 0 2px 8px -2px rgba(26, 54, 38, 0.07)',
    shadowHover:
      '0 16px 40px -16px rgba(26, 54, 38, 0.22), 0 4px 12px -2px rgba(26, 54, 38, 0.10)',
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
 * Generates the scoped CSS injected onto https://*.bilibili.com/* pages.
 * - Renders fixed eye-care wallpaper/gradient behind all content with zero layout shift
 * - Applies Apple Liquid Glass (translucent frosted glass + specular rim + ambient shadow)
 *   to Bilibili cards, header, UP info, comments, recommendations, feed & search cards
 * - Strictly protects video playback elements (#bilibili-player, .bpx-player-video-wrap,
 *   <video>, danmaku overlay, controls, and fullscreen mode) from any blur, tint, or opacity loss.
 */
export function buildBilibiliThemeCss(
  settings: BilibiliThemeSettings,
  wallpaperUrl?: string | null
): string {
  if (!settings.enabled) {
    return '';
  }

  const presetMeta = getBilibiliPresetMeta(settings.preset);
  const t = getBilibiliThemeTokens(settings);

  const safeWallpaperUrl =
    presetMeta.isCartoon && wallpaperUrl
      ? wallpaperUrl.replace(/["\\()\n\r]/g, '')
      : null;

  const wallpaperBgImage = safeWallpaperUrl
    ? `${t.hazeGradient}, url("${safeWallpaperUrl}")`
    : t.solidGradient;

  const glassBlur = `blur(${t.blurPx}px) saturate(${t.saturatePct}%)`;
  const popoverBlur = `blur(${Math.min(34, t.blurPx + 4)}px) saturate(${Math.min(200, t.saturatePct + 12)}%)`;

  return `
/* VideoSider Bilibili Eye-Care + Apple Liquid Glass Theme (${settings.preset} / ${settings.glassStrength}) */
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

  background-color: ${t.baseColor} !important;
  min-height: 100%;
}

/* Fixed Eye-Care Cartoon Wallpaper / Soft Gradient Layer (sits behind body, never blocks pointer events) */
html[data-videosider-bili-theme="on"]::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-color: ${t.baseColor};
  background-image: ${wallpaperBgImage};
  background-size: cover;
  background-position: center bottom;
  background-repeat: no-repeat;
  transform: translateZ(0);
  will-change: transform;
}

/* Hide wallpaper backdrop in fullscreen mode so native video fullscreen stays 100% black & clean */
html[data-videosider-bili-theme="on"]:fullscreen::before,
html[data-videosider-bili-theme="on"]:-webkit-full-screen::before,
html[data-videosider-bili-theme="on"]:has(:fullscreen)::before {
  display: none !important;
}

/* Clear opaque Bilibili page roots so the wallpaper breathes cleanly behind Liquid Glass cards */
html[data-videosider-bili-theme="on"] body,
html[data-videosider-bili-theme="on"] #app,
html[data-videosider-bili-theme="on"] #i_cecream,
html[data-videosider-bili-theme="on"] #mirror-vdcon,
html[data-videosider-bili-theme="on"] .video-container-v1,
html[data-videosider-bili-theme="on"] .left-container,
html[data-videosider-bili-theme="on"] .right-container,
html[data-videosider-bili-theme="on"] .right-container-inner,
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
html[data-videosider-bili-theme="on"] .bili-header {
  background-color: transparent !important;
  background-image: none !important;
}

/* Top Navigation Header & Channel Bar — Apple Liquid Glass */
html[data-videosider-bili-theme="on"] .bili-header .bili-header__bar.slide-down,
html[data-videosider-bili-theme="on"] .bili-header .bili-header__bar.fixed-header,
html[data-videosider-bili-theme="on"] .bili-header .mini-header,
html[data-videosider-bili-theme="on"] #biliMainHeader .bili-header__bar,
html[data-videosider-bili-theme="on"] .bili-header .bili-header__channel,
html[data-videosider-bili-theme="on"] .header-channel-fixed,
html[data-videosider-bili-theme="on"] .search-header {
  background: var(--vs-bili-glass-strong) !important;
  backdrop-filter: ${glassBlur} !important;
  -webkit-backdrop-filter: ${glassBlur} !important;
  border-bottom: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    0 8px 24px -14px rgba(24, 42, 30, 0.16) !important;
}

/* Video Page Info, Toolbar, Description, Tags, UP Card, Danmaku Box, Multi-P & Recommendations — Apple Liquid Glass */
html[data-videosider-bili-theme="on"] #viewbox_report,
html[data-videosider-bili-theme="on"] .video-info-container,
html[data-videosider-bili-theme="on"] .video-toolbar-container,
html[data-videosider-bili-theme="on"] .video-desc-container,
html[data-videosider-bili-theme="on"] .video-tag-container,
html[data-videosider-bili-theme="on"] .up-panel-container,
html[data-videosider-bili-theme="on"] .up-info-container,
html[data-videosider-bili-theme="on"] .members-info-container,
html[data-videosider-bili-theme="on"] .danmaku-box,
html[data-videosider-bili-theme="on"] .bui-collapse,
html[data-videosider-bili-theme="on"] .multi-page-v1,
html[data-videosider-bili-theme="on"] .video-pod,
html[data-videosider-bili-theme="on"] .base-video-sections-v1,
html[data-videosider-bili-theme="on"] .video-sections-v1,
html[data-videosider-bili-theme="on"] .recommend-list-v1,
html[data-videosider-bili-theme="on"] .rec-list,
html[data-videosider-bili-theme="on"] .next-play,
html[data-videosider-bili-theme="on"] #comment,
html[data-videosider-bili-theme="on"] #commentapp,
html[data-videosider-bili-theme="on"] .comment-container,
html[data-videosider-bili-theme="on"] .bili-comment-container,
html[data-videosider-bili-theme="on"] .reply-box,
html[data-videosider-bili-theme="on"] .search-conditions,
html[data-videosider-bili-theme="on"] .search-input-wrap,
html[data-videosider-bili-theme="on"] .nav-search-content {
  background: var(--vs-bili-glass-bg) !important;
  backdrop-filter: ${glassBlur} !important;
  -webkit-backdrop-filter: ${glassBlur} !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    var(--vs-bili-shadow) !important;
  border-radius: 18px !important;
  color: ${t.text1};
}

html[data-videosider-bili-theme="on"] #viewbox_report,
html[data-videosider-bili-theme="on"] .video-info-container,
html[data-videosider-bili-theme="on"] .video-toolbar-container,
html[data-videosider-bili-theme="on"] .video-desc-container,
html[data-videosider-bili-theme="on"] .video-tag-container,
html[data-videosider-bili-theme="on"] .up-panel-container,
html[data-videosider-bili-theme="on"] .danmaku-box,
html[data-videosider-bili-theme="on"] .multi-page-v1,
html[data-videosider-bili-theme="on"] .video-pod,
html[data-videosider-bili-theme="on"] .recommend-list-v1,
html[data-videosider-bili-theme="on"] #commentapp {
  padding: 14px 16px !important;
  margin-bottom: 14px !important;
}

/* Homepage Feed & Search Video Cards — Apple Liquid Glass */
html[data-videosider-bili-theme="on"] .bili-video-card__wrap,
html[data-videosider-bili-theme="on"] .bili-live-card__wrap,
html[data-videosider-bili-theme="on"] .feed-card .bili-video-card,
html[data-videosider-bili-theme="on"] .video-list-item .bili-video-card {
  background: var(--vs-bili-glass-bg) !important;
  backdrop-filter: ${glassBlur} !important;
  -webkit-backdrop-filter: ${glassBlur} !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    inset 0 -1px 0 var(--vs-bili-specular-bottom),
    var(--vs-bili-shadow) !important;
  border-radius: 16px !important;
  overflow: hidden;
  transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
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

html[data-videosider-bili-theme="on"] .video-page-card-small {
  border-radius: 12px !important;
  padding: 6px !important;
  transition: background-color 0.18s ease;
}

html[data-videosider-bili-theme="on"] .video-page-card-small:hover {
  background: var(--vs-bili-glass-soft) !important;
}

/* Inner comment / nested card wrappers stay clean so glass doesn't double-muddy */
html[data-videosider-bili-theme="on"] #commentapp .comment-container,
html[data-videosider-bili-theme="on"] #commentapp .bili-comment-container,
html[data-videosider-bili-theme="on"] .bili-video-card .bili-video-card__wrap {
  box-shadow: none !important;
}

html[data-videosider-bili-theme="on"] .bili-header__channel .channel-link,
html[data-videosider-bili-theme="on"] .video-tag-container .tag-link,
html[data-videosider-bili-theme="on"] .tag-panel .tag-link {
  background: var(--vs-bili-glass-soft) !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  color: ${t.text2} !important;
}

/* Popovers, Dropdown Menus, Search Suggestions & Login Modals — Higher-Opacity Crisp Glass */
html[data-videosider-bili-theme="on"] .v-popover-content,
html[data-videosider-bili-theme="on"] .bili-popover,
html[data-videosider-bili-theme="on"] .van-popover,
html[data-videosider-bili-theme="on"] .search-panel,
html[data-videosider-bili-theme="on"] .bili-header .search-panel,
html[data-videosider-bili-theme="on"] .bili-mini-login,
html[data-videosider-bili-theme="on"] .bili-modal,
html[data-videosider-bili-theme="on"] .header-entry-mini-popover,
html[data-videosider-bili-theme="on"] .nav-search-form.is-focus {
  background: var(--vs-bili-glass-popover) !important;
  backdrop-filter: ${popoverBlur} !important;
  -webkit-backdrop-filter: ${popoverBlur} !important;
  border: 1px solid var(--vs-bili-glass-border) !important;
  box-shadow:
    inset 0 1px 0 var(--vs-bili-specular-top),
    0 20px 48px -18px rgba(24, 42, 30, 0.28) !important;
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
   ============================================================================ */
html[data-videosider-bili-theme="on"] #bilibili-player:not(:fullscreen):not(:-webkit-full-screen) {
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 18px 44px -18px rgba(20, 36, 26, 0.28);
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

export async function loadBilibiliThemeSettings(): Promise<BilibiliThemeSettings> {
  try {
    const raw = await chrome.storage.local.get(BILIBILI_THEME_STORAGE_KEY);
    return normalizeBilibiliThemeSettings(raw[BILIBILI_THEME_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_BILIBILI_THEME };
  }
}

export async function saveBilibiliThemeSettings(
  settings: BilibiliThemeSettings
): Promise<void> {
  const normalized = normalizeBilibiliThemeSettings(settings);
  await chrome.storage.local.set({ [BILIBILI_THEME_STORAGE_KEY]: normalized });
}
