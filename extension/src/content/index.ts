import { parseVideoUrl } from '../shared/transcript';
import { buildCanonicalVideoUrl } from '../shared/videoResolver';
import type { VideoInfo } from '../shared/types';

function findActiveVideoElement(): HTMLVideoElement | null {
  // Direct query first
  const videos = Array.from(document.querySelectorAll('video')) as HTMLVideoElement[];
  const visible = videos.find((v) => v.offsetWidth > 0 && v.offsetHeight > 0 && v.readyState >= 1);
  if (visible) return visible;
  if (videos.length > 0) return videos[0];

  // Bilibili sometimes uses bwp-video or shadow roots
  const bwp = document.querySelector('bwp-video') as (HTMLElement & { currentTime?: number; duration?: number; paused?: boolean; play?: () => Promise<void> }) | null;
  if (bwp && typeof bwp.currentTime === 'number') {
    return bwp as unknown as HTMLVideoElement;
  }

  // Shallow shadow DOM walk for player containers
  const hosts = document.querySelectorAll('.bpx-player-video-wrap, #bilibili-player, ytd-player');
  for (const host of hosts) {
    if (host.shadowRoot) {
      const inner = host.shadowRoot.querySelector('video');
      if (inner) return inner;
    }
  }
  return null;
}

function cleanPageTitle(rawTitle: string, platform: 'youtube' | 'bilibili'): string {
  let title = rawTitle.trim();
  if (platform === 'youtube') {
    title = title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/i, '').trim();
  } else {
    title = title.replace(/_哔哩哔哩_bilibili$/i, '').replace(/\s*-\s*哔哩哔哩$/i, '').trim();
  }
  return title;
}

function extractVideoInfoFromDom(): VideoInfo | null {
  const parsed = parseVideoUrl(window.location.href);
  if (!parsed) return null;

  let title = '';
  let author = '';
  let totalPages: number | undefined;

  if (parsed.platform === 'youtube') {
    const titleEl =
      document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
      document.querySelector('ytd-watch-metadata h1') ||
      document.querySelector('ytd-reel-video-renderer[is-active] h2.title');
    title = titleEl?.textContent?.trim() || cleanPageTitle(document.title, 'youtube');

    const authorEl =
      document.querySelector('ytd-watch-metadata ytd-channel-name a') ||
      document.querySelector('#owner #channel-name a') ||
      document.querySelector('ytd-reel-video-renderer[is-active] ytd-channel-name a');
    author = authorEl?.textContent?.trim() || '';
  } else {
    const titleEl =
      document.querySelector('h1.video-title') ||
      document.querySelector('.video-info-title-inner h1') ||
      document.querySelector('.mediainfo_mediaTitle__Zyiqh') ||
      document.querySelector('h1');
    title = titleEl?.textContent?.trim() || cleanPageTitle(document.title, 'bilibili');

    const authorEl =
      document.querySelector('.up-info-container .up-name') ||
      document.querySelector('a.up-name') ||
      document.querySelector('.membersinfo-upcard .staff-name');
    author = authorEl?.textContent?.trim() || '';

    const partItems = document.querySelectorAll('.video-pod__list .pod-item, .list-box li');
    if (partItems.length > 1) {
      totalPages = partItems.length;
    }
  }

  const videoEl = findActiveVideoElement();
  const duration =
    videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0
      ? videoEl.duration
      : undefined;

  return {
    platform: parsed.platform,
    videoId: parsed.videoId,
    rawId: parsed.rawId,
    bvid: parsed.bvid,
    aid: parsed.aid,
    page: parsed.page,
    totalPages,
    title: title || parsed.rawId,
    author,
    url: buildCanonicalVideoUrl(parsed),
    duration,
  };
}

