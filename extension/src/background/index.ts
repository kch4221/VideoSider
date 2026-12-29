import {
  buildCompanionScriptMessages,
  buildSubtitleCompanionScriptMessages,
  ensureOutroCue,
  parseCompanionScriptResponse,
  type CompanionCue,
} from '../shared/companionPlanner';
import {
  buildCompactMemoryForCompanionPrompt,
  loadCompanionMemory,
  saveCompanionMemory,
} from '../shared/companionMemory';
import {
  DEFAULT_TOP_COMMENTS_LIMIT,
  extractBilibiliHotComments,
  parseBilibiliDanmakuXml,
  sanitizeVideoDescription,
  type DanmakuHighlight,
  type DanmakuItem,
  type HotCommentItem,
  type TranscriptHighlightWindow,
} from '../shared/danmaku';
import { isSupportedVideoUrl } from '../shared/floatingCard';
import {
  resolveCompanionScheduleBudget,
  resolveEffectiveTtsConfig,
  type CompanionDensity,
  type CompanionPersona,
  type TtsProvider,
} from '../shared/live2dSettings';
import { fetchProviderModels, normalizeBaseUrl, streamChatCompletion } from '../shared/llm';
import type {
  BackgroundRequest,
  TabChannelClientMessage,
  TabChannelServerEvent,
} from '../shared/messages';
import {
  loadSettings,
  loadVideoCache,
  saveVideoCache,
  updateLastHistorySyncAt,
} from '../shared/storage';
import {
  extractWbiKeyFromUrl,
  parseBilibiliSubtitleBody,
  parseBilibiliTrackList,
  parseVideoUrl,
  pickPreferredSubtitleTrack,
  signBilibiliWbiParams,
} from '../shared/transcript';
import {
  getTranscriptSourceLabel,
  getVideoKey,
  type ChatMessage,
  type CompanionHealthResponse,
  type CompanionJobResponse,
  type CompanionSubtitlesResponse,
  type SttSettings,
  type SubtitleTrack,
  type TranscriptData,
  type TranscriptSegment,
  type VideoCacheEntry,
  type VideoInfo,
} from '../shared/types';
import {
  buildCanonicalVideoUrl,
  extractVerifiedYouTubePlayerResponse,
  resolveBilibiliVideoMetadata,
} from '../shared/videoResolver';
import {
  loadWatchHistory,
  markWatchHistoryMemorySummarized,
  mergeAndSaveCloudHistory,
  type RecentWatchHistoryItem,
} from '../shared/watchHistory';
import {
  fetchYouTubeSubtitlesWithFallback,
  fetchYouTubeTrackSegmentsWithFallback,
} from '../shared/youtubeSubtitles';
import { base64ToUint8Array, extensionFromAudioMimeType } from '../shared/voiceInput';
import { BilibiliHistorySynchronizer } from './historySync';
import { CompanionMemoryUpdater } from './memoryUpdater';
import { BackgroundTaskManager, type PortEmitter } from './taskManager';
import { synthesizeCloudTts } from './ttsClient';

async function safeSendTabMessage(tabId: number, message: unknown): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(tabId, message);
    return true;
  } catch {
    // Expected when tab is in bfcache, closed, or has no mounted content script
    return false;
  }
}

// ---------------------------------------------------------------------------
// Extension Action Click: Toggle Per-Tab Floating Card on Supported Video Tabs
// ---------------------------------------------------------------------------

chrome.action.onClicked.addListener((tab) => {
  if (!tab.id || !tab.url || !isSupportedVideoUrl(tab.url)) {
    return;
  }
  const tabId = tab.id;
  void (async () => {
    const delivered = await safeSendTabMessage(tabId, { type: 'TOGGLE_FLOATING_CARD' });
    if (!delivered) {
      // Tab may have been open before extension reload; inject content script cleanly
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['content.js'],
        });
        await new Promise((r) => setTimeout(r, 150));
        await safeSendTabMessage(tabId, { type: 'OPEN_FLOATING_CARD' });
      } catch {
        // Ignore restricted/closed tab errors
      }
    }
  })();
});

// Event-driven SPA URL change notification (replaces aggressive content-script polling)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  const url = changeInfo.url;
  if (
    !url.includes('bilibili.com') &&
    !url.includes('youtube.com') &&
    !url.includes('youtu.be')
  ) {
    return;
  }
  void safeSendTabMessage(tabId, { type: 'URL_CHANGED', url });
});

// ---------------------------------------------------------------------------
// MV3 Service Worker Keepalive (ONLY active while LLM/STT jobs are running)
// ---------------------------------------------------------------------------

let keepaliveInterval: ReturnType<typeof setInterval> | null = null;
let taskManagerActiveCount = 0;
let memoryUpdaterActiveCount = 0;

function updateKeepalive(activeCount: number): void {
  if (activeCount > 0 && keepaliveInterval === null) {
    keepaliveInterval = setInterval(() => {
      try {
        chrome.runtime.getPlatformInfo(() => {
          // Consume any runtime.lastError and reset MV3 SW idle timer while jobs are streaming/polling
          void chrome.runtime.lastError;
        });
      } catch {
        // ignore
      }
    }, 20_000);
  } else if (activeCount === 0 && keepaliveInterval !== null) {
    clearInterval(keepaliveInterval);
    keepaliveInterval = null;
  }
}

