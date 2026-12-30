import { describe, expect, it, vi } from 'vitest';
import {
  buildWallpaperDefines,
  resolveBundledWallpapers,
} from '../../../scripts/wallpaperResolver.mjs';
import {
  BILIBILI_THEME_PRESETS,
  buildBilibiliThemeCss,
  CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR,
  CREAM_CARTOON_OVERRIDE_TOP_SKY_COLOR,
  CREAM_CARTOON_TOP_SKY_COLOR,
  DEFAULT_BILIBILI_THEME,
  getAvailableThemePresets,
  getBilibiliPresetMeta,
  getBilibiliThemeTokens,
  getBundledAvailableWallpapers,
  getCartoonTopSkyBackdrop,
  getDefaultBilibiliTheme,
  getDefaultBilibiliThemePreset,
  GLASS_STRENGTH_OPTIONS,
  GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR,
  GREEN_CARTOON_OVERRIDE_TOP_SKY_COLOR,
  GREEN_CARTOON_TOP_SKY_COLOR,
  isWallpaperPresetAvailable,
  normalizeBilibiliThemeSettings,
  resolveEffectiveThemePreset,
  resolveWallpaperUrlForPreset,
} from '../bilibiliTheme';

const ALL_WALLPAPERS = ['green-cartoon', 'cream-cartoon'] as const;

/**
 * Extracts every CSS rule block that contains a positive `backdrop-filter: blur(...)`
 * declaration (ignoring `backdrop-filter: none` video-protection rules).
 */
function extractBlurredRuleBlocks(css: string): Array<{ selectors: string[]; body: string }> {
  const blocks: Array<{ selectors: string[]; body: string }> = [];
  const ruleRegex = /([^{}]+)\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRegex.exec(css)) !== null) {
    const rawSelector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const body = match[2];
    if (/backdrop-filter\s*:\s*blur\(/i.test(body)) {
      const selectors = rawSelector
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      blocks.push({ selectors, body });
    }
  }
  return blocks;
}

