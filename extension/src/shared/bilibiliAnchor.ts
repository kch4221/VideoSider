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
  querySelector(selector: string): AnchorElementLike | null;
  insertBefore?(newNode: AnchorNodeLike, referenceNode: AnchorNodeLike | null): unknown;
}

export interface AnchorDocumentLike {
  readonly readyState?: DocumentReadyState;
  querySelector(selector: string): AnchorElementLike | null;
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
 * Selectors indicating Vue has hydrated real right-sidebar content (not just SSR shells).
 */
const HYDRATED_DANMAKU_CONTROL_SELECTORS = [
  '#danmukuBox .danmaku-box',
  '#danmukuBox .bui-collapse-header',
  '#danmukuBox .bui-collapse-wrap',
  '#danmukuBox .dm-info-row',
  '.right-container-inner .danmaku-box .bui-collapse-header',
  '.right-container .danmaku-box .bui-collapse-header',
] as const;

const HYDRATED_RECOMMENDATION_SELECTORS = [
  '.right-container-inner .video-page-card-small a[href*="/video/"]',
  '.right-container .video-page-card-small a[href*="/video/"]',
  '#reco_list a[href*="/video/"]',
  '.recommend-list-v1 a[href*="/video/"]',
  '.right-container-inner .video-pod .pod-item',
  '.right-container-inner .multi-page-v1 .list-box li',
  '.plp-r a[href*="/bangumi/"]',
  '.plp-r .ep-item',
] as const;

const SIDEBAR_SKELETON_SELECTORS = [
  '.right-container .bili-video-card__skeleton',
  '.right-container .video-page-card-skeleton',
  '.right-container .reco-skeleton',
  '.right-container .skeleton-box',
  '.right-container .up-info-skeleton',
  '.right-container-inner [class*="skeleton"]',
] as const;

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

export interface BilibiliHydrationStatus {
  documentComplete: boolean;
  hasHydratedDanmaku: boolean;
  hasHydratedRecommendations: boolean;
  hasSkeletonPlaceholders: boolean;
  /** True when Vue has clearly finished hydrating the right sidebar */
  hydrated: boolean;
}

/**
 * Checks whether Bilibili's Vue 3 right sidebar has finished SSR/CSR hydration.
 * Injecting a foreign DOM sibling inside `.right-container-inner` BEFORE Vue finishes
 * hydrating causes a Vue hydration node mismatch that leaves recommendations stuck on
 * grey skeletons and breaks `<bili-comments>` mounting.
 */
export function inspectBilibiliSidebarHydration(
  doc: AnchorDocumentLike
): BilibiliHydrationStatus {
  const documentComplete = doc.readyState === undefined || doc.readyState === 'complete';
  const hasHydratedDanmaku = HYDRATED_DANMAKU_CONTROL_SELECTORS.some((sel) =>
    Boolean(doc.querySelector(sel))
  );
  const hasHydratedRecommendations = HYDRATED_RECOMMENDATION_SELECTORS.some((sel) =>
    Boolean(doc.querySelector(sel))
  );
  const hasSkeletonPlaceholders = SIDEBAR_SKELETON_SELECTORS.some((sel) =>
    Boolean(doc.querySelector(sel))
  );

  const hydrated =
    documentComplete &&
    (hasHydratedRecommendations || (hasHydratedDanmaku && !hasSkeletonPlaceholders));

  return {
    documentComplete,
    hasHydratedDanmaku,
    hasHydratedRecommendations,
    hasSkeletonPlaceholders,
    hydrated,
  };
}

export function isBilibiliSidebarHydrated(doc: AnchorDocumentLike): boolean {
  return inspectBilibiliSidebarHydration(doc).hydrated;
}

export interface BoundedAnchorWatcherOptions {
  doc: AnchorDocumentLike;
  hostEl?: AnchorNodeLike | null;
  onAnchor: (anchor: ResolvedBilibiliAnchor | null) => void;
  /** Optional callback fired once the watcher stops/settles */
  onSettled?: (foundAnchor: boolean) => void;
  /** Maximum total discovery window before disconnecting (default 9000ms) */
  timeoutMs?: number;
  /** Stepped retry delays (ms) while waiting for Vue hydration */
  retryDelaysMs?: number[];
  /**
   * Brief settle delay (ms) AFTER hydration signals appear and `readyState === 'complete'`
   * before injecting into Vue's right sidebar container (default 350ms).
   */
  settleDelayMs?: number;
  /**
   * Safe post-load fallback wait (ms) for pages that genuinely have no recommendations
   * or danmaku controls (e.g. Bangumi / zero-rec videos) once `readyState === 'complete'`
   * and no loading skeletons are blocking (default 1800ms).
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

const DEFAULT_RETRY_DELAYS_MS = [200, 500, 1000, 1800, 3000, 4800, 7000];

/**
 * Hydration-safe, bounded, zero-persistent-overhead Bilibili anchor discovery:
 * - NEVER injects while `document.readyState !== 'complete'` or while right-sidebar
 *   Vue skeletons are still hydrating!
 * - Waits for real hydrated right-sidebar controls/recommendations + a short `settleDelayMs`
 *   before reporting an anchor (or a safe `fallbackHydrationWaitMs` post-load when a layout
 *   like Bangumi genuinely has no recommendations and no skeletons).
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
    timeoutMs = 9000,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    settleDelayMs = 350,
    fallbackHydrationWaitMs = 1800,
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

  const emitAnchorAfterSettle = (anchor: ResolvedBilibiliAnchor) => {
    if (stopped) return;
    const finishEmit = () => {
      if (stopped) return;
      // Re-resolve freshly right before emitting so referenceNode is guaranteed current
      const fresh = resolveBilibiliSidebarAnchor(doc, hostEl) ?? anchor;
      const freshHydration = inspectBilibiliSidebarHydration(doc);
      if (!freshHydration.documentComplete) return;
      if (freshHydration.hasSkeletonPlaceholders && !freshHydration.hasHydratedRecommendations) {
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

    const hydration = inspectBilibiliSidebarHydration(doc);
    if (!hydration.documentComplete) {
      return false;
    }
    if (documentCompleteAt === null) {
      documentCompleteAt = Date.now();
    }

    const anchor = resolveBilibiliSidebarAnchor(doc, hostEl);
    if (!anchor) {
      if (isTimeoutFinal && lastReportedKey === null) {
        report(null);
      }
      return false;
    }

    // Strongly hydrated: real recommendations or hydrated danmaku controls without skeletons
    if (hydration.hydrated) {
      emitAnchorAfterSettle(anchor);
      return stopped;
    }

    // If skeletons are STILL showing without real recommendations, NEVER inject into Vue!
    if (hydration.hasSkeletonPlaceholders) {
      attachDirectChildObserver(anchor.parent);
      if (isTimeoutFinal && lastReportedKey === null) {
        report(null);
      }
      return false;
    }

    // Safe post-load fallback for special layouts (e.g. Bangumi / zero-recommendation videos)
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
