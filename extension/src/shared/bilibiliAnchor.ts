import type { Platform } from './types';

export type CardDisplayMode = 'inline' | 'floating';

export type BilibiliAnchorKind = 'danmaku' | 'sidebar-after-up' | 'sidebar-top';

export interface AnchorNodeLike {
  readonly parentElement: AnchorElementLike | null;
  readonly nextSibling: AnchorNodeLike | null;
  // Method syntax preserves TypeScript bivariance so real DOM Node/HTMLElement satisfy AnchorNodeLike
  contains?(other: AnchorNodeLike | null): boolean;
}

export interface AnchorElementLike extends AnchorNodeLike {
  readonly firstChild: AnchorNodeLike | null;
  readonly childElementCount?: number;
  readonly children?: ArrayLike<AnchorNodeLike>;
  readonly tagName?: string;
  readonly shadowRoot?: unknown | null;
  readonly complete?: boolean;
  readonly naturalWidth?: number;
  readonly currentSrc?: string;
  readonly src?: string;
  getAttribute?(name: string): string | null;
  querySelector(selector: string): AnchorElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<AnchorElementLike>;
  insertBefore?(newNode: AnchorNodeLike, referenceNode: AnchorNodeLike | null): unknown;
}

export interface AnchorDocumentLike {
  readonly readyState?: DocumentReadyState;
  querySelector(selector: string): AnchorElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<AnchorElementLike>;
}

export interface ResolvedBilibiliAnchor {
  kind: BilibiliAnchorKind;
  parent: AnchorElementLike;
  referenceNode: AnchorNodeLike | null;
}

export const DISPLAY_MODE_STORAGE_KEY = 'videosider_display_mode_v1';

const DANMAKU_SELECTORS = [
  '#danmukuBox',
  '.right-container-inner .danmaku-box',
  '.right-container .danmaku-box',
  '.danmaku-box',
  '.right-container-inner .bui-collapse-wrap',
  '.right-container .bui-collapse-wrap',
] as const;

const SIDEBAR_CONTAINER_SELECTORS = [
  '.right-container-inner',
  '.right-container',
  '.plp-r',
  '[class*="plp-r"]',
] as const;

const UP_CARD_SELECTORS = [
  '.up-panel-container',
  '.up-info-container',
  '.members-info-container',
] as const;

/**
 * Structural danmaku control selectors (may exist in Bilibili SSR HTML; NOT sufficient alone
 * to prove Vue 3 client-side hydration has completed!).
 */
const DANMAKU_CONTROL_SELECTORS = [
  '#danmukuBox .danmaku-box',
  '#danmukuBox .bui-collapse-header',
  '#danmukuBox .bui-collapse-wrap',
  '#danmukuBox .dm-info-row',
  '.right-container-inner .danmaku-box .bui-collapse-header',
  '.right-container .danmaku-box .bui-collapse-header',
] as const;

/**
 * Structural recommendation card selectors (ALREADY exist in Bilibili raw SSR HTML!).
 * Used to detect that a page has recommendation cards whose lazy thumbnails MUST hydrate
 * before VideoSider ever mutates `.right-container-inner`.
 */
const RECOMMENDATION_CARD_SELECTORS = [
  '.right-container-inner .video-page-card-small',
  '.right-container .video-page-card-small',
  '#reco_list .video-page-card-small',
  '.recommend-list-v1 .video-page-card-small',
  '#reco_list a[href*="/video/"]',
  '.recommend-list-v1 a[href*="/video/"]',
] as const;

/**
 * Recommendation card thumbnail `<img>` selectors.
 * In raw SSR HTML these are empty/unloaded grey `.pic-box` placeholders; real decoded remote
 * images (`naturalWidth >= 40`) ONLY appear after Vue 3 finishes hydrating `.right-container-inner`
 * and its `b-img` / `IntersectionObserver` lazy loader fires!
 */
const RECOMMENDATION_THUMBNAIL_IMG_SELECTORS = [
  '.right-container-inner .video-page-card-small .pic-box img',
  '.right-container .video-page-card-small .pic-box img',
  '.right-container-inner .video-page-card-small .b-img img',
  '#reco_list .video-page-card-small .pic-box img',
  '.recommend-list-v1 .video-page-card-small .pic-box img',
  '.right-container-inner .next-play .pic-box img',
  '.right-container-inner .rec-list .pic-box img',
] as const;

