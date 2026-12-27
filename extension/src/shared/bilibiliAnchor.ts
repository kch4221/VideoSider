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

export interface BoundedAnchorWatcherOptions {
  doc: AnchorDocumentLike;
  hostEl?: AnchorNodeLike | null;
  onAnchor: (anchor: ResolvedBilibiliAnchor | null) => void;
  /** Maximum total discovery window before disconnecting (default 6000ms) */
  timeoutMs?: number;
  /** Stepped retry delays (ms) while waiting for Vue hydration */
  retryDelaysMs?: number[];
  /** Optional MutationObserver constructor override for unit tests */
  MutationObserverCtor?: typeof MutationObserver;
}

export interface BoundedAnchorWatcherHandle {
  stop: () => void;
  isActive: () => boolean;
}

const DEFAULT_RETRY_DELAYS_MS = [120, 320, 700, 1400, 2600, 4500];

/**
 * Bounded, zero-persistent-overhead Bilibili anchor discovery:
 * - Resolves immediately on mount; if `#danmukuBox` is already present, disconnects right away.
 * - Otherwise uses stepped retries + a single direct-child (`subtree: false`) MutationObserver
 *   scoped ONLY to the right-sidebar container (NEVER `subtree: true` on `document.body`).
 * - Auto-disconnects the instant `#danmukuBox` appears or `timeoutMs` elapses.
 */
export function createBoundedBilibiliAnchorWatcher(
  options: BoundedAnchorWatcherOptions
): BoundedAnchorWatcherHandle {
  const {
    doc,
    hostEl = null,
    onAnchor,
    timeoutMs = 6000,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  } = options;

  const ObserverCtor =
    options.MutationObserverCtor ??
    (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);

  let stopped = false;
  let observer: MutationObserver | null = null;
  let observedParent: AnchorElementLike | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  let lastReportedKey: string | null = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // ignore
      }
      observer = null;
    }
    observedParent = null;
    for (const id of timers) {
      clearTimeout(id);
    }
    timers.length = 0;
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
    onAnchor(anchor);
  };

  const checkNow = (): boolean => {
    if (stopped) return true;
    const anchor = resolveBilibiliSidebarAnchor(doc, hostEl);
    if (anchor) {
      report(anchor);
      if (anchor.kind === 'danmaku') {
        stop();
        return true;
      }
      attachDirectChildObserver(anchor.parent);
    } else if (lastReportedKey === null) {
      report(null);
    }
    return false;
  };

  // 1. Immediate synchronous check
  if (checkNow()) {
    return { stop, isActive: () => false };
  }

  // 2. Bounded stepped retries while Vue hydrates `#danmukuBox`
  for (const delay of retryDelaysMs) {
    if (delay < timeoutMs) {
      timers.push(
        setTimeout(() => {
          checkNow();
        }, delay)
      );
    }
  }

  // 3. Hard ceiling auto-disconnect
  timers.push(
    setTimeout(() => {
      checkNow();
      stop();
    }, timeoutMs)
  );

  return {
    stop,
    isActive: () => !stopped,
  };
}
