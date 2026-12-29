import type {
  BackgroundRequest,
  CaptureVisibleTabResponse,
  CompanionHealthResult,
  CompanionMaterialsResponse,
  CompanionScriptResponse,
  CompanionTtsResponse,
  StartLlmJobResponse,
  StartSttJobResponse,
  SubtitleFetchResponse,
  SyncBilibiliHistoryResponse,
  TabChannelClientMessage,
  TabChannelServerEvent,
  TabJobStateResponse,
  TestProviderResponse,
  TranscribeVoiceAudioResponse,
  TriggerCompanionMemoryUpdateResponse,
} from '../shared/messages';
import type {
  DanmakuHighlight,
  HotCommentItem,
  TranscriptHighlightWindow,
} from '../shared/danmaku';
import type { CompanionDensity, CompanionPersona, TtsProvider } from '../shared/live2dSettings';
import type {
  ChatActionKind,
  LlmMessage,
  ProviderProfile,
  SttAutoFollowUp,
  SttSettings,
  SubtitleTrack,
  TranscriptSegment,
  VideoInfo,
} from '../shared/types';
import type { RecentWatchHistoryItem } from '../shared/watchHistory';

function sendBg<T>(message: BackgroundRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response: T) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(response);
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function resolveTabVideo(
  url: string,
  domFallback?: {
    title?: string;
    author?: string;
    description?: string;
    duration?: number;
    totalPages?: number;
  }
): Promise<VideoInfo | null> {
  const resp = await sendBg<{ ok: boolean; video?: VideoInfo | null }>({
    type: 'RESOLVE_TAB_VIDEO',
    url,
    domFallback,
  });
  return resp?.ok ? (resp.video ?? null) : null;
}

export async function notifyVideoNavigated(videoKey: string | null): Promise<void> {
  try {
    await sendBg<{ ok: boolean }>({ type: 'VIDEO_NAVIGATED', videoKey });
  } catch {
    // Ignore transient context errors during navigation
  }
}

export async function fetchPlatformSubtitles(video: VideoInfo): Promise<SubtitleFetchResponse> {
  return sendBg<SubtitleFetchResponse>({
    type: 'FETCH_PLATFORM_SUBTITLES',
    video,
  });
}

export async function fetchSubtitleTrack(
  video: VideoInfo,
  track: SubtitleTrack
): Promise<SubtitleFetchResponse> {
  return sendBg<SubtitleFetchResponse>({
    type: 'FETCH_SUBTITLE_TRACK',
    video,
    track,
  });
}

export async function testLlmProvider(provider: ProviderProfile): Promise<TestProviderResponse> {
  return sendBg<TestProviderResponse>({
    type: 'TEST_LLM_PROVIDER',
    provider,
  });
}

export async function checkCompanionHealth(companionUrl: string): Promise<CompanionHealthResult> {
  return sendBg<CompanionHealthResult>({
    type: 'COMPANION_HEALTH',
    companionUrl,
  });
}

export async function clearCompanionCache(
  companionUrl: string
): Promise<{ ok: boolean; data?: { cleared: number }; error?: string }> {
  return sendBg({
    type: 'COMPANION_CLEAR_CACHE',
    companionUrl,
  });
}

export async function startBackgroundLlmJob(params: {
  requestId: string;
  video: VideoInfo;
  provider: ProviderProfile;
  messages: LlmMessage[];
  assistantMessageId: string;
  userMessageId?: string;
  actionKind?: ChatActionKind;
}): Promise<StartLlmJobResponse> {
  return sendBg<StartLlmJobResponse>({
    type: 'START_LLM_JOB',
    ...params,
  });
}

export async function cancelBackgroundLlmJob(
  videoKey: string,
  requestId?: string
): Promise<void> {
  await sendBg<{ ok: boolean }>({
    type: 'CANCEL_LLM_JOB',
    videoKey,
    requestId,
  });
}