/**
 * CSR-only player selectors (absent from Bilibili raw SSR HTML).
 */
const CSR_PLAYER_SELECTORS = [
  '#bilibili-player video',
  '#bilibili-player bwp-video',
  '.bpx-player-video-wrap video',
  '.bpx-player-video-wrap bwp-video',
  '#bilibili-player .bpx-player-control-wrap',
  '.bpx-player-container .bpx-player-control-wrap',
] as const;

/**
 * CSR-only comment selectors (`#commentapp` is empty in raw SSR HTML; `<bili-comments>` or
 * comment containers only mount after Vue 3 client-side hydration completes).
 */
const CSR_COMMENT_SELECTORS = [
  '#commentapp bili-comments',
  '#comment bili-comments',
  '#commentapp .bili-comment-container',
  '#commentapp .comment-container',
  '#commentapp .reply-list',
  '#comment .reply-list',
] as const;

const SIDEBAR_SKELETON_SELECTORS = [
  '.right-container .bili-video-card__skeleton',
  '.right-container .video-page-card-skeleton',
  '.right-container .reco-skeleton',
  '.right-container .skeleton-box',
  '.right-container .up-info-skeleton',
  '.right-container-inner [class*="skeleton"]',
] as const;

const MIN_THUMBNAIL_NATURAL_WIDTH = 40;
const MAX_THUMBNAIL_SCAN_COUNT = 12;

export function normalizeDisplayMode(raw: unknown): CardDisplayMode | null {
  if (raw === 'inline' || raw === 'floating') {
    return raw;
  }
  return null;
}

/**
 * Computes the effective display mode for the current video page:
 * - Bilibili video pages default to 'inline' (above Danmaku list) whenever an anchor exists,
 *   gracefully falling back to 'floating' if the layout has no right-sidebar container.
 * - YouTube video pages always use 'floating' (Sider-positioned overlay).
 * - If the user explicitly switched to 'floating' on Bilibili, their preference is respected.
 */
export function resolveEffectiveDisplayMode(params: {
  platform: Platform | null;
  savedPreference: CardDisplayMode | null;
  hasInlineAnchor: boolean;
}): CardDisplayMode {
  if (params.platform !== 'bilibili') {
    return 'floating';
  }
  const desired = params.savedPreference ?? 'inline';
  if (desired === 'inline' && params.hasInlineAnchor) {
    return 'inline';
  }
  return 'floating';
}

function isElementEffectivelyHidden(el: AnchorElementLike): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  try {
    const style = window.getComputedStyle(el as unknown as Element);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return true;
    }
  } catch {
    // Non-DOM mock objects in unit tests
  }
  return false;
}

function isInsideNode(candidate: AnchorNodeLike, ancestor: AnchorNodeLike | null | undefined): boolean {
  if (!ancestor) return false;
  if (candidate === ancestor) return true;
  if (typeof ancestor.contains === 'function') {
    try {
      return ancestor.contains(candidate);
    } catch {
      return false;
    }
  }
  return false;
}

function skipExcludedSibling(
  node: AnchorNodeLike | null,
  excludeNode?: AnchorNodeLike | null
): AnchorNodeLike | null {
  let cursor = node;
  while (cursor && excludeNode && cursor === excludeNode) {
    cursor = cursor.nextSibling;
  }
  return cursor;
}

/**
 * Resolves the optimal insertion point inside Bilibili's right sidebar:
 * 1. Immediately before `#danmukuBox` / `.danmaku-box` / `.bui-collapse-wrap`
 * 2. Fallback (e.g. Bangumi / layouts without Danmaku box): inside `.right-container-inner` /
 *    `.right-container` / `.plp-r` right below the UP主 card, or at the top of the sidebar
 * 3. Returns `null` if no sidebar container exists (caller gracefully falls back to floating mode)
 */
