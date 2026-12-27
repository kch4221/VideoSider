import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import overlayCss from '../overlay/index.css?inline';
import { OverlayApp } from '../overlay/OverlayApp';
import type { HostPlacementController } from '../overlay/hostPlacement';
import { notifyVideoNavigated } from '../overlay/api';
import {
  createBoundedBilibiliAnchorWatcher,
  isBilibiliSidebarHydrated,
  isHostAlreadyAtAnchor,
  resolveBilibiliSidebarAnchor,
  type BoundedAnchorWatcherHandle,
  type CardDisplayMode,
  type ResolvedBilibiliAnchor,
} from '../shared/bilibiliAnchor';
import { isSupportedVideoUrl } from '../shared/floatingCard';
import type { ContentScriptCommand } from '../shared/messages';
import { parseVideoUrl } from '../shared/transcript';
import type { Platform } from '../shared/types';

// Prevent double-mounting if content script is programmatically injected on an existing tab
const GLOBAL_FLAG = '__VIDEOSIDER_CONTENT_MOUNTED__';
const win = window as unknown as Record<string, unknown>;

if (!win[GLOBAL_FLAG]) {
  win[GLOBAL_FLAG] = true;

  const HOST_ID = 'videosider-overlay-host';
  const INLINE_HOST_CSS =
    'all: initial; display: block; width: 100%; margin: 0 0 12px 0; position: relative; z-index: 20; box-sizing: border-box; overflow-anchor: none;';
  const FLOATING_HOST_CSS = 'all: initial;';

  let hostEl: HTMLDivElement | null = null;
  let reactRoot: Root | null = null;
  let currentUrl = '';
  let lastCheckedHref = '';
  let currentVideoKey: string | null = null;
  let currentPlatform: Platform | null = null;
  let openSignal = 0;
  let toggleSignal = 0;
  let fallbackTimerId: number | null = null;
  let contextInvalidated = false;

  let desiredPlacement: CardDisplayMode = 'floating';
  let hasExplicitPlacement = false;
  let latestBilibiliAnchor: ResolvedBilibiliAnchor | null = null;
  let inlineAnchorAvailable = false;
  let inlineAnchorPending = false;
  let anchorWatcher: BoundedAnchorWatcherHandle | null = null;
  let navigationCleanup: (() => void) | null = null;

  function isExtensionContextAlive(): boolean {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function stopHostShortcutLeak(e: Event): void {
    // Stop keyboard events inside our Shadow DOM from escaping to YouTube/Bilibili global hotkey handlers
    // (Space, f, k, j, l, m, /, 0-9, arrow keys, c, t, etc.) AFTER React inside mountEl has handled them!
    e.stopPropagation();
  }

  function applyFloatingHostStyles(el: HTMLDivElement): void {
    if (el.style.cssText !== FLOATING_HOST_CSS) {
      el.style.cssText = FLOATING_HOST_CSS;
    }
  }

  function applyInlineHostStyles(el: HTMLDivElement): void {
    if (el.style.cssText !== INLINE_HOST_CSS) {
      el.style.cssText = INLINE_HOST_CSS;
    }
  }

  function placeHostFloating(): void {
    if (!hostEl) return;
    applyFloatingHostStyles(hostEl);
    if (hostEl.parentElement !== document.documentElement) {
      document.documentElement.appendChild(hostEl);
    }
  }

  function isAnchorConnected(anchor: ResolvedBilibiliAnchor | null): anchor is ResolvedBilibiliAnchor {
    if (!anchor) return false;
    const parent = anchor.parent as unknown as Node;
    if (!document.contains(parent)) return false;
    if (anchor.referenceNode) {
      const ref = anchor.referenceNode as unknown as Node;
      if (ref.parentNode !== parent) return false;
    }
    return true;
  }

  function placeHostAtAnchor(anchor: ResolvedBilibiliAnchor): boolean {
    if (!hostEl || !isAnchorConnected(anchor)) return false;
    applyInlineHostStyles(hostEl);
    if (!isHostAlreadyAtAnchor(hostEl, anchor)) {
      const parent = anchor.parent as unknown as HTMLElement;
      const refNode = (anchor.referenceNode as unknown as Node | null) ?? null;
      parent.insertBefore(hostEl, refNode);
    }
    return true;
  }

  const hostPlacement: HostPlacementController = {
    attachInline: () => {
      desiredPlacement = 'inline';
      hasExplicitPlacement = true;
      if (currentPlatform !== 'bilibili') {
        placeHostFloating();
        return false;
      }
      // Never inject into Bilibili's right sidebar before Vue hydration settles!
      const canResolveFresh =
        document.readyState === 'complete' &&
        (isBilibiliSidebarHydrated(document) || !inlineAnchorPending);
      const fresh = canResolveFresh ? resolveBilibiliSidebarAnchor(document, hostEl) : null;
      const target = isAnchorConnected(fresh)
        ? fresh
        : isAnchorConnected(latestBilibiliAnchor)
          ? latestBilibiliAnchor
          : null;
      if (target && placeHostAtAnchor(target)) {
        latestBilibiliAnchor = target;
        if (!inlineAnchorAvailable) {
          inlineAnchorAvailable = true;
          inlineAnchorPending = false;
          renderOverlay();
        }
        return true;
      }
      // No hydrated sidebar anchor available yet -> stay safely on documentElement
      placeHostFloating();
      return false;
    },
    attachFloating: () => {
      desiredPlacement = 'floating';
      hasExplicitPlacement = true;
      placeHostFloating();
    },
    scrollIntoView: () => {
      if (!hostEl || desiredPlacement !== 'inline' || !document.contains(hostEl)) return;
      try {
        const rect = hostEl.getBoundingClientRect();
        const outOfView = rect.top < 64 || rect.top > window.innerHeight - 120;
        if (outOfView) {
          hostEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      } catch {
        // ignore
      }
    },
    hasInlineAnchor: () => {
      if (currentPlatform !== 'bilibili') return false;
      if (isAnchorConnected(latestBilibiliAnchor)) return true;
      if (document.readyState === 'complete' && isBilibiliSidebarHydrated(document)) {
        const fresh = resolveBilibiliSidebarAnchor(document, hostEl);
        if (fresh) {
          latestBilibiliAnchor = fresh;
          return true;
        }
      }
      return false;
    },
  };

  function ensureMountedRoot(): Root {
    if (hostEl && reactRoot) {
      // If host page SPA tore down the old sidebar container containing hostEl, rescue hostEl without unmounting React!
      if (!document.contains(hostEl)) {
        placeHostFloating();
      }
      return reactRoot;
    }

    const existing = document.getElementById(HOST_ID) as HTMLDivElement | null;
    if (existing) {
      existing.remove();
    }

    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    applyFloatingHostStyles(hostEl);
    document.documentElement.appendChild(hostEl);

    const shadow = hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = overlayCss;
    shadow.appendChild(styleEl);

    // Outer event-isolation wrapper sits ABOVE mountEl so React handles events on mountEl first,
    // then events are stopped before crossing the Shadow DOM boundary to host page listeners.
    const isolationWrapper = document.createElement('div');
    isolationWrapper.addEventListener('keydown', stopHostShortcutLeak);
    isolationWrapper.addEventListener('keyup', stopHostShortcutLeak);
    isolationWrapper.addEventListener('keypress', stopHostShortcutLeak);
    shadow.appendChild(isolationWrapper);

    const mountEl = document.createElement('div');
    isolationWrapper.appendChild(mountEl);

    reactRoot = createRoot(mountEl);
    return reactRoot;
  }

  function stopAnchorWatcher(): void {
    if (anchorWatcher) {
      anchorWatcher.stop();
      anchorWatcher = null;
    }
  }

  function startBilibiliAnchorDiscovery(): void {
    stopAnchorWatcher();
    latestBilibiliAnchor = null;

    if (currentPlatform !== 'bilibili') {
      inlineAnchorAvailable = false;
      inlineAnchorPending = false;
      placeHostFloating();
      return;
    }

    // Keep hostEl outside Vue's #app subtree while Bilibili hydrates/updates the new route!
    inlineAnchorAvailable = false;
    inlineAnchorPending = true;
    placeHostFloating();

    anchorWatcher = createBoundedBilibiliAnchorWatcher({
      doc: document,
      hostEl,
      timeoutMs: 9000,
      settleDelayMs: 350,
      fallbackHydrationWaitMs: 1800,
      onAnchor: (anchor) => {
        if (contextInvalidated || currentPlatform !== 'bilibili') return;
        latestBilibiliAnchor = anchor;
        const nextAvailable = Boolean(anchor);

        if (desiredPlacement === 'inline' && anchor) {
          placeHostAtAnchor(anchor);
        } else if (!anchor && desiredPlacement === 'inline') {
          placeHostFloating();
        }

        const changed = nextAvailable !== inlineAnchorAvailable || inlineAnchorPending;
        inlineAnchorAvailable = nextAvailable;
        inlineAnchorPending = false;
        if (changed) {
          renderOverlay();
        }
      },
      onSettled: (foundAnchor) => {
        if (contextInvalidated || currentPlatform !== 'bilibili') return;
        if (!foundAnchor && inlineAnchorPending) {
          inlineAnchorPending = false;
          renderOverlay();
        }
      },
    });
  }

  function unmountOverlay(): void {
    stopAnchorWatcher();
    latestBilibiliAnchor = null;
    inlineAnchorAvailable = false;
    inlineAnchorPending = false;
    if (reactRoot) {
      try {
        reactRoot.unmount();
      } catch {
        // ignore
      }
      reactRoot = null;
    }
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
    }
  }

  function renderOverlay(): void {
    if (!currentVideoKey) {
      unmountOverlay();
      return;
    }
    const root = ensureMountedRoot();
    root.render(
      React.createElement(OverlayApp, {
        videoUrl: currentUrl,
        videoIdentityKey: currentVideoKey,
        openSignal,
        toggleSignal,
        inlineAnchorAvailable,
        inlineAnchorPending,
        hostPlacement,
      })
    );
  }

  function teardown(): void {
    contextInvalidated = true;
    stopAnchorWatcher();
    if (fallbackTimerId !== null) {
      window.clearInterval(fallbackTimerId);
      fallbackTimerId = null;
    }
    navigationCleanup?.();
    navigationCleanup = null;
    window.removeEventListener('yt-navigate-finish', handleNavigationEvent);
    window.removeEventListener('popstate', handleNavigationEvent);
    window.removeEventListener('hashchange', handleNavigationEvent);
    unmountOverlay();
  }

  function syncRoute(force = false): void {
    if (contextInvalidated || !isExtensionContextAlive()) {
      teardown();
      return;
    }

    const href = window.location.href;
    if (!force && href === lastCheckedHref) {
      return;
    }
    lastCheckedHref = href;

    const supported = isSupportedVideoUrl(href);
    const parsed = supported ? parseVideoUrl(href) : null;
    const nextVideoKey = parsed ? `${parsed.platform}:${parsed.videoId}` : null;

    if (!nextVideoKey || !parsed) {
      if (currentVideoKey !== null) {
        currentVideoKey = null;
        currentPlatform = null;
        currentUrl = '';
        void notifyVideoNavigated(null);
      }
      unmountOverlay();
      return;
    }

    // Only update/re-render when the actual video identity changed (ignore &t=120 query tweaks!)
    if (nextVideoKey === currentVideoKey) {
      return;
    }

    currentVideoKey = nextVideoKey;
    currentPlatform = parsed.platform;
    currentUrl = href;
    if (!hasExplicitPlacement) {
      desiredPlacement = parsed.platform === 'bilibili' ? 'inline' : 'floating';
    } else if (parsed.platform !== 'bilibili') {
      desiredPlacement = 'floating';
    }

    ensureMountedRoot();
    startBilibiliAnchorDiscovery();
    renderOverlay();
  }

  function handleNavigationEvent(): void {
    window.setTimeout(() => syncRoute(true), 120);
  }

  chrome.runtime.onMessage.addListener((rawMessage: ContentScriptCommand, _sender, sendResponse) => {
    if (!rawMessage || typeof rawMessage !== 'object') return false;

    if (rawMessage.type === 'URL_CHANGED') {
      window.setTimeout(() => syncRoute(true), 80);
      return false;
    }

    if (rawMessage.type === 'TOGGLE_FLOATING_CARD' || rawMessage.type === 'OPEN_FLOATING_CARD') {
      syncRoute(true);
      if (!currentVideoKey) {
        sendResponse({ ok: false });
        return false;
      }
      if (rawMessage.type === 'TOGGLE_FLOATING_CARD') {
        toggleSignal += 1;
      } else {
        openSignal += 1;
      }
      renderOverlay();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  window.addEventListener('yt-navigate-finish', handleNavigationEvent);
  window.addEventListener('popstate', handleNavigationEvent);
  window.addEventListener('hashchange', handleNavigationEvent);

  // Use Chrome's Navigation API when available for zero-poll SPA detection
  const navApi = (
    window as unknown as {
      navigation?: EventTarget;
    }
  ).navigation;
  if (navApi && typeof navApi.addEventListener === 'function') {
    navApi.addEventListener('navigatesuccess', handleNavigationEvent);
    navigationCleanup = () => {
      navApi.removeEventListener('navigatesuccess', handleNavigationEvent);
    };
  }

  // Ultra-lightweight O(1) href comparison fallback only when tab is visible
  // (primary SPA detection is event-driven via chrome.tabs.onUpdated & Navigation API;
  // ZERO document.body MutationObserver!)
  fallbackTimerId = window.setInterval(() => {
    if (document.hidden) return;
    if (window.location.href !== lastCheckedHref) {
      syncRoute();
    }
  }, 2000);

  // Initial route check
  syncRoute(true);
}
