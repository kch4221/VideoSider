import { parseVideoUrl } from '../shared/transcript';
import { buildCanonicalVideoUrl } from '../shared/videoResolver';
import type { VideoInfo } from '../shared/types';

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

export function getPlaybackTimeFromDom(): {
  ok: boolean;
  currentTime: number;
  duration: number;
  paused: boolean;
} {
  const video = findActiveVideoElement();
  return {
    ok: Boolean(video),
    currentTime: video && Number.isFinite(video.currentTime) ? video.currentTime : 0,
    duration: video && Number.isFinite(video.duration) ? video.duration : 0,
    paused: video ? Boolean(video.paused) : true,
  };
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