function seekVideo(seconds: number): boolean {
  const video = findActiveVideoElement();
  if (!video) return false;
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  try {
    video.currentTime = clamped;
    if (video.paused && typeof video.play === 'function') {
      void video.play().catch(() => {
        // Autoplay policy may block unmuted play; currentTime is still updated
      });
    }
    showFloatingToast(`已跳转至 ${formatSecondsBrief(clamped)}`);
    return true;
  } catch {
    return false;
  }
}

function formatSecondsBrief(sec: number): string {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

// ---------------------------------------------------------------------------
// Shadow DOM Floating Quick-Launch Button + Non-Intrusive Toast
// ---------------------------------------------------------------------------

const ROOT_ID = 'videosider-floating-root';
let toastTimer: number | null = null;
let shadowRootRef: ShadowRoot | null = null;
let launcherHiddenByUser = false;

function ensureFloatingRoot(): ShadowRoot {
  if (shadowRootRef && document.getElementById(ROOT_ID)) {
    return shadowRootRef;
  }

  let host = document.getElementById(ROOT_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = ROOT_ID;
    host.style.all = 'initial';
    document.documentElement.appendChild(host);
  }

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadowRootRef = shadow;

  shadow.innerHTML = `
    <style>
      :host {
        position: fixed;
        right: 18px;
        bottom: 92px;
        z-index: 2147483640;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif;
      }
      .vs-wrap {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }
      .vs-toast {
        max-width: 260px;
        padding: 9px 12px;
        border-radius: 10px;
        background: rgba(15, 23, 42, 0.94);
        color: #f8fafc;
        font-size: 12px;
        line-height: 1.45;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28);
        border: 1px solid rgba(148, 163, 184, 0.22);
        opacity: 0;
        transform: translateY(6px);
        pointer-events: none;
        transition: opacity 0.18s ease, transform 0.18s ease;
      }
      .vs-toast.visible {
        opacity: 1;
        transform: translateY(0);
        pointer-events: auto;
      }
      .vs-pill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 40px;
        padding: 0 14px 0 11px;
        border: 1px solid rgba(255, 255, 255, 0.22);
        border-radius: 999px;
        background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%);
        color: #ffffff;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 8px 24px rgba(79, 70, 229, 0.36);
        transition: transform 0.16s ease, box-shadow 0.16s ease, filter 0.16s ease;
        user-select: none;
      }
      .vs-pill:hover {
        transform: translateY(-1px) scale(1.02);
        box-shadow: 0 12px 28px rgba(79, 70, 229, 0.45);
        filter: brightness(1.05);
      }
      .vs-pill:active {
        transform: translateY(0) scale(0.98);
      }
      .vs-row {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .vs-close {
        width: 22px;
        height: 22px;
        border-radius: 999px;
        border: none;
        background: rgba(15, 23, 42, 0.65);
        color: #e2e8f0;
        font-size: 13px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s ease, background 0.15s ease;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .vs-row:hover .vs-close {
        opacity: 1;
      }
      .vs-close:hover {
        background: rgba(15, 23, 42, 0.9);
      }
      .vs-icon {
        width: 18px;
        height: 18px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
    </style>
    <div class="vs-wrap">
      <div class="vs-toast" id="vs-toast" role="status"></div>
      <div class="vs-row" id="vs-launcher-row">
        <button class="vs-close" id="vs-close-btn" title="本次浏览隐藏快捷按钮" aria-label="隐藏按钮">×</button>
        <button class="vs-pill" id="vs-open-btn" title="打开 VideoSider AI 视频总结侧边栏">
          <span class="vs-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
              <path d="M8 6.5v11l9.5-5.5L8 6.5z" fill="#ffffff"/>
              <path d="M18.5 3.5l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1z" fill="#fde68a"/>
            </svg>
          </span>
          <span>VideoSider</span>
        </button>
      </div>
    </div>
  `;

  const openBtn = shadow.getElementById('vs-open-btn');
  const closeBtn = shadow.getElementById('vs-close-btn');

  openBtn?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }, (resp?: { ok?: boolean; needsToolbarClick?: boolean }) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        showFloatingToast('受 Chrome 安全限制，请点击浏览器右上角 VideoSider 图标打开侧边栏', 4200);
      }
    });
  });

  closeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    launcherHiddenByUser = true;
    updateFloatingButtonVisibility(false);
  });

  return shadow;
}

