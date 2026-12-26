import { fetchProviderModels, normalizeBaseUrl, streamChatCompletion } from '../shared/llm';
import type { BackgroundRequest, StreamPortRequest } from '../shared/messages';
import {
  extractWbiKeyFromUrl,
  extractYouTubePlayerResponseFromHtml,
  parseBilibiliSubtitleBody,
  parseBilibiliTrackList,
  parseVideoUrl,
  parseYouTubeJson3,
  parseYouTubeXml,
  pickPreferredSubtitleTrack,
  signBilibiliWbiParams,
} from '../shared/transcript';
import {
  buildCanonicalVideoUrl,
  extractVerifiedYouTubePlayerResponse,
  resolveBilibiliVideoMetadata,
} from '../shared/videoResolver';
import {
  getTranscriptSourceLabel,
  getVideoKey,
  type CompanionHealthResponse,
  type CompanionJobResponse,
  type SubtitleTrack,
  type TranscriptData,
  type TranscriptSegment,
  type VideoInfo,
} from '../shared/types';

// ---------------------------------------------------------------------------
// Extension Lifecycle & Side Panel Behavior
// ---------------------------------------------------------------------------

function configureSidePanelBehavior(): void {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
      // Ignore if unsupported
    });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
});
chrome.runtime.onStartup.addListener(() => {
  configureSidePanelBehavior();
});
configureSidePanelBehavior();

// Track active Side Panel connections so we can push tab/video updates cleanly
const uiPorts = new Set<chrome.runtime.Port>();

function notifyUiPorts(payload: Record<string, unknown>): void {
  for (const port of uiPorts) {
    try {
      port.postMessage(payload);
    } catch {
      uiPorts.delete(port);
    }
  }
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  notifyUiPorts({ type: 'ACTIVE_TAB_UPDATED', tabId: activeInfo.tabId });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.status === 'complete')) {
    notifyUiPorts({ type: 'ACTIVE_TAB_UPDATED', tabId, url: tab.url });
  }
});

// ---------------------------------------------------------------------------
// WBI Key Cache for Bilibili
// ---------------------------------------------------------------------------

interface WbiKeyCache {
  imgKey: string;
  subKey: string;
  isLogin: boolean;
  fetchedAt: number;
}

let wbiCache: WbiKeyCache | null = null;
const WBI_CACHE_TTL_MS = 10 * 60 * 1000;

async function getBilibiliWbiKeys(): Promise<WbiKeyCache> {
  if (wbiCache && Date.now() - wbiCache.fetchedAt < WBI_CACHE_TTL_MS) {
    return wbiCache;
  }

  const resp = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
    },
  });

  if (!resp.ok) {
    throw new Error(`获取 B站 WBI 密钥失败 (HTTP ${resp.status})`);
  }

  const json = (await resp.json()) as {
    data?: {
      isLogin?: boolean;
      wbi_img?: { img_url?: string; sub_url?: string };
    };
  };

  const imgUrl = json.data?.wbi_img?.img_url ?? '';
  const subUrl = json.data?.wbi_img?.sub_url ?? '';
  if (!imgUrl || !subUrl) {
    throw new Error('无法从 B站 nav 接口解析 WBI 密钥');
  }

  wbiCache = {
    imgKey: extractWbiKeyFromUrl(imgUrl),
    subKey: extractWbiKeyFromUrl(subUrl),
    isLogin: Boolean(json.data?.isLogin),
    fetchedAt: Date.now(),
  };
  return wbiCache;
}

// ---------------------------------------------------------------------------
// Active Tab Video Resolution
// ---------------------------------------------------------------------------

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

async function readBilibiliInitialStateFromTab(tabId: number): Promise<unknown | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const w = window as unknown as {
          __INITIAL_STATE__?: {
            bvid?: string;
            aid?: number | string;
            cid?: number;
            p?: number;
            videoData?: {
              bvid?: string;
              aid?: number | string;
              cid?: number;
              title?: string;
              duration?: number;
              owner?: { name?: string };
              pages?: Array<{ cid?: number; page?: number; part?: string; duration?: number }>;
            };
          };
        };
        const st = w.__INITIAL_STATE__;
        if (!st || typeof st !== 'object') return null;
        const vd = st.videoData;
        return {
          bvid: st.bvid,
          aid: st.aid,
          cid: st.cid,
          p: st.p,
          videoData: vd
            ? {
                bvid: vd.bvid,
                aid: vd.aid,
                cid: vd.cid,
                title: vd.title,
                duration: vd.duration,
                owner: vd.owner ? { name: vd.owner.name } : undefined,
                pages: Array.isArray(vd.pages)
                  ? vd.pages.map((p) => ({
                      cid: p?.cid,
                      page: p?.page,
                      part: p?.part,
                      duration: p?.duration,
                    }))
                  : undefined,
              }
            : undefined,
        };
      },
    });
    return results?.[0]?.result ?? null;
  } catch {
    return null;
  }
}

