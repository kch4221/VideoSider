import {
  buildYouTubeTimedtextCandidates,
  extractYouTubePlayerResponseFromHtml,
  parseYouTubeCaptionPayload,
  pickPreferredSubtitleTrack,
} from './transcript';
import {
  getTranscriptSourceLabel,
  getVideoKey,
  type CompanionSubtitlesResponse,
  type SubtitleTrack,
  type TranscriptData,
  type TranscriptSegment,
  type VideoInfo,
} from './types';
import { extractVerifiedYouTubePlayerResponse } from './videoResolver';

export interface YouTubeSubtitleDeps {
  readPlayerResponseFromTab?: (tabId: number) => Promise<unknown | null>;
  fetchWatchHtml?: (watchUrl: string) => Promise<string | null>;
  fetchTrackBodyInTab?: (tabId: number, candidateUrls: string[]) => Promise<string | null>;
  fetchTrackBodyDirect?: (url: string) => Promise<string | null>;
  fetchCompanionSubtitles?: (video: VideoInfo) => Promise<CompanionSubtitlesResponse | null>;
  now?: () => number;
}

/**
 * Fetch and parse a YouTube timedtext track URL, preferring page-context MAIN-world fetch
 * (with page origin, cookies, and `pot` query params intact) across json3 -> XML -> srv3 -> vtt,
 * before falling back to direct service-worker fetch.
 */
export async function fetchYouTubeTrackSegmentsWithFallback(
  trackUrl: string,
  options: {
    tabId?: number;
    fetchTrackBodyInTab?: (tabId: number, candidateUrls: string[]) => Promise<string | null>;
    fetchTrackBodyDirect?: (url: string) => Promise<string | null>;
  }
): Promise<TranscriptSegment[]> {
  const candidates = buildYouTubeTimedtextCandidates(trackUrl);

  // 1. Prefer page-context MAIN world fetch so YouTube receives authentic origin/cookies/pot
  if (options.tabId !== undefined && options.fetchTrackBodyInTab) {
    try {
      const pageBody = await options.fetchTrackBodyInTab(options.tabId, candidates);
      if (pageBody) {
        const parsed = parseYouTubeCaptionPayload(pageBody);
        if (parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fall through to direct fetch fallback
    }
  }

  // 2. Fallback to direct fetch across json3 -> original -> srv3 -> vtt
  if (options.fetchTrackBodyDirect) {
    for (const url of candidates) {
      try {
        const body = await options.fetchTrackBodyDirect(url);
        if (!body) continue;
        const parsed = parseYouTubeCaptionPayload(body);
        if (parsed.length > 0) {
          return parsed;
        }
      } catch {
        continue;
      }
    }
  }

  return [];
}

/**
 * Tier 1 (browser page-context YouTube timedtext) -> Tier 1.5 (fast Companion /api/subtitles)
 * YouTube subtitle resolver. Never throws on missing captions — returns a clean hint so
 * the chat UI smoothly offers the STT confirmation card only when no subtitles exist.
 */
export async function fetchYouTubeSubtitlesWithFallback(
  video: VideoInfo,
  deps: YouTubeSubtitleDeps
): Promise<{ transcript?: TranscriptData; hint?: string }> {
  const now = deps.now ?? Date.now;
  let tracks: SubtitleTrack[] = [];

  // Tier 1a: Read live playerResponse from the active YouTube tab (movie_player / ytInitialPlayerResponse)
  if (video.tabId !== undefined && deps.readPlayerResponseFromTab) {
    try {
      const pageResp = await deps.readPlayerResponseFromTab(video.tabId);
      if (pageResp) {
        const verified = extractVerifiedYouTubePlayerResponse(pageResp, video.rawId);
        if (verified && verified.tracks.length > 0) {
          tracks = verified.tracks;
        }
      }
    } catch {
      // Continue to watch HTML fallback
    }
  }

  // Tier 1b: Fetch watch HTML if tab playerResponse was unavailable or stale
  if (tracks.length === 0 && deps.fetchWatchHtml) {
    try {
      const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(video.rawId)}`;
      const html = await deps.fetchWatchHtml(watchUrl);
      if (html) {
        const playerResp = extractYouTubePlayerResponseFromHtml(html);
        if (playerResp) {
          const verified = extractVerifiedYouTubePlayerResponse(playerResp, video.rawId);
          if (verified && verified.tracks.length > 0) {
            tracks = verified.tracks;
          }
        }
      }
    } catch {
      // Continue to Tier 1.5 Companion fallback
    }
  }

  // Tier 1c: Fetch preferred caption track segments (preferring page-context fetch!)
  const preferred = pickPreferredSubtitleTrack(tracks);
  if (preferred) {
    const segments = await fetchYouTubeTrackSegmentsWithFallback(preferred.url, {
      tabId: video.tabId,
      fetchTrackBodyInTab: deps.fetchTrackBodyInTab,
      fetchTrackBodyDirect: deps.fetchTrackBodyDirect,
    });
    if (segments.length > 0) {
      return {
        transcript: {
          videoKey: getVideoKey(video),
          segments,
          source: preferred.source,
          sourceLabel: getTranscriptSourceLabel(preferred.source),
          language: preferred.languageCode,
          tracks,
          activeTrackId: preferred.id,
          fetchedAt: now(),
        },
      };
    }
  }

  // Tier 1.5: Fast Companion subtitle fallback (`POST /api/subtitles` via yt-dlp --skip-download)
  if (deps.fetchCompanionSubtitles) {
    try {
      const companionRes = await deps.fetchCompanionSubtitles(video);
      if (
        companionRes &&
        companionRes.found &&
        Array.isArray(companionRes.segments) &&
        companionRes.segments.length > 0
      ) {
        const isAuto = Boolean(companionRes.is_auto);
        const source = isAuto ? 'youtube-auto' : 'youtube-official';
        const defaultLabel = isAuto
          ? 'YouTube 自动字幕 (Companion)'
          : 'YouTube 字幕 (Companion)';
        return {
          transcript: {
            videoKey: getVideoKey(video),
            segments: companionRes.segments,
            source,
            sourceLabel: companionRes.source_label?.trim() || defaultLabel,
            language: companionRes.language ?? undefined,
            tracks: tracks.length > 0 ? tracks : undefined,
            fetchedAt: now(),
          },
        };
      }
    } catch {
      // Companion unreachable or timed out; fall through smoothly to STT prompt
    }
  }

  return {
    hint:
      tracks.length > 0
        ? 'YouTube 字幕轨道内容为空，建议尝试切换其他语言轨道或使用语音转文字 (STT)。'
        : '该 YouTube 视频未提供官方或自动字幕，可使用语音转文字 (STT) 提取字幕。',
  };
}