function showFloatingToast(message: string, durationMs = 2400): void {
  const shadow = ensureFloatingRoot();
  const toast = shadow.getElementById('vs-toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toast.classList.remove('visible');
    toastTimer = null;
  }, durationMs);
}

function updateFloatingButtonVisibility(isVideoPage: boolean): void {
  if (!isVideoPage) {
    const existing = document.getElementById(ROOT_ID);
    if (existing) {
      const row = existing.shadowRoot?.getElementById('vs-launcher-row');
      if (row) row.style.display = 'none';
    }
    return;
  }
  if (launcherHiddenByUser) return;
  const shadow = ensureFloatingRoot();
  const row = shadow.getElementById('vs-launcher-row');
  if (row) row.style.display = 'flex';
}

// ---------------------------------------------------------------------------
// SPA Navigation Watcher & Message Listener
// ---------------------------------------------------------------------------

let lastReportedSignature = '';
let pollTimerId: number | null = null;
let contextInvalidated = false;

function isExtensionContextAlive(): boolean {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function teardownContentWatchers(): void {
  contextInvalidated = true;
  if (pollTimerId !== null) {
    window.clearInterval(pollTimerId);
    pollTimerId = null;
  }
  window.removeEventListener('yt-navigate-finish', handleNavigationEvent);
  window.removeEventListener('popstate', handleNavigationEvent);
  window.removeEventListener('hashchange', handleNavigationEvent);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
}

function checkAndNotifyVideoChange(force = false): void {
  if (contextInvalidated || !isExtensionContextAlive()) {
    teardownContentWatchers();
    return;
  }

  const info = extractVideoInfoFromDom();
  updateFloatingButtonVisibility(Boolean(info));

  const sig = info ? `${info.platform}|${info.videoId}` : 'NONE';
  if (!force && sig === lastReportedSignature) return;
  lastReportedSignature = sig;

  try {
    chrome.runtime.sendMessage({ type: 'VIDEO_CHANGED', video: info }).catch(() => {
      if (!isExtensionContextAlive()) {
        teardownContentWatchers();
      }
    });
  } catch {
    teardownContentWatchers();
  }
}

function handleNavigationEvent(): void {
  window.setTimeout(() => checkAndNotifyVideoChange(true), 250);
}

function handleVisibilityChange(): void {
  if (!document.hidden) {
    checkAndNotifyVideoChange(false);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'GET_VIDEO_INFO') {
    const info = extractVideoInfoFromDom();
    updateFloatingButtonVisibility(Boolean(info));
    sendResponse({ ok: true, video: info });
    return false;
  }

  if (message.type === 'GET_PLAYBACK_TIME') {
    const video = findActiveVideoElement();
    sendResponse({
      ok: Boolean(video),
      currentTime: video && Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: video && Number.isFinite(video.duration) ? video.duration : 0,
      paused: video ? Boolean(video.paused) : true,
    });
    return false;
  }

  if (message.type === 'SEEK_VIDEO') {
    const ok = seekVideo(Number(message.seconds ?? 0));
    sendResponse({ ok });
    return false;
  }

  return false;
});

// Listen to YouTube SPA navigation & standard browser navigation events
window.addEventListener('yt-navigate-finish', handleNavigationEvent);
window.addEventListener('popstate', handleNavigationEvent);
window.addEventListener('hashchange', handleNavigationEvent);
document.addEventListener('visibilitychange', handleVisibilityChange);

// Lightweight polling catches History.pushState (Bilibili multi-P ?p=2, YouTube title hydration)
pollTimerId = window.setInterval(() => {
  if (document.hidden) return;
  checkAndNotifyVideoChange(false);
}, 1000);

// Initial check
checkAndNotifyVideoChange(true);