async function resolveActiveVideoInfo(): Promise<VideoInfo | null> {
  const tab = await getActiveTab();
  if (!tab?.id || !tab.url) return null;

  // tab.url is ALWAYS the single source of truth for the active video identity
  const parsed = parseVideoUrl(tab.url);
  if (!parsed) return null;

  // Read lightweight DOM info (only trusted when its parsed videoId matches tab.url)
  let domVideo: VideoInfo | null = null;
  try {
    const resp = (await chrome.tabs.sendMessage(tab.id, { type: 'GET_VIDEO_INFO' })) as
      | { ok?: boolean; video?: VideoInfo | null }
      | undefined;
    if (
      resp?.ok &&
      resp.video &&
      resp.video.platform === parsed.platform &&
      resp.video.videoId === parsed.videoId
    ) {
      domVideo = resp.video;
    }
  } catch {
    // Content script might not be injected yet (e.g., tab open before extension install)
  }

  const fallbackTitle = (tab.title || parsed.rawId)
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s*-\s*YouTube$/i, '')
    .replace(/_哔哩哔哩_bilibili$/i, '')
    .replace(/\s*-\s*哔哩哔哩$/i, '')
    .trim();

  if (parsed.platform === 'bilibili') {
    const initialState = await readBilibiliInitialStateFromTab(tab.id);
    return resolveBilibiliVideoMetadata(parsed, {
      initialState,
      domFallback: {
        title: domVideo?.title || fallbackTitle,
        author: domVideo?.author || '',
        duration: domVideo?.duration,
        totalPages: domVideo?.totalPages,
      },
      tabId: tab.id,
    });
  }

  // YouTube: verify ytInitialPlayerResponse matches current URL videoId; never use stale SPA state
  const pageResp = await readYouTubePlayerResponseFromTab(tab.id);
  const verifiedYt = pageResp
    ? extractVerifiedYouTubePlayerResponse(pageResp, parsed.rawId)
    : null;

  return {
    platform: 'youtube',
    videoId: parsed.videoId,
    rawId: parsed.rawId,
    title: verifiedYt?.title?.trim() || domVideo?.title || fallbackTitle || parsed.rawId,
    author: verifiedYt?.author?.trim() || domVideo?.author || '',
    url: buildCanonicalVideoUrl(parsed),
    duration: verifiedYt?.duration ?? domVideo?.duration,
    tabId: tab.id,
  };
}

// ---------------------------------------------------------------------------
// Tier 1 Platform Subtitle Extraction (YouTube & Bilibili)
// ---------------------------------------------------------------------------

async function readYouTubePlayerResponseFromTab(tabId: number): Promise<unknown | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const w = window as unknown as {
          ytInitialPlayerResponse?: {
            videoDetails?: {
              videoId?: string;
              title?: string;
              author?: string;
              lengthSeconds?: string;
            };
            captions?: {
              playerCaptionsTracklistRenderer?: {
                captionTracks?: unknown[];
              };
            };
          };
          ytplayer?: {
            config?: {
              args?: {
                raw_player_response?: {
                  videoDetails?: {
                    videoId?: string;
                    title?: string;
                    author?: string;
                    lengthSeconds?: string;
                  };
                  captions?: {
                    playerCaptionsTracklistRenderer?: {
                      captionTracks?: unknown[];
                    };
                  };
                };
              };
            };
          };
        };
        const raw = w.ytInitialPlayerResponse ?? w.ytplayer?.config?.args?.raw_player_response;
        if (!raw || typeof raw !== 'object') return null;
        // Return only the minimal fields needed to avoid structured-cloning multi-MB player objects
        return {
          videoDetails: raw.videoDetails
            ? {
                videoId: raw.videoDetails.videoId,
                title: raw.videoDetails.title,
                author: raw.videoDetails.author,
                lengthSeconds: raw.videoDetails.lengthSeconds,
              }
            : undefined,
          captions: raw.captions?.playerCaptionsTracklistRenderer?.captionTracks
            ? {
                playerCaptionsTracklistRenderer: {
                  captionTracks: raw.captions.playerCaptionsTracklistRenderer.captionTracks,
                },
              }
            : undefined,
        };
      },
    });
    return results?.[0]?.result ?? null;
  } catch {
    return null;
  }
}

