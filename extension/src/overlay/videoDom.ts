import {
  DEFAULT_TOP_COMMENTS_LIMIT,
  normalizeHotComments,
  parseYouTubeLikeCount,
  sanitizeVideoDescription,
  type HotCommentItem,
} from '../shared/danmaku';
import {
  captureVideoFrameWithFallback,
  type CapturedFrameResult,
  type VideoLikeElement,
} from '../shared/frameCapture';
import { parseVideoUrl } from '../shared/transcript';
import { buildCanonicalVideoUrl } from '../shared/videoResolver';
import type { VideoInfo } from '../shared/types';
import { captureVisibleTabFrame } from './api';

export interface VideoPlaybackState {
  hasVideo: boolean;
  currentTime: number;
  duration: number;
  paused: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
}

export function findActiveVideoElement(): HTMLVideoElement | null {
  const videos = Array.from(document.querySelectorAll('video')) as HTMLVideoElement[];
  const visible = videos.find((v) => v.offsetWidth > 0 && v.offsetHeight > 0 && v.readyState >= 1);
  if (visible) return visible;
  if (videos.length > 0) return videos[0];

  const bwp = document.querySelector('bwp-video') as
    | (HTMLElement & {
        currentTime?: number;
        duration?: number;
        paused?: boolean;
        play?: () => Promise<void>;
      })
    | null;
  if (bwp && typeof bwp.currentTime === 'number') {
    return bwp as unknown as HTMLVideoElement;
  }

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
    title = title
      .replace(/^\(\d+\)\s*/, '')
      .replace(/\s*-\s*YouTube$/i, '')
      .trim();
  } else {
    title = title
      .replace(/_哔哩哔哩_bilibili$/i, '')
      .replace(/\s*-\s*哔哩哔哩$/i, '')
      .trim();
  }
  return title;
}

export function extractVideoInfoFromDom(): VideoInfo | null {
  const parsed = parseVideoUrl(window.location.href);
  if (!parsed) return null;

  let title = '';
  let author = '';
  let description = '';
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

    const descEl =
      document.querySelector('ytd-watch-metadata #description-inline-expander yt-attributed-string') ||
      document.querySelector('#description-inline-expander') ||
      document.querySelector('ytd-text-inline-expander #snippet-text');
    const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    description = sanitizeVideoDescription(descEl?.textContent || metaDesc);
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

    const descEl =
      document.querySelector('.basic-desc-info .desc-info-text') ||
      document.querySelector('#v_desc .desc-info-text') ||
      document.querySelector('.video-desc-container .desc-info-text') ||
      document.querySelector('.desc-info-text');
    description = sanitizeVideoDescription(descEl?.textContent || '');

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
    ...(description ? { description } : {}),
    url: buildCanonicalVideoUrl(parsed),
    duration,
  };
}

/**
 * Opportunistically collect already-rendered YouTube comments from the page DOM.
 * Never scrolls, fetches, or blocks if the comment section has not loaded yet.
 */
export function extractYouTubeDomComments(
  doc: Document = document,
  limit = DEFAULT_TOP_COMMENTS_LIMIT
): HotCommentItem[] {
  try {
    const nodes = Array.from(
      doc.querySelectorAll('ytd-comment-thread-renderer, ytd-comment-view-model')
    );
    if (nodes.length === 0) return [];
    const collected: HotCommentItem[] = [];
    for (const node of nodes.slice(0, Math.max(limit * 3, 24))) {
      const textEl = node.querySelector('#content-text, .yt-core-attributed-string');
      const text = textEl?.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (!text) continue;
      const likeEl = node.querySelector('#vote-count-middle, #vote-count-left');
      const likes = parseYouTubeLikeCount(likeEl?.textContent || '');
      const authorEl = node.querySelector('#author-text, a#author-text span');
      const author = authorEl?.textContent?.trim() || undefined;
      collected.push({ text, likes, author });
    }
    return normalizeHotComments(collected, limit);
  } catch {
    return [];
  }
}

export function readVideoPlaybackState(video: HTMLVideoElement | null): VideoPlaybackState {
  if (!video) {
    return {
      hasVideo: false,
      currentTime: 0,
      duration: 0,
      paused: true,
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
    };
  }
  return {
    hasVideo: true,
    currentTime: Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime : 0,
    duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0,
    paused: Boolean(video.paused),
    readyState: typeof video.readyState === 'number' ? video.readyState : 0,
    videoWidth: typeof video.videoWidth === 'number' ? video.videoWidth : 0,
    videoHeight: typeof video.videoHeight === 'number' ? video.videoHeight : 0,
  };
}

export function getPlaybackTimeFromDom(): {
  ok: boolean;
  currentTime: number;
  duration: number;
  paused: boolean;
} {
  const state = readVideoPlaybackState(findActiveVideoElement());
  return {
    ok: state.hasVideo,
    currentTime: state.currentTime,
    duration: state.duration,
    paused: state.paused,
  };
}