function refreshKeepalive(): void {
  updateKeepalive(taskManagerActiveCount + memoryUpdaterActiveCount);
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

async function startCompanionTranscribeRequest(
  video: VideoInfo,
  stt: SttSettings,
  force: boolean,
  signal?: AbortSignal
): Promise<CompanionJobResponse> {
  const base = normalizeBaseUrl(stt.companionUrl || 'http://127.0.0.1:18425');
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

  try {
    return await fetchCompanionJson<CompanionJobResponse>(`${base}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
      throw new Error(
        `无法连接本地 STT Companion (${base})，请确认已运行 ./scripts/start-companion.sh`
      );
    }
    throw err;
  }
}

async function pollCompanionJobRequest(
  companionUrl: string,
  jobId: string,
  signal?: AbortSignal
): Promise<CompanionJobResponse> {
  const base = normalizeBaseUrl(companionUrl || 'http://127.0.0.1:18425');
  return fetchCompanionJson<CompanionJobResponse>(
    `${base}/api/jobs/${encodeURIComponent(jobId)}`,
    { signal }
  );
}

async function cancelCompanionJobRequest(companionUrl: string, jobId: string): Promise<void> {
  const base = normalizeBaseUrl(companionUrl || 'http://127.0.0.1:18425');
  try {
    await fetch(`${base}/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
  } catch {
    // Ignore best-effort cancel errors if Companion is offline
  }
}

async function transcribeVoiceAudioViaCompanion(
  audioBase64: string,
  mimeType: string,
  stt: SttSettings
): Promise<{
  text: string;
  language?: string | null;
  engine: 'local' | 'cloud';
  elapsedMs: number;
}> {
  const base = normalizeBaseUrl(stt.companionUrl || 'http://127.0.0.1:18425');
  const bytes = base64ToUint8Array(audioBase64);
  if (bytes.byteLength === 0) {
    throw new Error('录制的音频为空，请重试');
  }

  const cleanMime = mimeType || 'audio/webm';
  const ext = extensionFromAudioMimeType(cleanMime);
  const audioCopy = new Uint8Array(bytes.byteLength);
  audioCopy.set(bytes);
  const blob = new Blob([audioCopy.buffer], { type: cleanMime });

  const form = new FormData();
  form.append('file', blob, `voice_query.${ext}`);
  form.append('engine', stt.engine);
  if (stt.language && stt.language.trim()) {
    form.append('language', stt.language.trim());
  }
  if (stt.localModel && stt.localModel.trim()) {
    form.append('local_model', stt.localModel.trim());
  }
  if (stt.engine === 'cloud') {
    form.append('cloud_base_url', stt.cloudBaseUrl || 'https://api.openai.com/v1');
    form.append('cloud_api_key', stt.cloudApiKey || '');
    form.append('cloud_model', stt.cloudModel || 'whisper-1');
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 90_000);
  try {
    const resp = await fetch(`${base}/api/stt/audio`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    if (!resp.ok) {
      let detail = '';
      try {
        const errJson = (await resp.json()) as { detail?: string; error?: string };
        detail = errJson.detail || errJson.error || '';
      } catch {
        detail = (await resp.text().catch(() => '')).slice(0, 240);
      }
      throw new Error(detail || `Companion 语音识别失败 (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as {
      text?: string;
      language?: string | null;
      engine?: 'local' | 'cloud';
      elapsed_ms?: number;
    };
    return {
      text: (data.text ?? '').trim(),
      language: data.language ?? null,
      engine: data.engine ?? stt.engine,
      elapsedMs: typeof data.elapsed_ms === 'number' ? data.elapsed_ms : 0,
    };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('语音识别超时，请检查 Companion 状态或缩短录音时长');
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
      throw new Error(
        `无法连接本地 STT Companion (${base})，请确认已运行 ./scripts/start-companion.sh`
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchCompanionSubtitlesRequest(
  video: VideoInfo
): Promise<CompanionSubtitlesResponse | null> {
  const settings = await loadSettings().catch(() => null);
  const stt = settings?.stt;
  const base = normalizeBaseUrl(stt?.companionUrl || 'http://127.0.0.1:18425');
  const canonicalUrl = buildCanonicalVideoUrl({
    platform: video.platform,
    rawId: video.rawId,
    bvid: video.bvid,
    aid: video.aid,
    page: video.page,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  try {
    return await fetchCompanionJson<CompanionSubtitlesResponse>(`${base}/api/subtitles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: canonicalUrl,
        video_id: video.videoId,
        platform: video.platform,
        language: stt?.language || null,
        cookies_browser: stt?.cookiesBrowser || null,
      }),
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Background Cache Helpers for Resilient Task Completion
// ---------------------------------------------------------------------------

async function upsertCachedChatMessage(video: VideoInfo, message: ChatMessage): Promise<void> {
  const videoKey = getVideoKey(video);
  const existing = await loadVideoCache(videoKey);
  const prevHistory = existing?.chatHistory ?? [];
  const idx = prevHistory.findIndex((m) => m.id === message.id);
  const nextHistory =
    idx >= 0
      ? prevHistory.map((m, i) => (i === idx ? message : m))
      : [...prevHistory, message];

  const nextEntry: VideoCacheEntry = {
    videoInfo: existing?.videoInfo ?? video,
    transcript: existing?.transcript,
    chatHistory: nextHistory,
    updatedAt: Date.now(),
  };
  await saveVideoCache(videoKey, nextEntry);
}

async function persistCachedTranscript(video: VideoInfo, transcript: TranscriptData): Promise<void> {
  const videoKey = getVideoKey(video);
  const existing = await loadVideoCache(videoKey);
  const existingTracks =
    existing?.transcript && existing.transcript.videoKey === videoKey
      ? existing.transcript.tracks
      : undefined;
  const mergedTranscript: TranscriptData = {
    ...transcript,
    tracks: transcript.tracks ?? existingTracks,
  };
  const nextEntry: VideoCacheEntry = {
    videoInfo: existing?.videoInfo ?? video,
    transcript: mergedTranscript,
    chatHistory: existing?.chatHistory,
    updatedAt: Date.now(),
  };
  await saveVideoCache(videoKey, nextEntry);
}

// ---------------------------------------------------------------------------
// Resilient Per-Tab Background Task Manager
// ---------------------------------------------------------------------------

const taskManager = new BackgroundTaskManager({
  streamLlm: streamChatCompletion,
  startCompanionTranscribe: startCompanionTranscribeRequest,
  pollCompanionJob: pollCompanionJobRequest,
  cancelCompanionJob: cancelCompanionJobRequest,
  persistTranscript: persistCachedTranscript,
  persistAssistantMessage: upsertCachedChatMessage,
  persistSttProgressMessage: upsertCachedChatMessage,
  onActiveCountChange: (count) => {
    taskManagerActiveCount = count;
    refreshKeepalive();
  },
});

const historySynchronizer = new BilibiliHistorySynchronizer({
  loadSettings,
  updateLastHistorySyncAt,
  loadWatchHistory,
  mergeAndSaveCloudHistory,
});

const memoryUpdater = new CompanionMemoryUpdater({
  loadSettings,
  loadVideoCache,
  loadWatchHistory,
  markWatchHistoryMemorySummarized,
  loadCompanionMemory,
  saveCompanionMemory,
  fetchPlatformSubtitles: (video) =>
    video.platform === 'youtube' ? fetchYouTubeSubtitles(video) : fetchBilibiliSubtitles(video),
  fetchBilibiliMaterials: (video) => fetchBilibiliDanmakuAndComments(video),
  streamLlm: streamChatCompletion,
  onActiveCountChange: (count) => {
    memoryUpdaterActiveCount = count;
    refreshKeepalive();
  },
});

// Trigger periodic Bilibili cloud history sync on browser startup (never eagerly on module import)
chrome.runtime?.onStartup?.addListener?.(() => {
  void historySynchronizer.sync({ force: false });
});

// Clean up ONLY when a tab is actually closed (never on tab switch!)
chrome.tabs.onRemoved.addListener((tabId) => {
  taskManager.handleTabRemoved(tabId);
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
// Per-Tab Video Metadata Resolution
// ---------------------------------------------------------------------------

interface MainWorldHydrationResult {
  hydrated: boolean | null;
  hasVueApp: boolean;
  hasRootVnode: boolean;
  sidebarBound: boolean;
}

async function readBilibiliHydrationFromTab(
  tabId: number
): Promise<MainWorldHydrationResult | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const hasVueElementBinding = (el: Element | null): boolean => {
          if (!el) return false;
          const rec = el as unknown as Record<string, unknown>;
          if (
            rec.__vue_app__ ||
            rec._vnode ||
            rec.__vnode ||
            rec.__vueParentComponent ||
            rec.__vue__ ||
            rec._vei
          ) {
            return true;
          }
          // Vue 3.4+ stores event invokers under Symbol('_vei') in production builds
          if (typeof Object.getOwnPropertySymbols === 'function') {
            const syms = Object.getOwnPropertySymbols(el);
            for (const sym of syms) {
              const desc = sym.description ?? '';
              if (desc === '_vei' || desc.includes('vue')) {
                return true;
              }
            }
          }
          return false;
        };

        // Bangumi (/bangumi/play/...) runs on Next.js (#__next) rather than Vue 3 #app
        const isNextJsLayout = Boolean(document.querySelector('#__next'));
        const appCandidates = [
          document.querySelector('#app'),
          document.querySelector('#mirror-vdcon'),
          document.querySelector('#i_cecream'),
        ].filter((el): el is Element => Boolean(el));

        const hasVueRootCandidate = appCandidates.length > 0 && !isNextJsLayout;
        let hasVueApp = false;
        let hasRootVnode = false;
        for (const rootEl of appCandidates) {
          const rec = rootEl as unknown as Record<string, unknown>;
          if (rec.__vue_app__ || rec.__vue__) {
            hasVueApp = true;
          }
          if (rec._vnode || rec.__vue__) {
            hasRootVnode = true;
          }
        }

        const sidebar =
          document.querySelector('.right-container-inner') ||
          document.querySelector('.right-container') ||
          document.querySelector('.plp-r');
        const danmaku = document.querySelector('#danmukuBox');
        const recoList =
          document.querySelector('#reco_list') || document.querySelector('.recommend-list-v1');

        let sidebarBound =
          hasVueElementBinding(sidebar) ||
          hasVueElementBinding(danmaku) ||
          hasVueElementBinding(recoList);

        if (!sidebarBound && sidebar) {
          const nodes = sidebar.querySelectorAll(
            'button, a, .bui-collapse-header, .video-page-card-small, .up-panel-container, .up-info-container, .follow-btn'
          );
          const limit = Math.min(nodes.length, 40);
          for (let i = 0; i < limit; i++) {
            if (hasVueElementBinding(nodes[i])) {
              sidebarBound = true;
              break;
            }
          }
        }

        if (!hasVueRootCandidate) {
          return {
            hydrated: null,
            hasVueApp,
            hasRootVnode,
            sidebarBound,
          };
        }

        const hydrated = hasVueApp && hasRootVnode && (sidebar ? sidebarBound : true);
        return {
          hydrated,
          hasVueApp,
          hasRootVnode,
          sidebarBound,
        };
      },
    });
    const res = results?.[0]?.result;
    return res && typeof res === 'object' ? (res as MainWorldHydrationResult) : null;
  } catch {
    return null;
  }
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
              desc?: string;
              desc_v2?: Array<{ raw_text?: string }>;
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
                desc: vd.desc,
                desc_v2: Array.isArray(vd.desc_v2)
                  ? vd.desc_v2.map((d) => ({ raw_text: d?.raw_text }))
                  : undefined,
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

async function readYouTubePlayerResponseFromTab(tabId: number): Promise<unknown | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        type RawResp = {
          videoDetails?: {
            videoId?: string;
            title?: string;
            author?: string;
            shortDescription?: string;
            lengthSeconds?: string;
          };
          captions?: {
            playerCaptionsTracklistRenderer?: {
              captionTracks?: unknown[];
            };
          };
        };
        const w = window as unknown as {
          ytInitialPlayerResponse?: RawResp;
          ytplayer?: {
            config?: {
              args?: {
                raw_player_response?: RawResp;
              };
            };
          };
        };
        const playerEl = document.getElementById('movie_player') as
          | { getPlayerResponse?: () => RawResp | null }
          | null;
        let liveResp: RawResp | null = null;
        try {
          if (playerEl && typeof playerEl.getPlayerResponse === 'function') {
            liveResp = playerEl.getPlayerResponse();
          }
        } catch {
          liveResp = null;
        }

        const initialResp = w.ytInitialPlayerResponse ?? w.ytplayer?.config?.args?.raw_player_response ?? null;
        // Prefer live movie_player response (always up-to-date after YouTube SPA navigation);
        // if it lacks captionTracks while initialResp matches the same videoId and has them, use initialResp.
        let raw = liveResp ?? initialResp;
        if (
          liveResp &&
          !liveResp.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length &&
          initialResp &&
          initialResp.videoDetails?.videoId &&
          initialResp.videoDetails.videoId === liveResp.videoDetails?.videoId &&
          initialResp.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length
        ) {
          raw = initialResp;
        }

        if (!raw || typeof raw !== 'object') return null;
        return {
          videoDetails: raw.videoDetails
            ? {
                videoId: raw.videoDetails.videoId,
                title: raw.videoDetails.title,
                author: raw.videoDetails.author,
                shortDescription: raw.videoDetails.shortDescription,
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

async function fetchYouTubeTrackBodyInTab(
  tabId: number,
  candidateUrls: string[]
): Promise<string | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [candidateUrls],
      func: async (urls: string[]) => {
        for (const u of urls) {
          try {
            const resp = await fetch(u, { credentials: 'include' });
            if (!resp.ok) continue;
            const text = await resp.text();
            if (text && text.trim().length > 0) {
              return text;
            }
          } catch {
            // Try next candidate URL
          }
        }
        return null;
      },
    });
    const body = results?.[0]?.result;
    return typeof body === 'string' && body.trim().length > 0 ? body : null;
  } catch {
    return null;
  }
}

async function resolveVideoInfoForTab(
  tabId: number,
  url: string,
  domFallback?: {
    title?: string;
    author?: string;
    description?: string;
    duration?: number;
    totalPages?: number;
  }
): Promise<VideoInfo | null> {
  const parsed = parseVideoUrl(url);
  if (!parsed) return null;

  // Periodically sync Bilibili cloud history in background (rate-limited to once per 6h)
  if (parsed.platform === 'bilibili') {
    void historySynchronizer.sync({ force: false });
    const initialState = await readBilibiliInitialStateFromTab(tabId);
    return resolveBilibiliVideoMetadata(parsed, {
      initialState,
      domFallback,
      tabId,
    });
  }

  const pageResp = await readYouTubePlayerResponseFromTab(tabId);
  const verifiedYt = pageResp
    ? extractVerifiedYouTubePlayerResponse(pageResp, parsed.rawId)
    : null;
  const description = sanitizeVideoDescription(verifiedYt?.description || domFallback?.description);

  return {
    platform: 'youtube',
    videoId: parsed.videoId,
    rawId: parsed.rawId,
    title: verifiedYt?.title?.trim() || domFallback?.title || parsed.rawId,
    author: verifiedYt?.author?.trim() || domFallback?.author || '',
    ...(description ? { description } : {}),
    url: buildCanonicalVideoUrl(parsed),
    duration: verifiedYt?.duration ?? domFallback?.duration,
    tabId,
  };
}

// ---------------------------------------------------------------------------
// Tier 1 Platform Subtitle Extraction (YouTube & Bilibili)
// ---------------------------------------------------------------------------

async function fetchTextWithCredentials(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) return null;
    const text = await resp.text();
    return text.trim().length > 0 ? text : null;
  } catch {
    return null;
  }
}