describe('Bilibili Eye-Care & Apple Liquid Glass Theme Settings', () => {
  it('defaults to enabled green-cartoon when all wallpapers exist and matches bundled default otherwise', () => {
    expect(getDefaultBilibiliTheme(ALL_WALLPAPERS)).toEqual({
      enabled: true,
      preset: 'green-cartoon',
      glassStrength: 'standard',
    });
    expect(DEFAULT_BILIBILI_THEME).toEqual(
      getDefaultBilibiliTheme(getBundledAvailableWallpapers())
    );
    expect(normalizeBilibiliThemeSettings(undefined, ALL_WALLPAPERS)).toEqual(
      getDefaultBilibiliTheme(ALL_WALLPAPERS)
    );
    expect(normalizeBilibiliThemeSettings(null, ALL_WALLPAPERS)).toEqual(
      getDefaultBilibiliTheme(ALL_WALLPAPERS)
    );
  });

  it('normalizes partial or invalid stored values safely including fast zero-blur mode', () => {
    expect(
      normalizeBilibiliThemeSettings(
        {
          enabled: false,
          preset: 'cream-cartoon',
          glassStrength: 'frosted',
        },
        ALL_WALLPAPERS
      )
    ).toEqual({
      enabled: false,
      preset: 'cream-cartoon',
      glassStrength: 'frosted',
    });

    expect(
      normalizeBilibiliThemeSettings(
        {
          enabled: true,
          preset: 'green-cartoon',
          glassStrength: 'fast',
        },
        ALL_WALLPAPERS
      )
    ).toEqual({
      enabled: true,
      preset: 'green-cartoon',
      glassStrength: 'fast',
    });

    expect(
      normalizeBilibiliThemeSettings(
        {
          enabled: 'yes',
          preset: 'nonexistent-preset',
          glassStrength: 'ultra-mega',
        },
        ALL_WALLPAPERS
      )
    ).toEqual(getDefaultBilibiliTheme(ALL_WALLPAPERS));
  });

  it('defines all 4 eye-care presets with valid cartoon wallpaper paths', () => {
    expect(BILIBILI_THEME_PRESETS.map((p) => p.id)).toEqual([
      'green-cartoon',
      'cream-cartoon',
      'green-solid',
      'cream-solid',
    ]);

    expect(getBilibiliPresetMeta('green-cartoon').label).toBe('护眼绿 · 卡通插画');
    expect(getBilibiliPresetMeta('cream-cartoon').label).toBe('护眼浅黄 · 卡通插画');
    expect(getBilibiliPresetMeta('green-solid').label).toBe('纯色护眼绿');
    expect(getBilibiliPresetMeta('cream-solid').label).toBe('纯色护眼浅黄');
    expect(getBilibiliPresetMeta('green-cartoon').wallpaperPath).toBe(
      'wallpapers/eyecare-green.jpg'
    );
    expect(getBilibiliPresetMeta('cream-cartoon').wallpaperPath).toBe(
      'wallpapers/eyecare-cream.jpg'
    );
    expect(getBilibiliPresetMeta('green-solid').wallpaperPath).toBeNull();
    expect(getBilibiliPresetMeta('cream-solid').wallpaperPath).toBeNull();
  });

  it('scales blur cleanly across fast (0px) -> airy (8px) -> standard (10px) -> frosted (14px)', () => {
    const [fast, airy, standard, frosted] = GLASS_STRENGTH_OPTIONS;
    expect(fast.id).toBe('fast');
    expect(fast.blurPx).toBe(0);
    expect(airy.blurPx).toBeGreaterThan(0);
    expect(airy.blurPx).toBeLessThan(standard.blurPx);
    expect(standard.blurPx).toBeLessThan(frosted.blurPx);
    // Performance cap: blur radius never exceeds 14px
    expect(frosted.blurPx).toBeLessThanOrEqual(14);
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

describe('Bilibili Theme CSS Performance & Video Player Protection Invariants', () => {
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
      'chrome-extension://abc123/wallpapers/eyecare-green.jpg',
      ALL_WALLPAPERS
    );
    expect(cartoonCss).toContain('url("chrome-extension://abc123/wallpapers/eyecare-green.jpg")');
    expect(cartoonCss).toContain('backdrop-filter: blur(10px) saturate(135%) !important;');
    expect(cartoonCss).toContain('inset 0 1px 0 var(--vs-bili-specular-top)');

    const solidCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-solid', glassStrength: 'frosted' },
      'chrome-extension://abc123/wallpapers/eyecare-cream.jpg',
      ALL_WALLPAPERS
    );
    expect(solidCss).not.toContain('url(');
    expect(solidCss).toContain('radial-gradient(');
    expect(solidCss).toContain('blur(14px) saturate(145%)');
  });

  it('strictly bounds backdrop-filter to top-level chrome/popovers and NEVER blurs repeating feed/comment cards', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );

    const blurredBlocks = extractBlurredRuleBlocks(css);
    // At most 2 rule blocks (sticky top nav bar + transient popovers/modals)
    expect(blurredBlocks.length).toBeLessThanOrEqual(2);

    const blurredSelectors = blurredBlocks.flatMap((b) => b.selectors);
    expect(blurredSelectors.length).toBeLessThanOrEqual(8);

    // Repeating cards, comments, recommendations, and panels near the video player MUST NOT use backdrop-filter
    const forbiddenBlurTargets = [
      '.bili-video-card__wrap',
      '.bili-live-card__wrap',
      '.bili-video-card',
      '.recommend-list-v1',
      '.rec-list',
      '.video-page-card-small',
      '.bili-dyn-item',
      '.bili-dyn-list__item',
      '.bili-dyn-card-video',
      '#comment',
      '#commentapp',
      '.comment-container',
      '.reply-box',
      '#danmukuBox',
      '.danmaku-box',
      '.video-info-container',
      '#viewbox_report',
    ];
    for (const forbidden of forbiddenBlurTargets) {
      const hasBlur = blurredSelectors.some((sel) => sel.includes(forbidden));
      expect(hasBlur, `Expected ${forbidden} NOT to have backdrop-filter`).toBe(false);
    }

    // Repeating homepage feed cards use style containment only (never layout containment)
    expect(css).toContain('contain: style;');
    expect(css).not.toContain('contain: layout');
  });

  it('emits ZERO backdrop-filter blur rules in fast (极速无模糊) mode', () => {
    const fastCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'fast' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg',
      ALL_WALLPAPERS
    );

    const blurredBlocks = extractBlurredRuleBlocks(fastCss);
    expect(blurredBlocks).toHaveLength(0);
    // Still renders the eye-care wallpaper and milky glass surfaces
    expect(fastCss).toContain('url("chrome-extension://abc/wallpapers/eyecare-green.jpg")');
    expect(fastCss).toContain('var(--vs-bili-glass-bg)');
  });

  it('uses GPU-promoted fixed wallpaper with contain:strict, zero full-viewport CSS filter, and no root :has()', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg'
    );

    const wallpaperBlockMatch = css.match(
      /html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}/
    );
    expect(wallpaperBlockMatch).not.toBeNull();
    const wallpaperBody = wallpaperBlockMatch![1];
    expect(wallpaperBody).toContain('position: fixed;');
    expect(wallpaperBody).toContain('transform: translateZ(0);');
    expect(wallpaperBody).toContain('contain: strict;');
    expect(wallpaperBody).not.toMatch(/\bfilter\s*:/);

    // Avoid root :has(:fullscreen) selector invalidation overhead on high-churn DOM
    expect(css).not.toContain(':has(:fullscreen)');
  });

  it('prevents horizontal edge cropping on <= 16:9 viewports (e.g. 16:10 MacBooks) for both default and override sky backdrops', () => {
    const defaultSources = {
      'green-cartoon': 'default' as const,
      'cream-cartoon': 'default' as const,
    };
    const overrideSources = {
      'green-cartoon': 'override' as const,
      'cream-cartoon': 'override' as const,
    };

    // Default original cartoon-animal wallpapers use #E2F0E1 / #F8F2DC top-sky vertical blend
    expect(GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR).toBe('#E2F0E1');
    expect(CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR).toBe('#F8F2DC');
    expect(GREEN_CARTOON_TOP_SKY_COLOR).toBe('#E2F0E1');
    expect(CREAM_CARTOON_TOP_SKY_COLOR).toBe('#F8F2DC');

    const greenDefaultCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg',
      ALL_WALLPAPERS,
      defaultSources
    );
    const greenDefaultWallpaperMatch = greenDefaultCss.match(
      /html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}/
    );
    expect(greenDefaultWallpaperMatch).not.toBeNull();
    expect(greenDefaultWallpaperMatch![1]).toContain(
      `background-color: ${GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR};`
    );
    expect(greenDefaultWallpaperMatch![1]).toContain(
      'linear-gradient(180deg, #E2F0E1 0%, #D9EBD7 12%, #D8EBD7 100%)'
    );
    expect(greenDefaultWallpaperMatch![1]).toContain('background-size: cover;');
    expect(greenDefaultWallpaperMatch![1]).toContain('background-position: center bottom;');

    // <= 16:9 rule switches to 100% auto anchored at center bottom so far-left/right side-margin illustration never clips
    const greenDefaultMediaRule = greenDefaultCss.match(
      /@media\s*\(max-aspect-ratio:\s*16\/9\)\s*\{\s*html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}\s*\}/
    );
    expect(greenDefaultMediaRule).not.toBeNull();
    expect(greenDefaultMediaRule![1]).toContain('background-size: 100% auto;');
    expect(greenDefaultMediaRule![1]).toContain('background-position: center bottom;');
    expect(greenDefaultMediaRule![1]).toContain('background-repeat: no-repeat;');

    const creamDefaultCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg',
      ALL_WALLPAPERS,
      defaultSources
    );
    const creamDefaultWallpaperMatch = creamDefaultCss.match(
      /html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}/
    );
    expect(creamDefaultWallpaperMatch).not.toBeNull();
    expect(creamDefaultWallpaperMatch![1]).toContain(
      `background-color: ${CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR};`
    );
    expect(creamDefaultWallpaperMatch![1]).toContain(
      'linear-gradient(180deg, #F8F2DC 0%, #F4EED1 12%, #F4EED0 100%)'
    );
    const creamDefaultMediaRule = creamDefaultCss.match(
      /@media\s*\(max-aspect-ratio:\s*16\/9\)\s*\{\s*html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}\s*\}/
    );
    expect(creamDefaultMediaRule).not.toBeNull();
    expect(creamDefaultMediaRule![1]).toContain('background-size: 100% auto;');
    expect(creamDefaultMediaRule![1]).toContain('background-position: center bottom;');
    expect(creamDefaultMediaRule![1]).toContain('background-repeat: no-repeat;');

    // Local override wallpapers preserve #E0EEDC / #F4EFD2 top-sky horizontal blend + 16:10 non-cropping CSS
    expect(GREEN_CARTOON_OVERRIDE_TOP_SKY_COLOR).toBe('#E0EEDC');
    expect(CREAM_CARTOON_OVERRIDE_TOP_SKY_COLOR).toBe('#F4EFD2');

    const greenOverrideCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg',
      ALL_WALLPAPERS,
      overrideSources
    );
    const greenOverrideMatch = greenOverrideCss.match(
      /html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}/
    );
    expect(greenOverrideMatch).not.toBeNull();
    expect(greenOverrideMatch![1]).toContain(
      `background-color: ${GREEN_CARTOON_OVERRIDE_TOP_SKY_COLOR};`
    );
    expect(greenOverrideMatch![1]).toContain('linear-gradient(90deg, #DBE9D6');
    expect(greenOverrideCss).toContain('@media (max-aspect-ratio: 16/9)');

    const creamOverrideCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg',
      ALL_WALLPAPERS,
      overrideSources
    );
    const creamOverrideMatch = creamOverrideCss.match(
      /html\[data-videosider-bili-theme="on"\]::before\s*\{([^}]+)\}/
    );
    expect(creamOverrideMatch).not.toBeNull();
    expect(creamOverrideMatch![1]).toContain(
      `background-color: ${CREAM_CARTOON_OVERRIDE_TOP_SKY_COLOR};`
    );
    expect(creamOverrideMatch![1]).toContain('linear-gradient(90deg, #F8F3DB');
    expect(creamOverrideCss).toContain('@media (max-aspect-ratio: 16/9)');

    // Helper returns default backdrop when source kind is omitted or 'default'
    expect(getCartoonTopSkyBackdrop('green-cartoon').color).toBe('#E2F0E1');
    expect(getCartoonTopSkyBackdrop('cream-cartoon').color).toBe('#F8F2DC');
    expect(getCartoonTopSkyBackdrop('green-cartoon', 'override').color).toBe('#E0EEDC');
    expect(getCartoonTopSkyBackdrop('cream-cartoon', 'override').color).toBe('#F4EFD2');

    // Solid presets do not emit the side-margin aspect-ratio override
    const greenSolidCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-solid', glassStrength: 'standard' },
      null,
      ALL_WALLPAPERS
    );
    expect(greenSolidCss).not.toContain('@media (max-aspect-ratio: 16/9)');

    const creamSolidCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-solid', glassStrength: 'standard' },
      null,
      ALL_WALLPAPERS
    );
    expect(creamSolidCss).not.toContain('@media (max-aspect-ratio: 16/9)');
  });

  it('styles Bilibili Dynamic feed cards with fast translucent alpha fills and zero backdrop-filter or contain: layout', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg'
    );
    expect(css).toContain('.bili-dyn-list__item');
    expect(css).toContain('.bili-dyn-item');
    expect(css).toContain('.bili-dyn-card-video');
    expect(css).not.toContain('contain: layout');
    const blurredSelectors = extractBlurredRuleBlocks(css).flatMap((b) => b.selectors);
    expect(blurredSelectors.some((s) => s.includes('bili-dyn'))).toBe(false);
  });

  it('sanitizes wallpaper URLs against CSS breakout characters', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://id/wallpapers/eyecare-green.jpg");body{display:none}',
      ALL_WALLPAPERS
    );
    expect(css).not.toContain('");body{display:none}');
  });

  it('strictly protects Bilibili video player, <video>, danmaku overlay, controls, and fullscreen mode', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );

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

    const shieldStart = css.indexOf('CRITICAL VIDEO PLAYER PROTECTION');
    expect(shieldStart).toBeGreaterThan(-1);
    const shieldSection = css.slice(shieldStart);
    expect(shieldSection).toContain('filter: none !important;');
    expect(shieldSection).toContain('backdrop-filter: none !important;');
    expect(shieldSection).toContain('-webkit-backdrop-filter: none !important;');
    expect(shieldSection).toContain('opacity: 1 !important;');
    expect(shieldSection).toContain('isolation: isolate;');
    // No heavy box-shadow repaint around the 60fps video player
    expect(shieldSection).not.toContain('0 18px 44px');

    // Fullscreen hides fixed wallpaper pseudo-element
    expect(css).toContain(':fullscreen::before');
    expect(css).toContain('display: none !important;');
  });

  it('keeps right sidebar wrappers transparent, preserves IntersectionObserver on html/body, and never collapses #commentapp / bili-comments', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );

    // 1. html root block must NEVER set overflow, fixed height: 100%, or contain: strict
    //    (which break Bilibili IntersectionObserver lazy-loading for recommendations & comments!)
    const htmlRootMatch = css.match(/html\[data-videosider-bili-theme="on"\]\s*\{([^}]+)\}/);
    expect(htmlRootMatch).not.toBeNull();
    const htmlRootBody = htmlRootMatch![1];
    expect(htmlRootBody).not.toMatch(/\boverflow\b/);
    expect(htmlRootBody).not.toMatch(/(?<!min-)height\s*:\s*100%/);
    expect(htmlRootBody).not.toMatch(/\bcontain\s*:/);

    // 2. Right sidebar & recommendation list wrappers MUST be transparent (no opaque white strip)
    const transparentBlockMatch = css.match(
      /html\[data-videosider-bili-theme="on"\] body,[\s\S]*?\{([^}]+)\}/
    );
    expect(transparentBlockMatch).not.toBeNull();
    const transparentRule = transparentBlockMatch![0];
    expect(transparentRule).toContain('.right-container');
    expect(transparentRule).toContain('.right-container-inner');
    expect(transparentRule).toContain('#reco_list');
    expect(transparentRule).toContain('.recommend-list-v1');
    expect(transparentRule).toContain('.rec-list');
    expect(transparentRule).toContain('.next-play');
    expect(transparentRule).toContain('bili-comments');
    expect(transparentBlockMatch![1]).toContain('background-color: transparent !important;');
    expect(transparentBlockMatch![1]).not.toMatch(/\boverflow\b/);
    expect(transparentBlockMatch![1]).not.toMatch(/\bheight\b/);

    // 3. Comment container & <bili-comments> stay expandable and visible to IntersectionObserver
    const commentBlockMatch = css.match(
      /html\[data-videosider-bili-theme="on"\] #commentapp,\s*html\[data-videosider-bili-theme="on"\] #comment,\s*html\[data-videosider-bili-theme="on"\] bili-comments\s*\{([^}]+)\}/
    );
    expect(commentBlockMatch).not.toBeNull();
    expect(commentBlockMatch![1]).toContain('height: auto !important;');
    expect(commentBlockMatch![1]).toContain('overflow: visible !important;');
    expect(commentBlockMatch![1]).toContain('contain: none !important;');

    // Empty #commentapp must NOT paint a thin white pill, must NOT set display: none,
    // and keeps min-height: 1px so IntersectionObserver thresholds still trigger cleanly!
    const emptyCommentMatch = css.match(
      /html\[data-videosider-bili-theme="on"\] #commentapp:empty\s*\{([^}]+)\}/
    );
    expect(emptyCommentMatch).not.toBeNull();
    expect(emptyCommentMatch![1]).toContain('background: transparent !important;');
    expect(emptyCommentMatch![1]).toContain('padding: 0 !important;');
    expect(emptyCommentMatch![1]).toContain('min-height: 1px;');
    expect(emptyCommentMatch![1]).not.toContain('display: none');
  });

  it('never applies IntersectionObserver-breaking overflow/contain/height rules or image-hiding rules to recommendation cards & thumbnails', () => {
    const css = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );

    // Recommendation card rule must NOT set contain: layout / paint / strict or overflow: hidden
    const recCardMatch = css.match(
      /html\[data-videosider-bili-theme="on"\] \.video-page-card-small,\s*[\s\S]*?\{([^}]+)\}/
    );
    expect(recCardMatch).not.toBeNull();
    const recCardBody = recCardMatch![1];
    expect(recCardBody).not.toMatch(/\bcontain\s*:/);
    expect(recCardBody).not.toMatch(/\boverflow\s*:/);
    expect(recCardBody).not.toMatch(/\bheight\s*:/);

    // Zero rules across the entire stylesheet may hide or paint over lazy recommendation thumbnails
    const thumbnailSelectors = ['.pic-box', '.b-img', '.b-img__inner', 'picture'];
    for (const sel of thumbnailSelectors) {
      expect(css, `Expected theme CSS not to override ${sel}`).not.toContain(sel);
    }

    // Parse every rule block and verify key watch-page layout ancestors never get overflow:hidden,
    // height:100%, or contain:layout/paint/strict (which break IntersectionObserver lazy-loading)
    const ruleRegex = /([^{}]+)\{([^{}]+)\}/g;
    const lazyAncestors = [
      'html[data-videosider-bili-theme="on"]',
      'body',
      '#app',
      '#mirror-vdcon',
      '.video-container-v1',
      '.right-container',
      '.right-container-inner',
      '#reco_list',
      '.recommend-list-v1',
      '.rec-list',
      '.video-page-card-small',
      '#commentapp',
      'bili-comments',
    ];
    let match: RegExpExecArray | null;
    while ((match = ruleRegex.exec(css)) !== null) {
      const selectorText = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
      const body = match[2];
      // Skip ::before pseudo-element fixed wallpaper layer
      if (selectorText.includes('::before')) continue;

      const targetsLazyAncestor = lazyAncestors.some((anc) =>
        selectorText
          .split(',')
          .some((s) => {
            const trimmed = s.trim();
            return trimmed === anc || trimmed.endsWith(` ${anc}`);
          })
      );
      if (!targetsLazyAncestor) continue;

      expect(body, `Rule "${selectorText}" must not set overflow: hidden`).not.toMatch(
        /\boverflow(-[xy])?\s*:\s*hidden/i
      );
      expect(body, `Rule "${selectorText}" must not set height: 100%`).not.toMatch(
        /(?<!min-)height\s*:\s*100%/i
      );
      expect(
        body,
        `Rule "${selectorText}" must not set contain: layout/paint/strict`
      ).not.toMatch(/\bcontain\s*:\s*[^;]*(layout|paint|strict)/i);
    }
  });
});