export function resolveBilibiliSidebarAnchor(
  doc: AnchorDocumentLike,
  excludeNode?: AnchorNodeLike | null
): ResolvedBilibiliAnchor | null {
  for (const selector of DANMAKU_SELECTORS) {
    const target = doc.querySelector(selector);
    if (
      target &&
      target.parentElement &&
      !isInsideNode(target, excludeNode) &&
      !isElementEffectivelyHidden(target.parentElement)
    ) {
      return {
        kind: 'danmaku',
        parent: target.parentElement,
        referenceNode: target,
      };
    }
  }

  for (const selector of SIDEBAR_CONTAINER_SELECTORS) {
    const container = doc.querySelector(selector);
    if (
      !container ||
      isInsideNode(container, excludeNode) ||
      isElementEffectivelyHidden(container)
    ) {
      continue;
    }

    for (const upSelector of UP_CARD_SELECTORS) {
      const upCard: AnchorElementLike | null = container.querySelector(upSelector);
      if (upCard && upCard.parentElement === container && !isInsideNode(upCard, excludeNode)) {
        return {
          kind: 'sidebar-after-up',
          parent: container,
          referenceNode: skipExcludedSibling(upCard.nextSibling, excludeNode),
        };
      }
    }

    return {
      kind: 'sidebar-top',
      parent: container,
      referenceNode: skipExcludedSibling(container.firstChild, excludeNode),
    };
  }

  return null;
}

/**
 * Returns true if `hostEl` is already positioned immediately at `anchor` so we avoid
 * unnecessary DOM moves or layout reflows.
 */
export function isHostAlreadyAtAnchor(
  hostEl: AnchorNodeLike,
  anchor: ResolvedBilibiliAnchor
): boolean {
  if (hostEl.parentElement !== anchor.parent) return false;
  return hostEl.nextSibling === anchor.referenceNode;
}

export interface BilibiliHydrationCheckOptions {
  /**
   * Optional MAIN-world Vue 3 hydration probe result:
   * - `true`: Vue `#app.__vue_app__`, `#app._vnode`, and sidebar bindings verified
   * - `false`: Vue `#app` exists on page, NOT hydrated yet (strictly blocks injection)
   * - `null` / `undefined`: Non-Vue layout (e.g. Next.js Bangumi) or probe unavailable
   */
  vueHydrated?: boolean | null;
}

export interface BilibiliHydrationStatus {
  documentComplete: boolean;
  hasHydratedDanmaku: boolean;
  hasHydratedRecommendations: boolean;
  hasRecommendationCards: boolean;
  hasHydratedThumbnails: boolean;
  hasHydratedComments: boolean;
  hasHydratedPlayer: boolean;
  hasSkeletonPlaceholders: boolean;
  vueHydrated: boolean | null;
  /** True ONLY when genuine post-hydration CSR markers confirm Vue 3 finished hydrating */
  hydrated: boolean;
}

function isRealRemoteImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^(data:|about:|javascript:)/i.test(trimmed)) return false;
  return /^(https?:)?\/\//i.test(trimmed);
}

/**
 * Checks whether a recommendation thumbnail `<img>` has genuinely been lazy-loaded by Vue
 * (not an empty SSR placeholder, data-URI shim, or unloaded `naturalWidth === 0` grey box).
 */
export function isHydratedThumbnailImage(img: AnchorElementLike | null | undefined): boolean {
  if (!img) return false;
  const rawSrc =
    (typeof img.currentSrc === 'string' && img.currentSrc) ||
    (typeof img.src === 'string' && img.src) ||
    img.getAttribute?.('src') ||
    '';
  if (!isRealRemoteImageUrl(rawSrc)) {
    return false;
  }
  if (typeof img.naturalWidth === 'number') {
    return img.complete !== false && img.naturalWidth >= MIN_THUMBNAIL_NATURAL_WIDTH;
  }
  if (typeof img.complete === 'boolean') {
    return img.complete;
  }
  return true;
}

function queryElements(
  doc: AnchorDocumentLike,
  selector: string,
  limit: number
): AnchorElementLike[] {
  if (typeof doc.querySelectorAll === 'function') {
    const list = doc.querySelectorAll(selector);
    const out: AnchorElementLike[] = [];
    const max = Math.min(list.length, limit);
    for (let i = 0; i < max; i++) {
      const item = list[i];
      if (item) out.push(item);
    }
    return out;
  }
  const single = doc.querySelector(selector);
  return single ? [single] : [];
}

