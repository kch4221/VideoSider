import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import overlayCss from '../overlay/index.css?inline';
import { OverlayApp } from '../overlay/OverlayApp';
import { notifyVideoNavigated } from '../overlay/api';
import { isSupportedVideoUrl } from '../shared/floatingCard';
import type { ContentScriptCommand } from '../shared/messages';
import { parseVideoUrl } from '../shared/transcript';

// Prevent double-mounting if content script is programmatically injected on an existing tab
const GLOBAL_FLAG = '__VIDEOSIDER_CONTENT_MOUNTED__';
const win = window as unknown as Record<string, unknown>;

if (!win[GLOBAL_FLAG]) {
  win[GLOBAL_FLAG] = true;

  const HOST_ID = 'videosider-overlay-host';

  let hostEl: HTMLDivElement | null = null;
  let reactRoot: Root | null = null;
  let currentUrl = '';
  let currentVideoKey: string | null = null;
  let openSignal = 0;
  let toggleSignal = 0;
  let pollTimerId: number | null = null;
  let contextInvalidated = false;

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

  function ensureMountedRoot(): Root {
    if (hostEl && document.contains(hostEl) && reactRoot) {
      return reactRoot;
    }

    const existing = document.getElementById(HOST_ID) as HTMLDivElement | null;
    if (existing) {
      existing.remove();
    }

    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.style.all = 'initial';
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

  function unmountOverlay(): void {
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
      })
    );
  }

  function teardown(): void {
    contextInvalidated = true;
    if (pollTimerId !== null) {
      window.clearInterval(pollTimerId);
      pollTimerId = null;
    }
    window.removeEventListener('yt-navigate-finish', handleNavigationEvent);
    window.removeEventListener('popstate', handleNavigationEvent);
    window.removeEventListener('hashchange', handleNavigationEvent);
    unmountOverlay();
  }

  function syncRoute(): void {
    if (contextInvalidated || !isExtensionContextAlive()) {
      teardown();
      return;
    }

    const href = window.location.href;
    const supported = isSupportedVideoUrl(href);
    const parsed = supported ? parseVideoUrl(href) : null;
    const nextVideoKey = parsed ? `${parsed.platform}:${parsed.videoId}` : null;

    if (!nextVideoKey) {
      if (currentVideoKey !== null) {
        currentVideoKey = null;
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
    currentUrl = href;
    renderOverlay();
  }

  function handleNavigationEvent(): void {
    window.setTimeout(syncRoute, 200);
  }

  chrome.runtime.onMessage.addListener((rawMessage: ContentScriptCommand, _sender, sendResponse) => {
    if (!rawMessage || typeof rawMessage !== 'object') return false;

    if (rawMessage.type === 'TOGGLE_FLOATING_CARD' || rawMessage.type === 'OPEN_FLOATING_CARD') {
      syncRoute();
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

  // Lightweight URL watcher catches History.pushState (Bilibili SPA video switches, multi-P ?p=2)
  // NEVER touches or cancels anything on visibilitychange / focus / blur!
  pollTimerId = window.setInterval(() => {
    if (document.hidden) return;
    syncRoute();
  }, 800);

  // Initial route check
  syncRoute();
}