async function fetchYouTubeTrackSegments(trackUrl: string): Promise<TranscriptSegment[]> {
  // Prefer json3 for cleanest timing, fallback to XML
  const json3Url = trackUrl.includes('fmt=')
    ? trackUrl.replace(/fmt=[^&]+/, 'fmt=json3')
    : `${trackUrl}${trackUrl.includes('?') ? '&' : '?'}fmt=json3`;

  const resp = await fetch(json3Url, { credentials: 'include' });
  if (resp.ok) {
    const text = await resp.text();
    if (text.trim().startsWith('{')) {
      try {
        const segments = parseYouTubeJson3(JSON.parse(text));
        if (segments.length > 0) return segments;
      } catch {
        // Fallback to XML
      }
    } else if (text.includes('<text') || text.includes('<p ')) {
      const segments = parseYouTubeXml(text);
      if (segments.length > 0) return segments;
    }
  }

  // Fallback raw XML URL
  const xmlResp = await fetch(trackUrl, { credentials: 'include' });
  if (!xmlResp.ok) {
    throw new Error(`拉取 YouTube 字幕轨道失败 (HTTP ${xmlResp.status})`);
  }
  const xmlText = await xmlResp.text();
  if (xmlText.trim().startsWith('{')) {
    return parseYouTubeJson3(JSON.parse(xmlText));
  }
  return parseYouTubeXml(xmlText);
}

async function fetchYouTubeSubtitles(video: VideoInfo): Promise<{ transcript?: TranscriptData; hint?: string }> {
  let tracks: SubtitleTrack[] = [];

  // 1. Try MAIN world ytInitialPlayerResponse ONLY if videoId strictly matches current URL video
  if (video.tabId) {
    const pageResp = await readYouTubePlayerResponseFromTab(video.tabId);
    if (pageResp) {
      const verified = extractVerifiedYouTubePlayerResponse(pageResp, video.rawId);
      if (verified && verified.tracks.length > 0) {
        tracks = verified.tracks;
      }
    }
  }

  // 2. Fallback: fetch fresh watch page HTML (handles YouTube SPA transitions where window.ytInitialPlayerResponse is stale!)
  if (tracks.length === 0) {
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(video.rawId)}`;
    const htmlResp = await fetch(watchUrl, { credentials: 'include' });
    if (htmlResp.ok) {
      const html = await htmlResp.text();
      const playerResp = extractYouTubePlayerResponseFromHtml(html);
      if (playerResp) {
        const verified = extractVerifiedYouTubePlayerResponse(playerResp, video.rawId);
        if (verified) {
          tracks = verified.tracks;
        }
      }
    }
  }

  if (tracks.length === 0) {
    return {
      hint: '该 YouTube 视频未提供官方或自动字幕，可使用下方「语音转文字 (STT)」通过本地 mlx-whisper 或云端 API 提取字幕。',
    };
  }

  const preferred = pickPreferredSubtitleTrack(tracks);
  if (!preferred) {
    return { hint: '未找到可用的 YouTube 字幕轨道。' };
  }

  const segments = await fetchYouTubeTrackSegments(preferred.url);
  if (segments.length === 0) {
    return {
      hint: 'YouTube 字幕轨道内容为空，建议尝试切换其他语言轨道或使用语音转文字 (STT)。',
    };
  }

  return {
    transcript: {
      videoKey: getVideoKey(video),
      segments,
      source: preferred.source,
      sourceLabel: getTranscriptSourceLabel(preferred.source),
      language: preferred.languageCode,
      tracks,
      activeTrackId: preferred.id,
      fetchedAt: Date.now(),
    },
  };
}

async function resolveBilibiliCid(video: VideoInfo): Promise<{ cid: number; aid?: string; bvid?: string }> {
  if (video.cid) {
    return { cid: video.cid, aid: video.aid, bvid: video.bvid };
  }

  const page = video.page ?? 1;
  if (video.bvid) {
    const resp = await fetch(
      `https://api.bilibili.com/x/player/pagelist?bvid=${encodeURIComponent(video.bvid)}`,
      { credentials: 'include' }
    );
    if (resp.ok) {
      const json = (await resp.json()) as {
        data?: Array<{ cid?: number; page?: number }>;
      };
      const pages = json.data ?? [];
      const target = pages.find((p) => p.page === page) ?? pages[page - 1] ?? pages[0];
      if (target?.cid) {
        return { cid: target.cid, bvid: video.bvid, aid: video.aid };
      }
    }
  }

  // Fallback via view API (supports both bvid and aid)
  const viewQuery = video.bvid
    ? `bvid=${encodeURIComponent(video.bvid)}`
    : video.aid
      ? `aid=${encodeURIComponent(video.aid)}`
      : '';
  if (viewQuery) {
    const resp = await fetch(`https://api.bilibili.com/x/web-interface/view?${viewQuery}`, {
      credentials: 'include',
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        data?: {
          aid?: number;
          bvid?: string;
          cid?: number;
          pages?: Array<{ cid?: number; page?: number }>;
        };
      };
      const data = json.data;
      const target = data?.pages?.find((p) => p.page === page) ?? data?.pages?.[page - 1];
      const cid = target?.cid ?? data?.cid;
      if (cid) {
        return {
          cid,
          bvid: data?.bvid ?? video.bvid,
          aid: data?.aid ? String(data.aid) : video.aid,
        };
      }
    }
  }

  // Bangumi episode support (/bangumi/play/ep...)
  if (video.rawId.startsWith('ep')) {
    const epId = video.rawId.slice(2);
    const resp = await fetch(
      `https://api.bilibili.com/pgc/view/web/season?ep_id=${encodeURIComponent(epId)}`,
      { credentials: 'include' }
    );
    if (resp.ok) {
      const json = (await resp.json()) as {
        result?: { episodes?: Array<{ id?: number; cid?: number; aid?: number; bvid?: string }> };
      };
      const ep = json.result?.episodes?.find((e) => String(e.id) === epId);
      if (ep?.cid) {
        return { cid: ep.cid, aid: ep.aid ? String(ep.aid) : undefined, bvid: ep.bvid };
      }
    }
  }

  throw new Error('无法解析该 B站视频的 CID，请确认页面已加载完成');
}