describe('Optional Wallpaper Detection & Graceful Zero-Error Fallback', () => {
  it('hides cartoon presets, defaults to green-solid, and emits zero wallpaper URLs when no wallpapers exist', () => {
    const none: readonly string[] = [];
    expect(getDefaultBilibiliTheme(none)).toEqual({
      enabled: true,
      preset: 'green-solid',
      glassStrength: 'standard',
    });
    expect(resolveEffectiveThemePreset('green-cartoon', none)).toBe('green-solid');
    expect(resolveEffectiveThemePreset('cream-cartoon', none)).toBe('cream-solid');
    expect(isWallpaperPresetAvailable('green-cartoon', none)).toBe(false);
    expect(isWallpaperPresetAvailable('cream-cartoon', none)).toBe(false);
    expect(isWallpaperPresetAvailable('green-solid', none)).toBe(true);
    expect(isWallpaperPresetAvailable('cream-solid', none)).toBe(true);

    expect(
      normalizeBilibiliThemeSettings(
        { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
        none
      )
    ).toEqual({ enabled: true, preset: 'green-solid', glassStrength: 'standard' });
    expect(
      normalizeBilibiliThemeSettings(
        { enabled: true, preset: 'cream-cartoon', glassStrength: 'frosted' },
        none
      )
    ).toEqual({ enabled: true, preset: 'cream-solid', glassStrength: 'frosted' });

    expect(getAvailableThemePresets(none).map((p) => p.id)).toEqual([
      'green-solid',
      'cream-solid',
    ]);

    const getUrlSpy = vi.fn((path: string) => `chrome-extension://abc/${path}`);
    expect(resolveWallpaperUrlForPreset('green-cartoon', getUrlSpy, none)).toBeNull();
    expect(resolveWallpaperUrlForPreset('cream-cartoon', getUrlSpy, none)).toBeNull();
    expect(getUrlSpy).not.toHaveBeenCalled();

    const greenFallbackCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg',
      none
    );
    expect(greenFallbackCss).not.toContain('wallpapers/eyecare-');
    expect(greenFallbackCss).not.toContain('url(');
    expect(greenFallbackCss).not.toContain('@media (max-aspect-ratio: 16/9)');
    expect(greenFallbackCss).toContain('radial-gradient(');

    const creamFallbackCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg',
      none
    );
    expect(creamFallbackCss).not.toContain('wallpapers/eyecare-');
    expect(creamFallbackCss).not.toContain('url(');
    expect(creamFallbackCss).not.toContain('@media (max-aspect-ratio: 16/9)');
    expect(creamFallbackCss).toContain('radial-gradient(');
  });

  it('exposes only the present cartoon preset when a single wallpaper file exists', () => {
    const onlyGreen = ['green-cartoon'] as const;
    expect(getAvailableThemePresets(onlyGreen).map((p) => p.id)).toEqual([
      'green-cartoon',
      'green-solid',
      'cream-solid',
    ]);
    expect(resolveEffectiveThemePreset('green-cartoon', onlyGreen)).toBe('green-cartoon');
    expect(resolveEffectiveThemePreset('cream-cartoon', onlyGreen)).toBe('cream-solid');
    const getUrlSpy = vi.fn((path: string) => `chrome-extension://abc/${path}`);
    expect(resolveWallpaperUrlForPreset('green-cartoon', getUrlSpy, onlyGreen)).toBe(
      'chrome-extension://abc/wallpapers/eyecare-green.jpg'
    );
    expect(resolveWallpaperUrlForPreset('cream-cartoon', getUrlSpy, onlyGreen)).toBeNull();
    const creamCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg',
      onlyGreen
    );
    expect(creamCss).not.toContain('wallpapers/eyecare-');
    expect(creamCss).toContain('radial-gradient(');
    const greenCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg',
      onlyGreen
    );
    expect(greenCss).toContain('url("chrome-extension://abc/wallpapers/eyecare-green.jpg")');
    expect(greenCss).toContain('@media (max-aspect-ratio: 16/9)');

    const onlyCream = ['cream-cartoon'] as const;
    expect(getAvailableThemePresets(onlyCream).map((p) => p.id)).toEqual([
      'cream-cartoon',
      'green-solid',
      'cream-solid',
    ]);
    expect(getDefaultBilibiliThemePreset(onlyCream)).toBe('green-solid');
    expect(resolveEffectiveThemePreset('cream-cartoon', onlyCream)).toBe('cream-cartoon');
    expect(resolveEffectiveThemePreset('green-cartoon', onlyCream)).toBe('green-solid');
    const onlyCreamCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg',
      onlyCream
    );
    expect(onlyCreamCss).toContain('url("chrome-extension://abc/wallpapers/eyecare-cream.jpg")');
    expect(onlyCreamCss).toContain('@media (max-aspect-ratio: 16/9)');
  });

  it('keeps both cartoon presets and 16:10 non-cropping CSS intact when both wallpapers exist', () => {
    const defaultSources = {
      'green-cartoon': 'default' as const,
      'cream-cartoon': 'default' as const,
    };
    expect(getAvailableThemePresets(ALL_WALLPAPERS).map((p) => p.id)).toEqual([
      'green-cartoon',
      'cream-cartoon',
      'green-solid',
      'cream-solid',
    ]);
    expect(getDefaultBilibiliTheme(ALL_WALLPAPERS).preset).toBe('green-cartoon');
    const greenCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'green-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-green.jpg',
      ALL_WALLPAPERS,
      defaultSources
    );
    expect(greenCss).toContain('url("chrome-extension://abc/wallpapers/eyecare-green.jpg")');
    expect(greenCss).toContain(GREEN_CARTOON_DEFAULT_TOP_SKY_COLOR);
    expect(greenCss).toContain('@media (max-aspect-ratio: 16/9)');
    const creamCss = buildBilibiliThemeCss(
      { enabled: true, preset: 'cream-cartoon', glassStrength: 'standard' },
      'chrome-extension://abc/wallpapers/eyecare-cream.jpg',
      ALL_WALLPAPERS,
      defaultSources
    );
    expect(creamCss).toContain('url("chrome-extension://abc/wallpapers/eyecare-cream.jpg")');
    expect(creamCss).toContain(CREAM_CARTOON_DEFAULT_TOP_SKY_COLOR);
    expect(creamCss).toContain('@media (max-aspect-ratio: 16/9)');
  });
});

