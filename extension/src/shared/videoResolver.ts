import { sanitizeVideoDescription } from './danmaku';
import {
  extractTracksFromYtPlayerResponse,
  type ParsedVideoUrl,
} from './transcript';
import type { SubtitleTrack, VideoInfo } from './types';

function extractBilibiliDescription(data?: {
  desc?: string;
  desc_v2?: Array<{ raw_text?: string }>;
}): string {
  if (!data) return '';
  const direct = sanitizeVideoDescription(data.desc);
  if (direct && direct !== '-') return direct;
  if (Array.isArray(data.desc_v2) && data.desc_v2.length > 0) {
    const joined = data.desc_v2
      .map((item) => (typeof item?.raw_text === 'string' ? item.raw_text : ''))
      .filter(Boolean)
      .join(' ');
    const cleaned = sanitizeVideoDescription(joined);
    if (cleaned && cleaned !== '-') return cleaned;
  }
  return '';
}

export interface BilibiliInitialStateSlice {
  bvid?: string;
  aid?: number | string;
  cid?: number;
  p?: number;
  videoData?: {
    bvid?: string;
    aid?: number | string;
    cid?: number;
    title?: string;
    desc?: string;
    desc_v2?: Array<{ raw_text?: string }>;
    duration?: number;
    owner?: { name?: string };
    pages?: Array<{ cid?: number; page?: number; part?: string; duration?: number }>;
  };
}

export interface VerifiedBilibiliMetadata {
  bvid?: string;
  aid?: string;
  cid?: number;
  title: string;
  author: string;
  description?: string;
  duration?: number;
  totalPages?: number;
}

/**
 * Build a clean, canonical video URL solely from verified parsed identity fields.
 * Guarantees the URL sent to Companion or platform APIs matches the exact videoId.
 */
export function buildCanonicalVideoUrl(
  info: Pick<ParsedVideoUrl, 'platform' | 'rawId' | 'bvid' | 'aid' | 'page'>
): string {
  if (info.platform === 'youtube') {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(info.rawId)}`;
  }

  const page = info.page && info.page > 1 ? info.page : 1;
  if (info.bvid) {
    return page > 1
      ? `https://www.bilibili.com/video/${info.bvid}?p=${page}`
      : `https://www.bilibili.com/video/${info.bvid}`;
  }
  if (info.aid) {
    return page > 1
      ? `https://www.bilibili.com/video/av${info.aid}?p=${page}`
      : `https://www.bilibili.com/video/av${info.aid}`;
  }
  if (/^(?:ep|ss)\d+$/i.test(info.rawId)) {
    return `https://www.bilibili.com/bangumi/play/${info.rawId}`;
  }
  return `https://www.bilibili.com/video/${info.rawId}`;
}