export async function startBackgroundSttJob(params: {
  video: VideoInfo;
  stt: SttSettings;
  force?: boolean;
  progressMessageId?: string;
  autoFollowUp?: SttAutoFollowUp;
}): Promise<StartSttJobResponse> {
  return sendBg<StartSttJobResponse>({
    type: 'START_STT_JOB',
    ...params,
  });
}

export async function cancelBackgroundSttJob(videoKey: string): Promise<void> {
  await sendBg<{ ok: boolean }>({
    type: 'CANCEL_STT_JOB',
    videoKey,
  });
}

export async function getTabJobState(videoKey: string): Promise<TabJobStateResponse> {
  return sendBg<TabJobStateResponse>({
    type: 'GET_TAB_JOB_STATE',
    videoKey,
  });
}

export async function clearSettledTabJobs(videoKey: string): Promise<void> {
  try {
    await sendBg<{ ok: boolean }>({
      type: 'CLEAR_SETTLED_JOBS',
      videoKey,
    });
  } catch {
    // ignore
  }
}

export async function captureVisibleTabFrame(): Promise<string | null> {
  try {
    const resp = await sendBg<CaptureVisibleTabResponse>({
      type: 'CAPTURE_VISIBLE_TAB',
    });
    return resp?.ok && resp.dataUrl ? resp.dataUrl : null;
  } catch {
    return null;
  }
}

export async function transcribeVoiceAudio(params: {
  audioBase64: string;
  mimeType: string;
  stt: SttSettings;
}): Promise<TranscribeVoiceAudioResponse> {
  return sendBg<TranscribeVoiceAudioResponse>({
    type: 'TRANSCRIBE_VOICE_AUDIO',
    ...params,
  });
}

export async function fetchCompanionMaterials(
  video: VideoInfo
): Promise<CompanionMaterialsResponse> {
  return sendBg<CompanionMaterialsResponse>({
    type: 'FETCH_COMPANION_MATERIALS',
    video,
  });
}

export async function generateCompanionScript(params: {
  video: VideoInfo;
  provider: ProviderProfile;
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
}): Promise<CompanionScriptResponse> {
  return sendBg<CompanionScriptResponse>({
    type: 'GENERATE_COMPANION_SCRIPT',
    ...params,
  });
}

export async function syncBilibiliHistory(force = false): Promise<SyncBilibiliHistoryResponse> {
  return sendBg<SyncBilibiliHistoryResponse>({
    type: 'SYNC_BILIBILI_HISTORY',
    force,
  });
}

export async function triggerCompanionMemoryUpdate(params: {
  video: VideoInfo;
  watchedActiveSec: number;
  hotComments?: HotCommentItem[];
  danmakuHighlights?: DanmakuHighlight[];
  transcriptSegments?: TranscriptSegment[];
}): Promise<TriggerCompanionMemoryUpdateResponse> {
  return sendBg<TriggerCompanionMemoryUpdateResponse>({
    type: 'TRIGGER_COMPANION_MEMORY_UPDATE',
    ...params,
  });
}

export async function synthesizeCompanionTts(params: {
  companionUrl?: string;
  text: string;
  provider: TtsProvider;
  baseUrl?: string;
  apiKey: string;
  model?: string;
  voice?: string;
  speed?: number;
}): Promise<CompanionTtsResponse> {
  return sendBg<CompanionTtsResponse>({
    type: 'SYNTHESIZE_COMPANION_TTS',
    ...params,
  });
}

export interface TabChannelHandle {
  syncNow: () => void;
  dispose: () => void;
}

export interface ConnectTabChannelOptions {
  /** Optional window-like target for `pagehide` / `pageshow` bfcache lifecycle hooks (defaults to `window`) */
  eventTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
}