async function fetchBilibiliSubtitles(video: VideoInfo): Promise<{ transcript?: TranscriptData; hint?: string }> {
  const { cid, bvid, aid } = await resolveBilibiliCid(video);
  const wbi = await getBilibiliWbiKeys();

  const params: Record<string, string | number> = { cid };
  if (bvid) params.bvid = bvid;
  else if (aid) params.aid = aid;

  let rawSubtitles: unknown = [];

  // Primary: WBI-signed /x/player/wbi/v2
  try {
    const signedQuery = signBilibiliWbiParams(params, wbi.imgKey, wbi.subKey);
    const wbiResp = await fetch(`https://api.bilibili.com/x/player/wbi/v2?${signedQuery}`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (wbiResp.ok) {
      const json = (await wbiResp.json()) as {
        code?: number;
        data?: { subtitle?: { subtitles?: unknown[] } };
      };
      if (json.code === 0 && Array.isArray(json.data?.subtitle?.subtitles)) {
        rawSubtitles = json.data.subtitle.subtitles;
      }
    }
  } catch {
    // Fallback below
  }

  // Fallback: legacy /x/player/v2
  if (!Array.isArray(rawSubtitles) || rawSubtitles.length === 0) {
    const plainQuery = new URLSearchParams(
      Object.entries(params).map(([k, v]) => [k, String(v)])
    ).toString();
    const v2Resp = await fetch(`https://api.bilibili.com/x/player/v2?${plainQuery}`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (v2Resp.ok) {
      const json = (await v2Resp.json()) as {
        data?: { subtitle?: { subtitles?: unknown[] } };
      };
      if (Array.isArray(json.data?.subtitle?.subtitles)) {
        rawSubtitles = json.data.subtitle.subtitles;
      }
    }
  }

  const tracks = parseBilibiliTrackList(rawSubtitles);
  if (tracks.length === 0) {
    const loginHint = !wbi.isLogin
      ? '当前未登录 B站账号，B站会隐藏大部分 CC / AI 字幕。请先登录 B站后刷新重试，或直接使用下方「语音转文字 (STT)」提取字幕。'
      : '该 B站视频暂无官方 CC 或 AI 字幕，可点击下方「语音转文字 (STT)」通过本地 mlx-whisper 或云端 API 自动生成字幕。';
    return { hint: loginHint };
  }

  const preferred = pickPreferredSubtitleTrack(tracks);
  if (!preferred) {
    return { hint: '未找到可用的 B站字幕轨道。' };
  }

  const subResp = await fetch(preferred.url);
  if (!subResp.ok) {
    throw new Error(`下载 B站字幕文件失败 (HTTP ${subResp.status})`);
  }
  const subJson = await subResp.json();
  const segments = parseBilibiliSubtitleBody(subJson);

  if (segments.length === 0) {
    return { hint: 'B站字幕文件内容为空，建议使用语音转文字 (STT) 重新提取。' };
  }

  return {
    transcript: {
      videoKey: getVideoKey(video),
      segments,
      source: preferred.source,
      sourceLabel: getTranscriptSourceLabel(preferred.source),
      language: preferred.languageCode,
      tracks,
      activeTrackId: preferred.id,
      fetchedAt: Date.now(),
    },
  };
}

async function fetchSpecificTrack(video: VideoInfo, track: SubtitleTrack): Promise<TranscriptSegment[]> {
  if (video.platform === 'youtube') {
    return fetchYouTubeTrackSegments(track.url);
  }
  const resp = await fetch(track.url);
  if (!resp.ok) {
    throw new Error(`拉取字幕轨道失败 (HTTP ${resp.status})`);
  }
  return parseBilibiliSubtitleBody(await resp.json());
}

// ---------------------------------------------------------------------------
// Companion HTTP Proxy (bypasses CORS cleanly from MV3 Service Worker)
// ---------------------------------------------------------------------------

async function fetchCompanionJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Companion 服务错误 (${resp.status}): ${text.slice(0, 240) || resp.statusText}`);
  }
  return (await resp.json()) as T;
}

// ---------------------------------------------------------------------------
// Runtime Message Router
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((rawMessage: BackgroundRequest, sender, sendResponse) => {
  if (!rawMessage || typeof rawMessage !== 'object') return false;

  if (rawMessage.type === 'OPEN_SIDE_PANEL') {
    const tabId = sender.tab?.id;
    if (!tabId || !chrome.sidePanel?.open) {
      sendResponse({ ok: false, needsToolbarClick: true });
      return false;
    }
    chrome.sidePanel
      .open({ tabId })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false, needsToolbarClick: true }));
    return true;
  }

  if (rawMessage.type === 'VIDEO_CHANGED') {
    (async () => {
      const activeTab = await getActiveTab();
      if (sender.tab?.id && activeTab?.id === sender.tab.id) {
        // Trigger authoritative resolution via resolveActiveVideoInfo so stale DOM / __INITIAL_STATE__ never leaks
        notifyUiPorts({
          type: 'ACTIVE_TAB_UPDATED',
          tabId: sender.tab.id,
          url: sender.tab.url,
        });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (rawMessage.type === 'GET_ACTIVE_VIDEO') {
    resolveActiveVideoInfo()
      .then((video) => sendResponse({ ok: true, video }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (rawMessage.type === 'SEEK_ACTIVE_VIDEO') {
    (async () => {
      const tabId = rawMessage.tabId ?? (await getActiveTab())?.id;
      if (!tabId) {
        sendResponse({ ok: false, error: '未找到活动标签页' });
        return;
      }
      try {
        const resp = await chrome.tabs.sendMessage(tabId, {
          type: 'SEEK_VIDEO',
          seconds: rawMessage.seconds,
        });
        sendResponse(resp ?? { ok: false });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (rawMessage.type === 'GET_PLAYBACK_TIME') {
    (async () => {
      const tabId = rawMessage.tabId ?? (await getActiveTab())?.id;
      if (!tabId) {
        sendResponse({ ok: false, currentTime: 0, duration: 0, paused: true });
        return;
      }
      try {
        const resp = await chrome.tabs.sendMessage(tabId, { type: 'GET_PLAYBACK_TIME' });
        sendResponse(resp ?? { ok: false, currentTime: 0, duration: 0, paused: true });
      } catch {
        sendResponse({ ok: false, currentTime: 0, duration: 0, paused: true });
      }
    })();
    return true;
  }

  if (rawMessage.type === 'FETCH_PLATFORM_SUBTITLES') {
    (async () => {
      try {
        const result =
          rawMessage.video.platform === 'youtube'
            ? await fetchYouTubeSubtitles(rawMessage.video)
            : await fetchBilibiliSubtitles(rawMessage.video);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (rawMessage.type === 'FETCH_SUBTITLE_TRACK') {
    (async () => {
      try {
        const segments = await fetchSpecificTrack(rawMessage.video, rawMessage.track);
        sendResponse({
          ok: true,
          transcript: {
            videoKey: getVideoKey(rawMessage.video),
            segments,
            source: rawMessage.track.source,
            sourceLabel: getTranscriptSourceLabel(rawMessage.track.source),
            language: rawMessage.track.languageCode,
            activeTrackId: rawMessage.track.id,
            fetchedAt: Date.now(),
          },
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (rawMessage.type === 'TEST_LLM_PROVIDER') {
    fetchProviderModels(rawMessage.provider)
      .then((res) => sendResponse({ ok: true, models: res.models, latencyMs: res.latencyMs }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (rawMessage.type === 'COMPANION_HEALTH') {
    const base = normalizeBaseUrl(rawMessage.companionUrl || 'http://127.0.0.1:18425');
    fetchCompanionJson<CompanionHealthResponse>(`${base}/health`)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error:
            err instanceof Error
              ? `无法连接本地 STT Companion (${base})，请确认已运行 ./scripts/start-companion.sh。详情：${err.message}`
              : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'COMPANION_START_TRANSCRIBE') {
    const { video, stt, force } = rawMessage;
    const base = normalizeBaseUrl(stt.companionUrl || 'http://127.0.0.1:18425');
    // Always construct canonical URL from verified video identity so url and video_id are guaranteed atomic
    const canonicalUrl = buildCanonicalVideoUrl({
      platform: video.platform,
      rawId: video.rawId,
      bvid: video.bvid,
      aid: video.aid,
      page: video.page,
    });
    const canonicalParsed = parseVideoUrl(canonicalUrl);
    const canonicalVideoId = canonicalParsed?.videoId ?? video.videoId;
    const body: Record<string, unknown> = {
      url: canonicalUrl,
      video_id: canonicalVideoId,
      platform: video.platform,
      engine: stt.engine,
      language: stt.language || null,
      local_model: stt.localModel || 'mlx-community/whisper-large-v3-turbo',
      cookies_browser: stt.cookiesBrowser || null,
      force: Boolean(force),
    };
    if (stt.engine === 'cloud') {
      body.cloud_config = {
        base_url: stt.cloudBaseUrl,
        api_key: stt.cloudApiKey,
        model: stt.cloudModel,
      };
    }
    fetchCompanionJson<CompanionJobResponse>(`${base}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'COMPANION_POLL_JOB') {
    const base = normalizeBaseUrl(rawMessage.companionUrl || 'http://127.0.0.1:18425');
    fetchCompanionJson<CompanionJobResponse>(
      `${base}/api/jobs/${encodeURIComponent(rawMessage.jobId)}`
    )
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (rawMessage.type === 'COMPANION_CLEAR_CACHE') {
    const base = normalizeBaseUrl(rawMessage.companionUrl || 'http://127.0.0.1:18425');
    fetchCompanionJson<{ cleared: number }>(`${base}/api/cache`, { method: 'DELETE' })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  return false;
});

// ---------------------------------------------------------------------------
// Long-Lived Ports (Side Panel Event Bus + LLM Streaming)
// ---------------------------------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'videosider-events') {
    uiPorts.add(port);
    port.onDisconnect.addListener(() => {
      uiPorts.delete(port);
    });
    return;
  }

  if (port.name === 'videosider-llm-stream') {
    const controllers = new Map<string, AbortController>();

    port.onDisconnect.addListener(() => {
      for (const ctrl of controllers.values()) {
        ctrl.abort();
      }
      controllers.clear();
    });

    port.onMessage.addListener((msg: StreamPortRequest) => {
      if (msg.type === 'ABORT_STREAM') {
        const ctrl = controllers.get(msg.requestId);
        if (ctrl) {
          ctrl.abort();
          controllers.delete(msg.requestId);
        }
        return;
      }

      if (msg.type === 'START_STREAM') {
        const ctrl = new AbortController();
        controllers.set(msg.requestId, ctrl);

        const safePost = (payload: Record<string, unknown>) => {
          try {
            port.postMessage(payload);
          } catch {
            ctrl.abort();
          }
        };

        void streamChatCompletion(
          msg.provider,
          msg.messages,
          {
            onDelta: (text) => safePost({ type: 'DELTA', requestId: msg.requestId, text }),
            onDone: () => {
              controllers.delete(msg.requestId);
              safePost({ type: 'DONE', requestId: msg.requestId });
            },
            onError: (error) => {
              controllers.delete(msg.requestId);
              safePost({ type: 'ERROR', requestId: msg.requestId, error });
            },
          },
          ctrl.signal
        );
      }
    });
  }
});