function idsMatchCaseInsensitive(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Extract metadata & CID from Bilibili's `window.__INITIAL_STATE__` ONLY when
 * its bvid/aid strictly matches the current URL's parsed video ID.
 * Returns null whenever `__INITIAL_STATE__` is missing or stale (e.g. after SPA navigation).
 */
export function extractVerifiedBilibiliInitialState(
  initialState: unknown,
  parsed: ParsedVideoUrl
): VerifiedBilibiliMetadata | null {
  if (parsed.platform !== 'bilibili' || !initialState || typeof initialState !== 'object') {
    return null;
  }

  const state = initialState as BilibiliInitialStateSlice;
  const vd = state.videoData;
  const stateBvid = (vd?.bvid || state.bvid || '').trim();
  const stateAidRaw = vd?.aid ?? state.aid;
  const stateAid = stateAidRaw !== undefined && stateAidRaw !== null ? String(stateAidRaw).trim() : '';

  if (parsed.bvid) {
    if (!idsMatchCaseInsensitive(stateBvid, parsed.bvid)) {
      return null;
    }
  } else if (parsed.aid) {
    if (!stateAid || stateAid !== parsed.aid) {
      return null;
    }
  } else {
    // Bangumi ep/ss pages don't use standard videoData bvid/aid matching here
    return null;
  }

  const page = parsed.page ?? 1;
  const pages = Array.isArray(vd?.pages) ? vd.pages : [];
  let cid: number | undefined;
  let pageDuration: number | undefined;

  if (pages.length > 0) {
    const targetPage = pages.find((p) => p?.page === page) ?? (page === 1 ? pages[0] : undefined);
    if (!targetPage?.cid) {
      // Multi-P page not present in stale/incomplete state -> force API lookup
      return null;
    }
    cid = targetPage.cid;
    if (typeof targetPage.duration === 'number' && targetPage.duration > 0) {
      pageDuration = targetPage.duration;
    }
  } else if (page === 1) {
    cid = vd?.cid ?? state.cid;
  } else {
    return null;
  }

  const title = (vd?.title || '').trim();
  if (!title || !cid) {
    return null;
  }

  const description = extractBilibiliDescription(vd);

  return {
    bvid: stateBvid || parsed.bvid,
    aid: stateAid || parsed.aid,
    cid,
    title,
    author: (vd?.owner?.name || '').trim(),
    ...(description ? { description } : {}),
    duration: pageDuration ?? (typeof vd?.duration === 'number' && vd.duration > 0 ? vd.duration : undefined),
    totalPages: pages.length > 1 ? pages.length : undefined,
  };
}

/**
 * Resolve authoritative, atomically consistent Bilibili VideoInfo for the URL's video ID.
 * Never mixes stale `__INITIAL_STATE__` or DOM metadata from a previous video.
 */
export async function resolveBilibiliVideoMetadata(
  parsed: ParsedVideoUrl,
  options?: {
    initialState?: unknown;
    domFallback?: {
      title?: string;
      author?: string;
      description?: string;
      duration?: number;
      totalPages?: number;
    };
    tabId?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<VideoInfo> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const page = parsed.page ?? 1;

  // 1. Fast path: strictly verified __INITIAL_STATE__ matching current URL bvid/aid
  const fromState = extractVerifiedBilibiliInitialState(options?.initialState, parsed);
  if (fromState) {
    const canonicalBvid = fromState.bvid ?? parsed.bvid;
    const canonicalAid = fromState.aid ?? parsed.aid;
    const description =
      fromState.description || sanitizeVideoDescription(options?.domFallback?.description);
    return {
      platform: 'bilibili',
      videoId: parsed.videoId,
      rawId: parsed.rawId,
      bvid: canonicalBvid,
      aid: canonicalAid,
      cid: fromState.cid,
      page,
      totalPages: fromState.totalPages,
      title: fromState.title,
      author: fromState.author,
      ...(description ? { description } : {}),
      url: buildCanonicalVideoUrl({
        platform: 'bilibili',
        rawId: parsed.rawId,
        bvid: canonicalBvid,
        aid: canonicalAid,
        page,
      }),
      duration: fromState.duration ?? options?.domFallback?.duration,
      tabId: options?.tabId,
    };
  }

  // 2. Authoritative Bilibili API lookup when __INITIAL_STATE__ is missing or stale
  try {
    if (parsed.bvid || parsed.aid) {
      const viewQuery = parsed.bvid
        ? `bvid=${encodeURIComponent(parsed.bvid)}`
        : `aid=${encodeURIComponent(parsed.aid!)}`;
      const viewResp = await fetchFn(
        `https://api.bilibili.com/x/web-interface/view?${viewQuery}`,
        { credentials: 'include', headers: { Accept: 'application/json' } }
      );
      if (viewResp.ok) {
        const json = (await viewResp.json()) as {
          code?: number;
          data?: {
            bvid?: string;
            aid?: number;
            cid?: number;
            title?: string;
            desc?: string;
            desc_v2?: Array<{ raw_text?: string }>;
            duration?: number;
            owner?: { name?: string };
            pages?: Array<{ cid?: number; page?: number; part?: string; duration?: number }>;
          };
        };
        const data = json.code === 0 ? json.data : undefined;
        const apiBvid = data?.bvid?.trim();
        const apiAid = data?.aid !== undefined ? String(data.aid) : undefined;
        const idValid = parsed.bvid
          ? idsMatchCaseInsensitive(apiBvid, parsed.bvid)
          : parsed.aid
            ? apiAid === parsed.aid
            : false;

        if (data && idValid) {
          let pages = Array.isArray(data.pages) ? data.pages : [];
          let targetPage = pages.find((p) => p?.page === page) ?? (page === 1 ? pages[0] : undefined);

          // Fetch pagelist if multi-P page wasn't found in view response
          if (!targetPage?.cid && (apiBvid || parsed.bvid)) {
            const plResp = await fetchFn(
              `https://api.bilibili.com/x/player/pagelist?bvid=${encodeURIComponent(apiBvid || parsed.bvid!)}`,
              { credentials: 'include', headers: { Accept: 'application/json' } }
            );
            if (plResp.ok) {
              const plJson = (await plResp.json()) as {
                code?: number;
                data?: Array<{ cid?: number; page?: number; part?: string; duration?: number }>;
              };
              if (plJson.code === 0 && Array.isArray(plJson.data)) {
                pages = plJson.data;
                targetPage = pages.find((p) => p?.page === page) ?? pages[page - 1] ?? pages[0];
              }
            }
          }

          const cid = targetPage?.cid ?? (page === 1 ? data.cid : undefined);
          const duration =
            (typeof targetPage?.duration === 'number' && targetPage.duration > 0
              ? targetPage.duration
              : undefined) ??
            (typeof data.duration === 'number' && data.duration > 0 ? data.duration : undefined);

          const description =
            extractBilibiliDescription(data) ||
            sanitizeVideoDescription(options?.domFallback?.description);

          return {
            platform: 'bilibili',
            videoId: parsed.videoId,
            rawId: parsed.rawId,
            bvid: apiBvid ?? parsed.bvid,
            aid: apiAid ?? parsed.aid,
            cid,
            page,
            totalPages: pages.length > 1 ? pages.length : undefined,
            title: (data.title || '').trim() || parsed.rawId,
            author: (data.owner?.name || '').trim(),
            ...(description ? { description } : {}),
            url: buildCanonicalVideoUrl({
              platform: 'bilibili',
              rawId: parsed.rawId,
              bvid: apiBvid ?? parsed.bvid,
              aid: apiAid ?? parsed.aid,
              page,
            }),
            duration: duration ?? options?.domFallback?.duration,
            tabId: options?.tabId,
          };
        }
      }
    } else if (/^ep\d+$/i.test(parsed.rawId)) {
      const epId = parsed.rawId.slice(2);
      const pgcResp = await fetchFn(
        `https://api.bilibili.com/pgc/view/web/season?ep_id=${encodeURIComponent(epId)}`,
        { credentials: 'include', headers: { Accept: 'application/json' } }
      );
      if (pgcResp.ok) {
        const json = (await pgcResp.json()) as {
          code?: number;
          result?: {
            season_title?: string;
            evaluate?: string;
            episodes?: Array<{
              id?: number;
              cid?: number;
              aid?: number;
              bvid?: string;
              long_title?: string;
              share_copy?: string;
              duration?: number;
            }>;
          };
        };
        const ep = json.result?.episodes?.find((e) => String(e.id) === epId);
        if (ep) {
          const title =
            (ep.share_copy || ep.long_title || json.result?.season_title || '').trim() ||
            parsed.rawId;
          const description = sanitizeVideoDescription(
            json.result?.evaluate || options?.domFallback?.description
          );
          return {
            platform: 'bilibili',
            videoId: parsed.videoId,
            rawId: parsed.rawId,
            bvid: ep.bvid,
            aid: ep.aid ? String(ep.aid) : undefined,
            cid: ep.cid,
            page: 1,
            title,
            author: (json.result?.season_title || '').trim(),
            ...(description ? { description } : {}),
            url: buildCanonicalVideoUrl(parsed),
            duration: typeof ep.duration === 'number' && ep.duration > 0 ? ep.duration / 1000 : undefined,
            tabId: options?.tabId,
          };
        }
      }
    }
  } catch {
    // Offline/API fallback below
  }

  // 3. Fallback when network is unavailable (no unverified cid!)
  const fallbackDesc = sanitizeVideoDescription(options?.domFallback?.description);
  return {
    platform: 'bilibili',
    videoId: parsed.videoId,
    rawId: parsed.rawId,
    bvid: parsed.bvid,
    aid: parsed.aid,
    page,
    totalPages: options?.domFallback?.totalPages,
    title: options?.domFallback?.title?.trim() || parsed.rawId,
    author: options?.domFallback?.author?.trim() || '',
    ...(fallbackDesc ? { description: fallbackDesc } : {}),
    url: buildCanonicalVideoUrl(parsed),
    duration: options?.domFallback?.duration,
    tabId: options?.tabId,
  };
}

/**
 * Validate a YouTube ytInitialPlayerResponse against the expected URL videoId.
 * Rejects stale SPA playerResponse objects belonging to a previous video.
 */
export function extractVerifiedYouTubePlayerResponse(
  playerResponse: unknown,
  expectedVideoId: string
): {
  tracks: SubtitleTrack[];
  videoId: string;
  title?: string;
  author?: string;
  description?: string;
  duration?: number;
} | null {
  const extracted = extractTracksFromYtPlayerResponse(playerResponse);
  if (!extracted.videoId || extracted.videoId !== expectedVideoId) {
    return null;
  }
  return {
    tracks: extracted.tracks,
    videoId: extracted.videoId,
    title: extracted.title,
    author: extracted.author,
    ...(extracted.description ? { description: extracted.description } : {}),
    duration: extracted.duration,
  };
}

/**
 * Guard against async race conditions when switching videos/tabs:
 * an in-flight subtitle fetch, STT job, or summary/chat stream may ONLY update UI/cache
 * if the active videoKey AND generation still match, and (when present) the payload's
 * own videoKey matches the target videoKey.
 */
export function shouldApplyAsyncVideoResult(params: {
  currentKey: string | null;
  currentGeneration: number;
  targetKey: string;
  targetGeneration: number;
  resultVideoKey?: string | null;
}): boolean {
  if (params.currentKey !== params.targetKey) return false;
  if (params.currentGeneration !== params.targetGeneration) return false;
  if (params.resultVideoKey && params.resultVideoKey !== params.targetKey) return false;
  return true;
}
