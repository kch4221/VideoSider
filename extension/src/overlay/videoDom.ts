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
}

/**
 * Subscribe to live playback state on YouTube/Bilibili, cleanly surviving SPA `<video>` swaps
 * while throttling `timeupdate` notifications to avoid unnecessary React re-renders.
 */
export function subscribeToVideoPlayback(
  callbacks: VideoPlaybackSubscriptionCallbacks,
  options?: { throttleMs?: number }
): () => void {
  const throttleMs = options?.throttleMs ?? 500;
  let disposed = false;
  let boundVideo: HTMLVideoElement | null = null;
  let lastEmitTs = 0;

  const emit = (force: boolean) => {
    if (disposed) return;
    const now = Date.now();
    if (!force && now - lastEmitTs < throttleMs) return;
    lastEmitTs = now;
    callbacks.onUpdate(readVideoPlaybackState(boundVideo));
  };

  const handleTimeUpdate = () => emit(false);
  const handleLoaded = () => emit(true);
  const handlePause = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    callbacks.onUpdate(st);
    callbacks.onPause?.(st, boundVideo);
  };
  const handlePlay = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    callbacks.onUpdate(st);
    callbacks.onPlay?.(st, boundVideo);
  };
  const handleSeeked = () => {
    if (disposed || !boundVideo) return;
    const st = readVideoPlaybackState(boundVideo);
    lastEmitTs = Date.now();
    callbacks.onUpdate(st);
    callbacks.onSeeked?.(st, boundVideo);
  };

  const detach = () => {
    if (!boundVideo) return;
    boundVideo.removeEventListener('timeupdate', handleTimeUpdate);
    boundVideo.removeEventListener('pause', handlePause);
    boundVideo.removeEventListener('play', handlePlay);
    boundVideo.removeEventListener('seeked', handleSeeked);
    boundVideo.removeEventListener('loadeddata', handleLoaded);
    boundVideo.removeEventListener('loadedmetadata', handleLoaded);
    boundVideo = null;
  };

  const rebindIfNeeded = () => {
    if (disposed) return;
    const active = findActiveVideoElement();
    if (active === boundVideo) {
      if (boundVideo && !boundVideo.paused) {
        emit(false);
      }
      return;
    }
    detach();
    boundVideo = active;
    if (boundVideo) {
      boundVideo.addEventListener('timeupdate', handleTimeUpdate);
      boundVideo.addEventListener('pause', handlePause);
      boundVideo.addEventListener('play', handlePlay);
      boundVideo.addEventListener('seeked', handleSeeked);
      boundVideo.addEventListener('loadeddata', handleLoaded);
      boundVideo.addEventListener('loadedmetadata', handleLoaded);
    }
    emit(true);
  };

  rebindIfNeeded();
  const pollTimer = window.setInterval(rebindIfNeeded, Math.max(400, throttleMs));

  return () => {
    disposed = true;
    window.clearInterval(pollTimer);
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