async function fetchYouTubeTrackSegments(
  trackUrl: string,
  tabId?: number
): Promise<TranscriptSegment[]> {
  return fetchYouTubeTrackSegmentsWithFallback(trackUrl, {
    tabId,
    fetchTrackBodyInTab: fetchYouTubeTrackBodyInTab,
    fetchTrackBodyDirect: fetchTextWithCredentials,
  });
}

async function fetchYouTubeSubtitles(video: VideoInfo): Promise<{ transcript?: TranscriptData; hint?: string }> {
  return fetchYouTubeSubtitlesWithFallback(video, {
    readPlayerResponseFromTab: readYouTubePlayerResponseFromTab,
    fetchWatchHtml: fetchTextWithCredentials,
    fetchTrackBodyInTab: fetchYouTubeTrackBodyInTab,
    fetchTrackBodyDirect: fetchTextWithCredentials,
    fetchCompanionSubtitles: fetchCompanionSubtitlesRequest,
  });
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
      ? '当前未登录 B站账号，B站会隐藏大部分 CC / AI 字幕。请先登录 B站后刷新重试，或直接使用语音转文字 (STT) 提取字幕。'
      : '该 B站视频暂无官方 CC 或 AI 字幕，可使用语音转文字 (STT) 提取字幕。';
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

// ---------------------------------------------------------------------------
// Live2D Watch-Together Companion: Danmaku / Script / Direct Cloud TTS
// ---------------------------------------------------------------------------

async function decodeBilibiliDanmakuBuffer(buffer: ArrayBuffer): Promise<string> {
  const utf8Decoder = new TextDecoder('utf-8');
  const direct = utf8Decoder.decode(buffer);
  if (direct.includes('<d ') || direct.includes('<i>')) {
    return direct;
  }
  if (typeof DecompressionStream === 'function') {
    for (const format of ['deflate-raw', 'gzip', 'deflate'] as const) {
      try {
        const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream(format));
        const text = await new Response(stream).text();
        if (text.includes('<d ') || text.includes('<i>')) {
          return text;
        }
      } catch {
        // Try next compression format
      }
    }
  }
  return direct;
}