function detectHydratedRecommendationThumbnails(doc: AnchorDocumentLike): boolean {
  for (const sel of RECOMMENDATION_THUMBNAIL_IMG_SELECTORS) {
    const imgs = queryElements(doc, sel, MAX_THUMBNAIL_SCAN_COUNT);
    for (const img of imgs) {
      if (isHydratedThumbnailImage(img)) {
        return true;
      }
    }
  }
  return false;
}

function detectHydratedComments(doc: AnchorDocumentLike): boolean {
  if (CSR_COMMENT_SELECTORS.some((sel) => Boolean(doc.querySelector(sel)))) {
    return true;
  }
  const commentApp = doc.querySelector('#commentapp');
  if (!commentApp) return false;
  if (typeof commentApp.childElementCount === 'number' && commentApp.childElementCount > 0) {
    return true;
  }
  if (commentApp.children && commentApp.children.length > 0) {
    return true;
  }
  return false;
}

/**
 * Checks whether Bilibili's Vue 3 watch page has genuinely finished client-side hydration.
 *
 * CRITICAL: Bilibili serves SSR HTML that ALREADY includes `#danmukuBox`, `.bui-collapse-header`,
 * and `.video-page-card-small a[href*="/video/"]` (titles/UP names/view counts) BEFORE Vue 3
 * finishes `hydrate()`! Injecting a foreign DOM sibling inside `.right-container-inner` before
 * Vue 3 finishes hydrating causes a hydration node mismatch that leaves lazy recommendation
 * thumbnails stuck as grey boxes and prevents `<bili-comments>` from mounting.
 *
 * Therefore SSR-present links and danmaku headers NEVER count as hydrated on their own; we
 * require true CSR-only proofs (decoded recommendation thumbnails, mounted `<bili-comments>`,
 * and/or MAIN-world Vue 3 `#app.__vue_app__` + `_vnode` + sidebar bindings).
 */
export function inspectBilibiliSidebarHydration(
  doc: AnchorDocumentLike,
  options?: BilibiliHydrationCheckOptions
): BilibiliHydrationStatus {
  const documentComplete = doc.readyState === undefined || doc.readyState === 'complete';
  const vueHydrated = options?.vueHydrated ?? null;

  const hasHydratedDanmaku = DANMAKU_CONTROL_SELECTORS.some((sel) => Boolean(doc.querySelector(sel)));
  const hasRecommendationCards = RECOMMENDATION_CARD_SELECTORS.some((sel) =>
    Boolean(doc.querySelector(sel))
  );
  const hasHydratedThumbnails = detectHydratedRecommendationThumbnails(doc);
  const hasHydratedComments = detectHydratedComments(doc);
  const hasHydratedPlayer = CSR_PLAYER_SELECTORS.some((sel) => Boolean(doc.querySelector(sel)));
  const hasSkeletonPlaceholders = SIDEBAR_SKELETON_SELECTORS.some((sel) =>
    Boolean(doc.querySelector(sel))
  );

  // Explicit MAIN-world "Vue NOT hydrated yet" ALWAYS blocks premature DOM mutation.
  const blockedByVueProbe = vueHydrated === false;
  // Skeleton placeholders without loaded thumbnails ALWAYS block.
  const blockedBySkeletons = hasSkeletonPlaceholders && !hasHydratedThumbnails;

  const hydrated =
    documentComplete &&
    !blockedByVueProbe &&
    !blockedBySkeletons &&
    (hasRecommendationCards
      ? hasHydratedThumbnails ||
        (vueHydrated === true && (hasHydratedComments || hasHydratedPlayer)) ||
        (hasHydratedComments && hasHydratedPlayer)
      : vueHydrated === true ||
        hasHydratedComments ||
        (hasHydratedPlayer && (hasHydratedDanmaku || hasHydratedThumbnails)));

  return {
    documentComplete,
    hasHydratedDanmaku,
    hasHydratedRecommendations: hasHydratedThumbnails,
    hasRecommendationCards,
    hasHydratedThumbnails,
    hasHydratedComments,
    hasHydratedPlayer,
    hasSkeletonPlaceholders,
    vueHydrated,
    hydrated,
  };
}