export function pauseVideoInDom(): boolean {
  const video = findActiveVideoElement();
  if (!video || video.paused) return false;
  try {
    if (typeof video.pause === 'function') {
      video.pause();
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export interface VideoPlaybackSubscriptionCallbacks {
  onUpdate: (state: VideoPlaybackState) => void;
  onPause?: (state: VideoPlaybackState, video: HTMLVideoElement) => void;
  onPlay?: (state: VideoPlaybackState, video: HTMLVideoElement) => void;
  onSeeked?: (state: VideoPlaybackState, video: HTMLVideoElement) => void;
  onEnded?: (state: VideoPlaybackState, video: HTMLVideoElement) => void;
}

export interface VideoPlaybackSubscriptionOptions {
  /** Minimum interval (ms) between periodic timeupdate emissions (default 1000ms = 1 Hz) */
  throttleMs?: number;
  /** Interval (ms) to check for SPA `<video>` element swaps (default 1500ms) */
  rebindIntervalMs?: number;
  /** Optional video resolver override for unit tests */
  resolveVideo?: () => HTMLVideoElement | null;
}

export function hasPlaybackStateChanged(
  prev: VideoPlaybackState | null,
  next: VideoPlaybackState
): boolean {
  if (!prev) return true;
  return (
    prev.hasVideo !== next.hasVideo ||
    Math.floor(prev.currentTime) !== Math.floor(next.currentTime) ||
    Math.floor(prev.duration) !== Math.floor(next.duration) ||
    prev.paused !== next.paused ||
    prev.readyState !== next.readyState
  );
}

/**
 * Subscribe to live playback state on YouTube/Bilibili, cleanly surviving SPA `<video>` swaps
 * while deduplicating `timeupdate` notifications to whole-second (<= 1 Hz) updates so React
 * never re-renders 4–6x/sec during normal playback.
 */
export function subscribeToVideoPlayback(
  callbacks: VideoPlaybackSubscriptionCallbacks,
  options?: VideoPlaybackSubscriptionOptions
): () => void {
  const throttleMs = options?.throttleMs ?? 1000;
  const rebindIntervalMs = options?.rebindIntervalMs ?? 1500;
  const resolveVideo = options?.resolveVideo ?? findActiveVideoElement;
  let disposed = false;
  let boundVideo: HTMLVideoElement | null = null;
  let lastEmitTs = 0;
  let lastEmittedState: VideoPlaybackState | null = null;

  const emit = (force: boolean) => {
    if (disposed) return;
    if (!force && typeof document !== 'undefined' && document.hidden) return;
    const now = Date.now();
    if (!force && now - lastEmitTs < throttleMs) return;
    const nextState = readVideoPlaybackState(boundVideo);
    if (!force && !hasPlaybackStateChanged(lastEmittedState, nextState)) {
      return;
    }
    lastEmitTs = now;
    lastEmittedState = nextState;
    callbacks.onUpdate(nextState);
  };

  const handleTimeUpdate = () => emit(false);
  const handleLoaded = () => emit(true);
  const handlePause = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    lastEmittedState = st;
    callbacks.onUpdate(st);
    callbacks.onPause?.(st, boundVideo);
  };
  const handlePlay = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    lastEmittedState = st;
    callbacks.onUpdate(st);
    callbacks.onPlay?.(st, boundVideo);
  };
  const handleSeeked = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    lastEmittedState = st;
    callbacks.onUpdate(st);
    callbacks.onSeeked?.(st, boundVideo);
  };
  const handleEnded = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    lastEmittedState = st;
    callbacks.onUpdate(st);
    callbacks.onEnded?.(st, boundVideo);
  };

  const detach = () => {
    if (!boundVideo) return;
    boundVideo.removeEventListener('timeupdate', handleTimeUpdate);
    boundVideo.removeEventListener('pause', handlePause);
    boundVideo.removeEventListener('play', handlePlay);
    boundVideo.removeEventListener('seeked', handleSeeked);
    boundVideo.removeEventListener('ended', handleEnded);
    boundVideo.removeEventListener('loadeddata', handleLoaded);
    boundVideo.removeEventListener('loadedmetadata', handleLoaded);
    boundVideo = null;
  };

  const rebindIfNeeded = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const active = resolveVideo();
    if (active === boundVideo) {
      return;
    }
    detach();
    boundVideo = active;
    if (boundVideo) {
      boundVideo.addEventListener('timeupdate', handleTimeUpdate);
      boundVideo.addEventListener('pause', handlePause);
      boundVideo.addEventListener('play', handlePlay);
      boundVideo.addEventListener('seeked', handleSeeked);
      boundVideo.addEventListener('ended', handleEnded);
      boundVideo.addEventListener('loadeddata', handleLoaded);
      boundVideo.addEventListener('loadedmetadata', handleLoaded);
    }
    emit(true);
  };

  rebindIfNeeded();
  const pollTimer = setInterval(rebindIfNeeded, Math.max(800, rebindIntervalMs));

  return () => {
    disposed = true;
    clearInterval(pollTimer);
    detach();
  };
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode captured tab screenshot'));
    img.src = dataUrl;
  });
}

/**
 * Capture the current video frame via offscreen Canvas (fast path),
 * automatically falling back to background `captureVisibleTab` + bounding-rect crop
 * if the canvas is tainted (`SecurityError`) or yields empty dimensions.
 */
export async function captureCurrentVideoFrame(
  video?: HTMLVideoElement | null
): Promise<CapturedFrameResult | null> {
  const target = video ?? findActiveVideoElement();
  if (!target) return null;

  return captureVideoFrameWithFallback(target as unknown as VideoLikeElement, {
    createCanvas: (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    captureVisibleTab: captureVisibleTabFrame,
    loadImage: loadImageElement,
    devicePixelRatio: window.devicePixelRatio || 1,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });
}

export function seekVideoInDom(seconds: number): boolean {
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
    return true;
  } catch {
    return false;
  }
}
