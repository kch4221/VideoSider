import { describe, expect, it } from 'vitest';
import {
  BILIBILI_THEME_PRESETS,
  buildBilibiliThemeCss,
  DEFAULT_BILIBILI_THEME,
  getBilibiliPresetMeta,
  getBilibiliThemeTokens,
  GLASS_STRENGTH_OPTIONS,
  normalizeBilibiliThemeSettings,
} from '../bilibiliTheme';

describe('Bilibili Eye-Care & Apple Liquid Glass Theme Settings', () => {
  it('defaults to enabled green-cartoon preset with standard glass strength', () => {
    expect(DEFAULT_BILIBILI_THEME).toEqual({
      enabled: true,
      preset: 'green-cartoon',
      glassStrength: 'standard',
    });
    expect(normalizeBilibiliThemeSettings(undefined)).toEqual(DEFAULT_BILIBILI_THEME);
    expect(normalizeBilibiliThemeSettings(null)).toEqual(DEFAULT_BILIBILI_THEME);
  });

  it('normalizes partial or invalid stored values safely', () => {
    expect(
      normalizeBilibiliThemeSettings({
        enabled: false,
        preset: 'cream-cartoon',
        glassStrength: 'frosted',
      })
    ).toEqual({
      enabled: false,
      preset: 'cream-cartoon',
      glassStrength: 'frosted',
    });

    expect(
      normalizeBilibiliThemeSettings({
        enabled: 'yes',
        preset: 'nonexistent-preset',
        glassStrength: 'ultra-mega',
      })
    ).toEqual(DEFAULT_BILIBILI_THEME);
  });

  it('defines all 4 eye-care presets with valid cartoon wallpaper paths', () => {
    expect(BILIBILI_THEME_PRESETS.map((p) => p.id)).toEqual([
      'green-cartoon',
      'cream-cartoon',
      'green-solid',
      'cream-solid',
    ]);

    expect(getBilibiliPresetMeta('green-cartoon').wallpaperPath).toBe(
      'wallpapers/eyecare-green.jpg'
    );
    expect(getBilibiliPresetMeta('cream-cartoon').wallpaperPath).toBe(
      'wallpapers/eyecare-cream.jpg'
    );
    expect(getBilibiliPresetMeta('green-solid').wallpaperPath).toBeNull();
    expect(getBilibiliPresetMeta('cream-solid').wallpaperPath).toBeNull();
  });

  it('scales blur and glass card opacity monotonically across airy -> standard -> frosted', () => {
    const [airy, standard, frosted] = GLASS_STRENGTH_OPTIONS;
    expect(airy.blurPx).toBeLessThan(standard.blurPx);
    expect(standard.blurPx).toBeLessThan(frosted.blurPx);
    expect(airy.cardAlpha).toBeLessThan(standard.cardAlpha);
    expect(standard.cardAlpha).toBeLessThan(frosted.cardAlpha);
  });

  it('generates distinct green vs cream eye-care tokens with crisp dark readable ink', () => {
    const green = getBilibiliThemeTokens({
      enabled: true,
      preset: 'green-cartoon',
      glassStrength: 'standard',
    });
    const cream = getBilibiliThemeTokens({
      enabled: true,
      preset: 'cream-cartoon',
      glassStrength: 'standard',
    });

    expect(green.tone).toBe('green');
    expect(cream.tone).toBe('cream');
    expect(green.baseColor).not.toBe(cream.baseColor);
    expect(green.text1).toBe('#1E2A22');
    expect(cream.text1).toBe('#2A261E');
  });
});

describe('Bilibili Theme CSS Generation & Video Player Protection Invariants', () => {
  it('returns empty CSS when theme is disabled', () => {
    const css = buildBilibiliThemeCss(
      { enabled: false, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );
    expect(css).toBe('');
  });

  it('embeds wallpaper URL with eye-care haze for cartoon presets and uses pure gradient for solid presets', () => {
    const cartoonCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc123/wallpapers/eyecare-green.jpg'
    );
    expect(cartoonCss).toContain('url("chrome-extension://abc123/wallpapers/eyecare-green.jpg")');
    expect(cartoonCss).toContain('backdrop-filter: blur(24px) saturate(170%) !important;');
    expect(cartoonCss).toContain('inset 0 1px 0 var(--vs-bili-specular-top)');

    const solidCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-solid', glassStrength: 'frosted' },
      'chrome-extension://abc123/wallpapers/eyecare-cream.jpg'
    );
    expect(solidCss).not.toContain('url(');
    expect(solidCss).toContain('radial-gradient(');
    expect(solidCss).toContain('blur(30px) saturate(185%)');
  });

  it('sanitizes wallpaper URLs against CSS breakout characters', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://id/wallpapers/eyecare-green.jpg");body{display:none}'
    );
    expect(css).not.toContain('");body{display:none}');
  });

  it('strictly protects Bilibili video player, <video>, danmaku overlay, controls, and fullscreen mode', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );

    // Every critical video playback selector must be explicitly shielded
    const protectedSelectors = [
      '#bilibili-player',
      '.bpx-player-container',
      '.bpx-player-video-wrap',
      '.bpx-player-video-wrap video',
      '.bpx-player-dm-wrap',
      '.bpx-player-control-wrap',
      '#bilibili-player video',
      '#bilibili-player:fullscreen',
      '#bilibili-player:-webkit-full-screen',
    ];
    for (const selector of protectedSelectors) {
      expect(css).toContain(selector);
    }

    // Shield block guarantees zero blur, zero filter, full opacity on playback elements
    const shieldStart = css.indexOf('CRITICAL VIDEO PLAYER PROTECTION');
    expect(shieldStart).toBeGreaterThan(-1);
    const shieldSection = css.slice(shieldStart);
    expect(shieldSection).toContain('filter: none !important;');
    expect(shieldSection).toContain('backdrop-filter: none !important;');
    expect(shieldSection).toContain('-webkit-backdrop-filter: none !important;');
    expect(shieldSection).toContain('opacity: 1 !important;');

    // Fullscreen hides fixed wallpaper pseudo-element
    expect(css).toContain(':fullscreen::before');
    expect(css).toContain('display: none !important;');
  });
});