export function isBilibiliSidebarHydrated(
  doc: AnchorDocumentLike,
  options?: BilibiliHydrationCheckOptions
): boolean {
  return inspectBilibiliSidebarHydration(doc, options).hydrated;
}

export interface BoundedAnchorWatcherOptions {
  doc: AnchorDocumentLike;
  hostEl?: AnchorNodeLike | null;
  onAnchor: (anchor: ResolvedBilibiliAnchor | null) => void;
  /** Optional callback fired once the watcher stops/settles */
  onSettled?: (foundAnchor: boolean) => void;
  /** Optional callback whenever the MAIN-world Vue hydration probe updates */
  onVueHydrationState?: (vueHydrated: boolean | null) => void;
  /**
   * Optional async MAIN-world Vue 3 hydration probe (`#app.__vue_app__`, `#app._vnode`,
   * sidebar Vue event bindings):
   * - `true`: Vue 3 definitely hydrated
   * - `false`: Vue 3 definitely NOT hydrated yet (blocks injection & fallback)
   * - `null`: Non-Vue layout (e.g. Bangumi Next.js) or probe unavailable
   */
  probeVueHydration?: () => Promise<boolean | null>;
  /** Maximum total discovery window before disconnecting (default 15000ms) */
  timeoutMs?: number;
  /** Stepped retry delays (ms) while waiting for Vue hydration */
  retryDelaysMs?: number[];
  /**
   * Brief settle delay (ms) AFTER true CSR hydration signals appear and `readyState === 'complete'`
   * before injecting into Vue's right sidebar container (default 400ms).
   */
  settleDelayMs?: number;
  /**
   * Minimum wait (ms) after watcher start before emitting any anchor (default 0ms; set > 0 on
   * Bilibili SPA route transitions so Vue Router finishes patching `.right-container-inner` first).
   */
  minWaitMs?: number;
  /**
   * Safe post-load fallback wait (ms) for pages that genuinely have no recommendation cards
   * (e.g. Bangumi `.plp-r` / zero-rec videos) once `readyState === 'complete'`, no skeletons are
   * showing, and Vue probe is not explicitly `false` (default 2600ms).
   */
  fallbackHydrationWaitMs?: number;
  /** Optional MutationObserver constructor override for unit tests */
  MutationObserverCtor?: typeof MutationObserver;
  /** Optional window-like event target for `load` listener in unit tests */
  loadEventTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
}

export interface BoundedAnchorWatcherHandle {
  stop: () => void;
  isActive: () => boolean;
}

const DEFAULT_RETRY_DELAYS_MS = [250, 600, 1100, 1800, 2800, 4200, 6000, 8200, 10800, 13000];

/**
 * Hydration-safe, bounded, zero-persistent-overhead Bilibili anchor discovery:
 * - NEVER fooled by SSR HTML (`#danmukuBox` / `.video-page-card-small a[href*="/video/"]`):
 *   requires true post-hydration CSR markers (decoded recommendation thumbnails, mounted
 *   `<bili-comments>`, and/or MAIN-world Vue 3 `#app.__vue_app__` + `_vnode` bindings).
 * - NEVER injects while `document.readyState !== 'complete'`, while skeletons are showing,
 *   or while MAIN-world Vue probe reports `false`.
 * - NEVER force-injects on timeout fallback when SSR recommendation cards exist with zero
 *   CSR hydration evidence — falls back safely to floating mode instead of corrupting Vue!
 * - Uses stepped retries + a single direct-child (`subtree: false`) MutationObserver
 *   scoped ONLY to the right-sidebar container (NEVER `subtree: true` on `document.body`).
 * - Auto-disconnects the instant the hydrated `#danmukuBox` anchor is emitted or `timeoutMs` elapses.
 */