describe('Build-Time Wallpaper Resolution Priority (Local Override > Default > Absent)', () => {
  const dir = '/virtual/wallpapers';
  const makeExists = (present: readonly string[]) => {
    const set = new Set(present.map((name) => `${dir}/${name}`));
    return (filePath: string) => set.has(filePath);
  };

  it('prefers local overrides over tracked defaults when both exist', () => {
    const resolved = resolveBundledWallpapers(
      dir,
      makeExists([
        'eyecare-green.jpg',
        'eyecare-green-default.jpg',
        'eyecare-cream.jpg',
        'eyecare-cream-default.jpg',
      ])
    );
    expect(resolved).toEqual([
      {
        presetId: 'green-cartoon',
        sourceKind: 'override',
        sourceFilename: 'eyecare-green.jpg',
        sourcePath: `${dir}/eyecare-green.jpg`,
        outputFilename: 'eyecare-green.jpg',
      },
      {
        presetId: 'cream-cartoon',
        sourceKind: 'override',
        sourceFilename: 'eyecare-cream.jpg',
        sourcePath: `${dir}/eyecare-cream.jpg`,
        outputFilename: 'eyecare-cream.jpg',
      },
    ]);
    const defines = buildWallpaperDefines(resolved);
    expect(defines.availableWallpaperPresets).toEqual(['green-cartoon', 'cream-cartoon']);
    expect(defines.wallpaperSourceMap).toEqual({
      'green-cartoon': 'override',
      'cream-cartoon': 'override',
    });
    expect(JSON.parse(defines.define.__BUNDLED_WALLPAPER_SOURCES__)).toEqual({
      'green-cartoon': 'override',
      'cream-cartoon': 'override',
    });
  });

  it('uses tracked defaults when local overrides are absent', () => {
    const resolved = resolveBundledWallpapers(
      dir,
      makeExists(['eyecare-green-default.jpg', 'eyecare-cream-default.jpg'])
    );
    expect(resolved).toEqual([
      {
        presetId: 'green-cartoon',
        sourceKind: 'default',
        sourceFilename: 'eyecare-green-default.jpg',
        sourcePath: `${dir}/eyecare-green-default.jpg`,
        outputFilename: 'eyecare-green.jpg',
      },
      {
        presetId: 'cream-cartoon',
        sourceKind: 'default',
        sourceFilename: 'eyecare-cream-default.jpg',
        sourcePath: `${dir}/eyecare-cream-default.jpg`,
        outputFilename: 'eyecare-cream.jpg',
      },
    ]);
    const defines = buildWallpaperDefines(resolved);
    expect(defines.availableWallpaperPresets).toEqual(['green-cartoon', 'cream-cartoon']);
    expect(defines.wallpaperSourceMap).toEqual({
      'green-cartoon': 'default',
      'cream-cartoon': 'default',
    });
  });

  it('resolves mixed per-slot availability independently', () => {
    const mixedOverrideAndDefault = resolveBundledWallpapers(
      dir,
      makeExists(['eyecare-green.jpg', 'eyecare-green-default.jpg', 'eyecare-cream-default.jpg'])
    );
    expect(mixedOverrideAndDefault.map((w) => [w.presetId, w.sourceKind, w.sourceFilename])).toEqual(
      [
        ['green-cartoon', 'override', 'eyecare-green.jpg'],
        ['cream-cartoon', 'default', 'eyecare-cream-default.jpg'],
      ]
    );

    const mixedDefaultAndMissing = resolveBundledWallpapers(
      dir,
      makeExists(['eyecare-green-default.jpg'])
    );
    expect(mixedDefaultAndMissing.map((w) => [w.presetId, w.sourceKind, w.outputFilename])).toEqual([
      ['green-cartoon', 'default', 'eyecare-green.jpg'],
    ]);
  });

  it('returns empty list and empty metadata when neither override nor default exists', () => {
    const resolved = resolveBundledWallpapers(dir, makeExists([]));
    expect(resolved).toEqual([]);
    const defines = buildWallpaperDefines(resolved);
    expect(defines.availableWallpaperPresets).toEqual([]);
    expect(defines.wallpaperSourceMap).toEqual({});
    expect(defines.define.__AVAILABLE_WALLPAPER_PRESETS__).toBe('[]');
    expect(defines.define.__BUNDLED_WALLPAPER_SOURCES__).toBe('{}');
  });
});