async function fetchBilibiliDanmakuAndComments(
  video: VideoInfo
): Promise<{ danmakuItems: DanmakuItem[]; hotComments: HotCommentItem[]; description?: string }> {
  if (video.platform !== 'bilibili') {
    return { danmakuItems: [], hotComments: [] };
  }

  let cid = video.cid;
  let aid = video.aid;
  let description = sanitizeVideoDescription(video.description);
  if (!cid || !aid) {
    try {
      const resolved = await resolveBilibiliCid(video);
      cid = cid ?? resolved.cid;
      aid = aid ?? resolved.aid;
    } catch {
      // Best-effort
    }
  }

  if ((!aid || !description) && (video.bvid || aid)) {
    try {
      const query = video.bvid
        ? `bvid=${encodeURIComponent(video.bvid)}`
        : `aid=${encodeURIComponent(aid!)}`;
      const viewResp = await fetch(
        `https://api.bilibili.com/x/web-interface/view?${query}`,
        { credentials: 'include' }
      );
      if (viewResp.ok) {
        const viewJson = (await viewResp.json()) as {
          data?: {
            aid?: number;
            cid?: number;
            desc?: string;
            desc_v2?: Array<{ raw_text?: string }>;
          };
        };
        if (viewJson.data?.aid) aid = String(viewJson.data.aid);
        if (!cid && viewJson.data?.cid) cid = viewJson.data.cid;
        if (!description) {
          const descRaw =
            viewJson.data?.desc ||
            viewJson.data?.desc_v2?.map((d) => d?.raw_text || '').join(' ') ||
            '';
          description = sanitizeVideoDescription(descRaw);
        }
      }
    } catch {
      // Best-effort
    }
  }

  let danmakuItems: DanmakuItem[] = [];
  if (cid) {
    try {
      const dmController = new AbortController();
      const dmTimer = setTimeout(() => dmController.abort(), 8000);
      try {
        const resp = await fetch(`https://comment.bilibili.com/${cid}.xml`, {
          credentials: 'include',
          signal: dmController.signal,
        });
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          const xml = await decodeBilibiliDanmakuBuffer(buf);
          danmakuItems = parseBilibiliDanmakuXml(xml);
        }
      } finally {
        clearTimeout(dmTimer);
      }
    } catch {
      // Best-effort; leave empty if blocked or network fails
    }
  }

  let hotComments: HotCommentItem[] = [];
  if (aid) {
    const replyUrls = [
      `https://api.bilibili.com/x/v2/reply/main?type=1&oid=${encodeURIComponent(aid)}&mode=3&ps=20`,
      `https://api.bilibili.com/x/v2/reply?type=1&oid=${encodeURIComponent(aid)}&sort=2&ps=20`,
    ];
    for (const url of replyUrls) {
      try {
        const cmtController = new AbortController();
        const cmtTimer = setTimeout(() => cmtController.abort(), 5000);
        try {
          const resp = await fetch(url, {
            credentials: 'include',
            headers: { Accept: 'application/json' },
            signal: cmtController.signal,
          });
          if (resp.ok) {
            const json = await resp.json();
            const extracted = extractBilibiliHotComments(json, DEFAULT_TOP_COMMENTS_LIMIT);
            if (extracted.length > 0) {
              hotComments = extracted;
              break;
            }
          }
        } finally {
          clearTimeout(cmtTimer);
        }
      } catch {
        // Try fallback reply endpoint
      }
    }
  }

  return {
    danmakuItems,
    hotComments,
    ...(description ? { description } : {}),
  };
}