export function createBoundedBilibiliAnchorWatcher(
  options: BoundedAnchorWatcherOptions
): BoundedAnchorWatcherHandle {
  const {
    doc,
    hostEl = null,
    onAnchor,
    onSettled,
    onVueHydrationState,
    probeVueHydration,
    timeoutMs = 15000,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    settleDelayMs = 400,
    minWaitMs = 0,
    fallbackHydrationWaitMs = 2600,
  } = options;

  const ObserverCtor =
    options.MutationObserverCtor ??
    (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);

  const loadTarget =
    options.loadEventTarget !== undefined
      ? options.loadEventTarget
      : typeof window !== 'undefined'
        ? window
        : null;

  const startedAt = Date.now();
  let stopped = false;
  let observer: MutationObserver | null = null;
  let observedParent: AnchorElementLike | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let loadListenerAttached = false;
  let documentCompleteAt: number | null =
    doc.readyState === undefined || doc.readyState === 'complete' ? Date.now() : null;
  let lastReportedKey: string | null = null;
  let emittedValidAnchor = false;
  let latestVueHydrated: boolean | null = null;
  let vueProbeInFlight = false;

  const detachLoadListener = () => {
    if (loadListenerAttached && loadTarget) {
      try {
        loadTarget.removeEventListener('load', onWindowLoad);
      } catch {
        // ignore
      }
      loadListenerAttached = false;
    }
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    detachLoadListener();
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // ignore
      }
      observer = null;
    }
    observedParent = null;
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    for (const id of timers) {
      clearTimeout(id);
    }
    timers.length = 0;
    onSettled?.(emittedValidAnchor);
  };

  const attachDirectChildObserver = (parent: AnchorElementLike) => {
    if (stopped || !ObserverCtor || observedParent === parent) return;
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // ignore
      }
      observer = null;
    }
    try {
      const obs = new ObserverCtor(() => {
        checkNow();
      });
      // Strictly non-subtree direct child watch ONLY on the sidebar container
      obs.observe(parent as unknown as Node, { childList: true, subtree: false });
      observer = obs;
      observedParent = parent;
    } catch {
      // Non-DOM mock objects in unit tests may not support real MutationObserver.observe
    }
  };

  const report = (anchor: ResolvedBilibiliAnchor | null) => {
    const key = anchor ? `${anchor.kind}` : 'none';
    if (key === lastReportedKey && anchor?.kind !== 'danmaku') {
      return;
    }
    lastReportedKey = key;
    if (anchor) {
      emittedValidAnchor = true;
    }
    onAnchor(anchor);
  };

  const triggerVueProbe = () => {
    if (stopped || !probeVueHydration || vueProbeInFlight || latestVueHydrated === true) {
      return;
    }
    vueProbeInFlight = true;
    void probeVueHydration()
      .then((result) => {
        vueProbeInFlight = false;
        if (stopped) return;
        const normalized = typeof result === 'boolean' ? result : null;
        latestVueHydrated = normalized;
        onVueHydrationState?.(normalized);
        if (normalized === true) {
          checkNow();
        }
      })
      .catch(() => {
        vueProbeInFlight = false;
      });
  };

  const emitAnchorAfterSettle = (anchor: ResolvedBilibiliAnchor) => {
    if (stopped) return;
    const finishEmit = () => {
      if (stopped) return;
      if (minWaitMs > 0 && Date.now() - startedAt < minWaitMs) {
        return;
      }
      // Re-resolve freshly right before emitting so referenceNode & hydration state are guaranteed current
      const fresh = resolveBilibiliSidebarAnchor(doc, hostEl) ?? anchor;
      const freshHydration = inspectBilibiliSidebarHydration(doc, {
        vueHydrated: latestVueHydrated,
      });
      if (!freshHydration.documentComplete || !freshHydration.hydrated) {
        return;
      }
      report(fresh);
      if (fresh.kind === 'danmaku') {
        stop();
      } else {
        attachDirectChildObserver(fresh.parent);
      }
    };

    if (settleDelayMs <= 0) {
      finishEmit();
      return;
    }

    if (settleTimer !== null) return;
    settleTimer = setTimeout(() => {
      settleTimer = null;
      finishEmit();
    }, settleDelayMs);
  };

  const checkNow = (isTimeoutFinal = false): boolean => {
    if (stopped) return true;

    const hydration = inspectBilibiliSidebarHydration(doc, {
      vueHydrated: latestVueHydrated,
    });
    if (!hydration.documentComplete) {
      return false;
    }
    if (documentCompleteAt === null) {
      documentCompleteAt = Date.now();
    }

    triggerVueProbe();

    // Respect post-SPA-navigation stabilization window before inspecting/inserting
    if (!isTimeoutFinal && minWaitMs > 0 && Date.now() - startedAt < minWaitMs) {
      return false;
    }

    const anchor = resolveBilibiliSidebarAnchor(doc, hostEl);
    if (!anchor) {
      if (isTimeoutFinal && lastReportedKey === null) {
        report(null);
      }
      return false;
    }

    // Strongly hydrated via real CSR proofs (decoded thumbnails, <bili-comments>, or MAIN Vue probe)
    if (hydration.hydrated) {
      emitAnchorAfterSettle(anchor);
      return stopped;
    }

    // NEVER inject into Vue's sidebar if:
    // 1. MAIN-world probe explicitly reported Vue is still unhydrated (`vueHydrated === false`)
    // 2. Loading skeletons are still showing without decoded thumbnails
    // 3. SSR recommendation cards exist with ZERO CSR proof (no decoded thumbnails, no comments,
    //    no MAIN-world Vue confirmation) — this is the exact SSR HTML hydration trap!
    const hasUnhydratedRecommendationTrap =
      hydration.hasRecommendationCards &&
      !hydration.hasHydratedThumbnails &&
      !hydration.hasHydratedComments &&
      hydration.vueHydrated !== true;

    const canUseFallback =
      hydration.vueHydrated !== false &&
      !hydration.hasSkeletonPlaceholders &&
      !hasUnhydratedRecommendationTrap;

    if (!canUseFallback) {
      attachDirectChildObserver(anchor.parent);
      if (isTimeoutFinal && lastReportedKey === null) {
        report(null);
      }
      return false;
    }

    // Safe post-load fallback for special layouts without recommendation cards (e.g. Bangumi `.plp-r`)
    const elapsedSinceComplete = Date.now() - documentCompleteAt;
    if (elapsedSinceComplete >= fallbackHydrationWaitMs || isTimeoutFinal) {
      report(anchor);
      if (anchor.kind === 'danmaku') {
        stop();
        return true;
      }
      attachDirectChildObserver(anchor.parent);
      return false;
    }

    attachDirectChildObserver(anchor.parent);
    return false;
  };

  const onWindowLoad = () => {
    if (stopped) return;
    detachLoadListener();
    if (documentCompleteAt === null) {
      documentCompleteAt = Date.now();
    }
    checkNow();
    // Schedule a post-load fallback check once fallbackHydrationWaitMs elapses after load
    timers.push(
      setTimeout(() => {
        checkNow();
      }, fallbackHydrationWaitMs + 50)
    );
  };

  // Attach `load` listener whenever document is still loading/interactive
  if (doc.readyState !== undefined && doc.readyState !== 'complete' && loadTarget) {
    try {
      loadTarget.addEventListener('load', onWindowLoad, { once: true });
      loadListenerAttached = true;
    } catch {
      // ignore
    }
  }

  // 1. Initial check (will passively wait if document isn't complete or Vue hasn't hydrated yet)
  if (checkNow()) {
    return { stop, isActive: () => false };
  }

  // Ensure post-SPA minWaitMs boundary is always checked promptly
  if (minWaitMs > 0 && minWaitMs < timeoutMs) {
    timers.push(
      setTimeout(() => {
        checkNow();
      }, minWaitMs + 20)
    );
  }

  // 2. Bounded stepped retries while waiting for Vue hydration to finish
  for (const delay of retryDelaysMs) {
    if (delay < timeoutMs) {
      timers.push(
        setTimeout(() => {
          checkNow();
        }, delay)
      );
    }
  }

  // Ensure fallback window is always checked after documentComplete
  if (fallbackHydrationWaitMs > 0 && fallbackHydrationWaitMs < timeoutMs) {
    timers.push(
      setTimeout(() => {
        checkNow();
      }, fallbackHydrationWaitMs + 50)
    );
  }

  // 3. Hard ceiling auto-disconnect
  timers.push(
    setTimeout(() => {
      checkNow(true);
      stop();
    }, timeoutMs)
  );

  return {
    stop,
    isActive: () => !stopped,
  };
}