/**
 * Connects a resilient per-tab channel (`videosider-tab-channel`) to receive live
 * buffered LLM stream chunks and STT updates.
 * - Consumes `chrome.runtime.lastError` inside `port.onDisconnect` so Chrome never logs
 *   `Unchecked runtime.lastError` on bfcache or Service Worker idle teardown.
 * - Cleanly disconnects on `pagehide` before entering Chrome's back/forward cache (bfcache)
 *   and immediately reconnects & syncs active jobs on `pageshow` (`event.persisted`).
 * - Automatically reconnects if the MV3 Service Worker or port disconnects, and snaps
 *   immediately on `syncNow()` (e.g. on `visibilitychange` returning to `visible`).
 */
export function connectTabChannel(
  videoKey: string,
  onEvent: (event: TabChannelServerEvent) => void,
  options?: ConnectTabChannelOptions
): TabChannelHandle {
  let disposed = false;
  let suspendedForBfcache = false;
  let port: chrome.runtime.Port | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const eventTarget =
    options?.eventTarget !== undefined
      ? options.eventTarget
      : typeof window !== 'undefined'
        ? window
        : null;

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const post = (msg: TabChannelClientMessage) => {
    try {
      port?.postMessage(msg);
    } catch {
      // Port closed; reconnect path will recover
    }
  };

  const connect = () => {
    if (disposed || suspendedForBfcache) return;
    try {
      if (!chrome.runtime?.id) return;
      const nextPort = chrome.runtime.connect({ name: 'videosider-tab-channel' });
      port = nextPort;
      reconnectAttempt = 0;

      nextPort.onMessage.addListener((event: TabChannelServerEvent) => {
        if (disposed) return;
        onEvent(event);
      });

      nextPort.onDisconnect.addListener(() => {
        // Explicitly read chrome.runtime.lastError so Chrome never logs
        // "Unchecked runtime.lastError" on bfcache or SW teardown.
        try {
          void chrome.runtime?.lastError;
        } catch {
          // ignore
        }
        if (port === nextPort) {
          port = null;
        }
        if (disposed || suspendedForBfcache) return;
        try {
          if (!chrome.runtime?.id) return;
        } catch {
          return;
        }
        // Bounded exponential backoff; tab visibilitychange / pageshow also triggers immediate reconnect
        const delayMs = Math.min(10_000, 600 * 2 ** Math.min(reconnectAttempt, 4));
        reconnectAttempt += 1;
        clearReconnectTimer();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delayMs);
      });

      post({ type: 'ATTACH', videoKey });
    } catch {
      // Extension context unavailable
    }
  };

  const handlePageHide = () => {
    if (disposed) return;
    suspendedForBfcache = true;
    clearReconnectTimer();
    if (port) {
      const closingPort = port;
      port = null;
      try {
        closingPort.disconnect();
      } catch {
        // ignore
      }
    }
  };

  const handlePageShow = (event: Event) => {
    if (disposed) return;
    const persisted = Boolean((event as PageTransitionEvent).persisted);
    if (!persisted && !suspendedForBfcache) return;
    suspendedForBfcache = false;
    reconnectAttempt = 0;
    clearReconnectTimer();
    if (!port) {
      connect();
    } else {
      post({ type: 'SYNC_STATE', videoKey });
    }
  };

  if (eventTarget) {
    try {
      eventTarget.addEventListener('pagehide', handlePageHide);
      eventTarget.addEventListener('pageshow', handlePageShow);
    } catch {
      // ignore
    }
  }

  connect();

  return {
    syncNow: () => {
      if (disposed) return;
      suspendedForBfcache = false;
      if (!port) {
        clearReconnectTimer();
        reconnectAttempt = 0;
        connect();
      } else {
        post({ type: 'SYNC_STATE', videoKey });
      }
    },
    dispose: () => {
      disposed = true;
      suspendedForBfcache = false;
      clearReconnectTimer();
      if (eventTarget) {
        try {
          eventTarget.removeEventListener('pagehide', handlePageHide);
          eventTarget.removeEventListener('pageshow', handlePageShow);
        } catch {
          // ignore
        }
      }
      if (port) {
        const closingPort = port;
        port = null;
        try {
          closingPort.disconnect();
        } catch {
          // ignore
        }
      }
    },
  };
}