async function generateCompanionScriptViaLlm(params: {
  video: VideoInfo;
  provider: Parameters<typeof streamChatCompletion>[0];
  persona: CompanionPersona;
  density?: CompanionDensity;
  mode?: 'danmaku' | 'subtitle';
  description?: string;
  danmakuHighlights: DanmakuHighlight[];
  hotComments: HotCommentItem[];
  transcriptHighlights: TranscriptHighlightWindow[];
  companionMemory?: string;
  recentWatchHistory?: RecentWatchHistoryItem[];
  durationSec?: number;
  singleAdHocAtSec?: number;
}): Promise<CompanionCue[]> {
  if (!params.provider.model.trim()) {
    throw new Error('尚未选择大模型，请在设置中配置 LLM 模型');
  }
  const density: CompanionDensity = params.density ?? 'dense';
  const effDuration = params.durationSec ?? params.video.duration;
  const isSubtitleMode = params.mode === 'subtitle';
  const isAdHoc = typeof params.singleAdHocAtSec === 'number';
  const budget = resolveCompanionScheduleBudget({
    density,
    persona: params.persona,
    durationSec: effDuration,
  });

  // Enrich prompt with persistent companion memory & recent watch history when not provided
  let companionMemory = params.companionMemory;
  let recentWatchHistory = params.recentWatchHistory;
  if (companionMemory === undefined || recentWatchHistory === undefined) {
    const [settings, rawMemory, rawHistory] = await Promise.all([
      loadSettings().catch(() => null),
      loadCompanionMemory().catch(() => ''),
      loadWatchHistory().catch(() => []),
    ]);
    const compact = buildCompactMemoryForCompanionPrompt({
      memoryMarkdown: rawMemory,
      recentHistory: rawHistory,
      currentVideoKey: getVideoKey(params.video),
      memoryEnabled: settings?.companionMemoryEnabled !== false,
    });
    if (companionMemory === undefined) companionMemory = compact.memorySnippet;
    if (recentWatchHistory === undefined) recentWatchHistory = compact.recentWatchHistory;
  }

  const description = params.description ?? params.video.description;
  const messages = isSubtitleMode
    ? buildSubtitleCompanionScriptMessages({
        video: params.video,
        persona: params.persona,
        density,
        description,
        subtitleWindows: params.transcriptHighlights,
        hotComments: params.hotComments,
        companionMemory,
        recentWatchHistory,
        durationSec: effDuration,
      })
    : buildCompanionScriptMessages({
        video: params.video,
        persona: params.persona,
        density,
        description,
        danmakuHighlights: params.danmakuHighlights,
        hotComments: params.hotComments,
        transcriptHighlights: params.transcriptHighlights,
        companionMemory,
        recentWatchHistory,
        durationSec: effDuration,
        singleAdHocAtSec: params.singleAdHocAtSec,
      });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45_000);
  let accumulated = '';
  let streamError: string | null = null;

  try {
    await streamChatCompletion(
      params.provider,
      messages,
      {
        onDelta: (delta) => {
          accumulated += delta;
        },
        onDone: () => {},
        onError: (err) => {
          streamError = err;
        },
      },
      controller.signal
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (streamError) {
    throw new Error(streamError);
  }

  const cues = parseCompanionScriptResponse(accumulated, {
    durationSec: effDuration,
    minGapSec: isAdHoc ? 0 : budget.minGapSec,
    extremeSpikeMinGapSec: isAdHoc || isSubtitleMode ? undefined : budget.extremeSpikeMinGapSec,
    maxCues: isAdHoc ? 1 : budget.maxCues,
    persona: params.persona,
    referenceHighlights: isSubtitleMode ? [] : params.danmakuHighlights,
    idPrefix: isAdHoc
      ? `adhoc_${Math.round(params.singleAdHocAtSec!)}`
      : isSubtitleMode
        ? `sub_cue_${params.persona}`
        : `cue_${params.persona}`,
    isSubtitleContext: isSubtitleMode,
    videoTitle: params.video.title,
  });

  if (cues.length === 0) {
    throw new Error('模型未能生成有效的陪看台词 JSON');
  }
  if (isAdHoc) {
    return cues;
  }
  return ensureOutroCue(cues, {
    video: { ...params.video, description },
    persona: params.persona,
    durationSec: effDuration,
    isSubtitleContext: isSubtitleMode,
  });
}

async function synthesizeCompanionTtsDirect(params: {
  text: string;
  provider: TtsProvider;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  speed?: number;
}): Promise<{ audioBase64: string; contentType: string; cacheStatus: string }> {
  let effectiveProvider = params.provider;
  let effectiveApiKey = (params.apiKey ?? '').trim();
  let effectiveBaseUrl = params.baseUrl;
  let effectiveModel = params.model;
  let effectiveVoice = params.voice;
  let effectiveSpeed = params.speed;

  // Preserve Ark key-reuse logic even if a caller omits apiKey in the message
  if (!effectiveApiKey) {
    const settings = await loadSettings().catch(() => null);
    if (settings) {
      const resolved = resolveEffectiveTtsConfig(
        {
          ...settings.live2dCompanion,
          ttsProvider: params.provider ?? settings.live2dCompanion.ttsProvider,
        },
        settings.stt
      );
      effectiveProvider = resolved.provider;
      effectiveApiKey = resolved.apiKey;
      effectiveBaseUrl = effectiveBaseUrl ?? resolved.baseUrl;
      effectiveModel = effectiveModel ?? resolved.model;
      effectiveVoice = effectiveVoice ?? resolved.voice;
      effectiveSpeed = effectiveSpeed ?? resolved.speed;
    }
  }

  const res = await synthesizeCloudTts({
    text: params.text,
    provider: effectiveProvider,
    baseUrl: effectiveBaseUrl,
    apiKey: effectiveApiKey,
    model: effectiveModel,
    voice: effectiveVoice,
    speed: effectiveSpeed,
    format: 'mp3',
  });

  return {
    audioBase64: res.audioBase64,
    contentType: res.contentType,
    cacheStatus: res.cacheStatus,
  };
}

async function fetchSpecificTrack(video: VideoInfo, track: SubtitleTrack): Promise<TranscriptSegment[]> {
  if (video.platform === 'youtube') {
    const segs = await fetchYouTubeTrackSegments(track.url, video.tabId);
    if (segs.length === 0) {
      throw new Error('所选 YouTube 字幕轨道内容为空');
    }
    return segs;
  }
  const resp = await fetch(track.url);
  if (!resp.ok) {
    throw new Error(`拉取字幕轨道失败 (HTTP ${resp.status})`);
  }
  return parseBilibiliSubtitleBody(await resp.json());
}

// ---------------------------------------------------------------------------
// Runtime Message Router
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((rawMessage: BackgroundRequest, sender, sendResponse) => {
  if (!rawMessage || typeof rawMessage !== 'object') return false;
  const senderTabId = sender.tab?.id;

  if (rawMessage.type === 'RESOLVE_TAB_VIDEO') {
    if (!senderTabId) {
      sendResponse({ ok: false, error: '无法确定当前标签页 ID' });
      return false;
    }
    resolveVideoInfoForTab(senderTabId, rawMessage.url, rawMessage.domFallback)
      .then((video) => sendResponse({ ok: true, video }))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  if (rawMessage.type === 'VIDEO_NAVIGATED') {
    if (senderTabId !== undefined) {
      taskManager.handleTabVideoChanged(senderTabId, rawMessage.videoKey);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (rawMessage.type === 'FETCH_PLATFORM_SUBTITLES') {
    const videoWithTab: VideoInfo = {
      ...rawMessage.video,
      tabId: rawMessage.video.tabId ?? senderTabId,
    };
    (async () => {
      try {
        const result =
          videoWithTab.platform === 'youtube'
            ? await fetchYouTubeSubtitles(videoWithTab)
            : await fetchBilibiliSubtitles(videoWithTab);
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
    const videoWithTab: VideoInfo = {
      ...rawMessage.video,
      tabId: rawMessage.video.tabId ?? senderTabId,
    };
    (async () => {
      try {
        const segments = await fetchSpecificTrack(videoWithTab, rawMessage.track);
        sendResponse({
          ok: true,
          transcript: {
            videoKey: getVideoKey(videoWithTab),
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

  if (rawMessage.type === 'CHECK_BILIBILI_HYDRATION') {
    if (senderTabId === undefined) {
      sendResponse({ ok: false, hydrated: null });
      return false;
    }
    readBilibiliHydrationFromTab(senderTabId)
      .then((res) => {
        if (!res) {
          sendResponse({ ok: true, hydrated: null });
          return;
        }
        sendResponse({
          ok: true,
          hydrated: res.hydrated,
          hasVueApp: res.hasVueApp,
          hasRootVnode: res.hasRootVnode,
          sidebarBound: res.sidebarBound,
        });
      })
      .catch(() => sendResponse({ ok: true, hydrated: null }));
    return true;
  }

  if (rawMessage.type === 'TEST_LLM_PROVIDER') {
    fetchProviderModels(rawMessage.provider)
      .then((res) => sendResponse({ ok: true, models: res.models, latencyMs: res.latencyMs }))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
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

  if (rawMessage.type === 'COMPANION_CLEAR_CACHE') {
    const base = normalizeBaseUrl(rawMessage.companionUrl || 'http://127.0.0.1:18425');
    fetchCompanionJson<{ cleared: number }>(`${base}/api/cache`, { method: 'DELETE' })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  if (rawMessage.type === 'START_LLM_JOB') {
    const tabId = senderTabId ?? rawMessage.video.tabId ?? -1;
    if (tabId < 0) {
      sendResponse({ ok: false, error: '无法确定当前标签页 ID' });
      return false;
    }
    const job = taskManager.startLlmJob({
      tabId,
      requestId: rawMessage.requestId,
      video: { ...rawMessage.video, tabId },
      provider: rawMessage.provider,
      messages: rawMessage.messages,
      assistantMessageId: rawMessage.assistantMessageId,
      userMessageId: rawMessage.userMessageId,
      actionKind: rawMessage.actionKind,
    });
    sendResponse({ ok: true, job });
    return false;
  }

  if (rawMessage.type === 'CANCEL_LLM_JOB') {
    if (senderTabId !== undefined) {
      taskManager.cancelLlmJob(senderTabId, rawMessage.videoKey, rawMessage.requestId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (rawMessage.type === 'START_STT_JOB') {
    const tabId = senderTabId ?? rawMessage.video.tabId ?? -1;
    if (tabId < 0) {
      sendResponse({ ok: false, error: '无法确定当前标签页 ID' });
      return false;
    }
    const job = taskManager.startSttJob({
      tabId,
      video: { ...rawMessage.video, tabId },
      stt: rawMessage.stt,
      force: rawMessage.force,
      progressMessageId: rawMessage.progressMessageId,
      autoFollowUp: rawMessage.autoFollowUp,
    });
    sendResponse({ ok: true, job });
    return false;
  }

  if (rawMessage.type === 'CANCEL_STT_JOB') {
    if (senderTabId !== undefined) {
      taskManager.cancelSttJob(senderTabId, rawMessage.videoKey);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (rawMessage.type === 'GET_TAB_JOB_STATE') {
    if (senderTabId === undefined) {
      sendResponse({ ok: false, error: '无法确定当前标签页 ID' });
      return false;
    }
    const state = taskManager.getTabJobState(senderTabId, rawMessage.videoKey);
    sendResponse({ ok: true, state });
    return false;
  }

  if (rawMessage.type === 'CLEAR_SETTLED_JOBS') {
    if (senderTabId !== undefined) {
      taskManager.clearSettledJobs(senderTabId, rawMessage.videoKey);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (rawMessage.type === 'CAPTURE_VISIBLE_TAB') {
    const windowId = sender.tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT;
    chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 82 }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError?.message || '无法截取当前标签页画面',
        });
        return;
      }
      sendResponse({ ok: true, dataUrl });
    });
    return true;
  }

  if (rawMessage.type === 'TRANSCRIBE_VOICE_AUDIO') {
    transcribeVoiceAudioViaCompanion(rawMessage.audioBase64, rawMessage.mimeType, rawMessage.stt)
      .then((res) =>
        sendResponse({
          ok: true,
          text: res.text,
          language: res.language,
          engine: res.engine,
          elapsedMs: res.elapsedMs,
        })
      )
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'FETCH_COMPANION_MATERIALS') {
    fetchBilibiliDanmakuAndComments(rawMessage.video)
      .then((res) =>
        sendResponse({
          ok: true,
          danmakuItems: res.danmakuItems,
          hotComments: res.hotComments,
          description: res.description,
        })
      )
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'GENERATE_COMPANION_SCRIPT') {
    generateCompanionScriptViaLlm({
      video: rawMessage.video,
      provider: rawMessage.provider,
      persona: rawMessage.persona,
      density: rawMessage.density,
      mode: rawMessage.mode,
      description: rawMessage.description,
      danmakuHighlights: rawMessage.danmakuHighlights,
      hotComments: rawMessage.hotComments,
      transcriptHighlights: rawMessage.transcriptHighlights,
      companionMemory: rawMessage.companionMemory,
      recentWatchHistory: rawMessage.recentWatchHistory,
      durationSec: rawMessage.durationSec,
      singleAdHocAtSec: rawMessage.singleAdHocAtSec,
    })
      .then((cues) => sendResponse({ ok: true, cues }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'SYNC_BILIBILI_HISTORY') {
    historySynchronizer
      .sync({ force: rawMessage.force })
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          syncedCount: 0,
          totalCount: 0,
          lastSyncAt: null,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'TRIGGER_COMPANION_MEMORY_UPDATE') {
    memoryUpdater
      .triggerUpdate({
        video: rawMessage.video,
        watchedActiveSec: rawMessage.watchedActiveSec,
        hotComments: rawMessage.hotComments,
        danmakuHighlights: rawMessage.danmakuHighlights,
        transcriptSegments: rawMessage.transcriptSegments,
      })
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          updated: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  if (rawMessage.type === 'SYNTHESIZE_COMPANION_TTS') {
    synthesizeCompanionTtsDirect({
      text: rawMessage.text,
      provider: rawMessage.provider,
      baseUrl: rawMessage.baseUrl,
      apiKey: rawMessage.apiKey,
      model: rawMessage.model,
      voice: rawMessage.voice,
      speed: rawMessage.speed,
    })
      .then((res) =>
        sendResponse({
          ok: true,
          audioBase64: res.audioBase64,
          contentType: res.contentType,
          cacheStatus: res.cacheStatus,
        })
      )
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    return true;
  }

  return false;
});

// ---------------------------------------------------------------------------
// Long-Lived Per-Tab Event Channel (`videosider-tab-channel`)
// Disconnecting NEVER aborts in-flight LLM streams or STT jobs!
// ---------------------------------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'videosider-tab-channel') return;

  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) {
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
    });
    return;
  }

  let attachedVideoKey: string | null = null;
  const emitter: PortEmitter = (event: TabChannelServerEvent) => {
    port.postMessage(event);
  };

  port.onMessage.addListener((msg: TabChannelClientMessage) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'PING') {
      try {
        port.postMessage({ type: 'PONG' });
      } catch {
        // ignore
      }
      return;
    }

    if (msg.type === 'ATTACH') {
      if (attachedVideoKey && attachedVideoKey !== msg.videoKey) {
        taskManager.detachSubscriber(tabId, attachedVideoKey, emitter);
      }
      attachedVideoKey = msg.videoKey;
      taskManager.attachSubscriber(tabId, msg.videoKey, emitter);
      return;
    }

    if (msg.type === 'SYNC_STATE') {
      if (attachedVideoKey !== msg.videoKey) {
        if (attachedVideoKey) {
          taskManager.detachSubscriber(tabId, attachedVideoKey, emitter);
        }
        attachedVideoKey = msg.videoKey;
        taskManager.attachSubscriber(tabId, msg.videoKey, emitter);
      } else {
        const state = taskManager.getTabJobState(tabId, msg.videoKey);
        try {
          port.postMessage({ type: 'STATE_SYNC', state });
        } catch {
          // ignore
        }
      }
    }
  });

  port.onDisconnect.addListener(() => {
    // Always consume chrome.runtime.lastError (e.g. page moved into Chrome bfcache)
    // so Chrome never reports "Unchecked runtime.lastError" on chrome://extensions.
    void chrome.runtime.lastError;
    if (attachedVideoKey) {
      // ONLY detach the port subscriber; running LLM/STT jobs keep executing & buffering!
      taskManager.detachSubscriber(tabId, attachedVideoKey, emitter);
      attachedVideoKey = null;
    }
  });
});
