import type {
  CompanionCue,
} from './companionPlanner';
import type {
  DanmakuHighlight,
  DanmakuItem,
  HotCommentItem,
  TranscriptHighlightWindow,
} from './danmaku';
import type { CompanionDensity, CompanionPersona, TtsProvider } from './live2dSettings';
import type {
  ChatActionKind,
  CompanionHealthResponse,
  LlmJobSnapshot,
  LlmMessage,
  ProviderProfile,
  SttAutoFollowUp,
  SttEngine,
  SttJobSnapshot,
  SttSettings,
  SubtitleTrack,
  TabJobsState,
  TranscriptData,
  TranscriptSegment,
  VideoInfo,
} from './types';
import type { RecentWatchHistoryItem } from './watchHistory';

export type BackgroundRequest =
  | {
      type: 'RESOLVE_TAB_VIDEO';
      url: string;
      domFallback?: {
        title?: string;
        author?: string;
        description?: string;
        duration?: number;
        totalPages?: number;
      };
    }
  | {
      type: 'VIDEO_NAVIGATED';
      videoKey: string | null;
    }
  | { type: 'FETCH_PLATFORM_SUBTITLES'; video: VideoInfo }
  | { type: 'FETCH_SUBTITLE_TRACK'; video: VideoInfo; track: SubtitleTrack }
  | { type: 'TEST_LLM_PROVIDER'; provider: ProviderProfile }
  | { type: 'COMPANION_HEALTH'; companionUrl: string }
  | { type: 'COMPANION_CLEAR_CACHE'; companionUrl: string }
  | {
      type: 'START_LLM_JOB';
      requestId: string;
      video: VideoInfo;
      provider: ProviderProfile;
      messages: LlmMessage[];
      userMessageId?: string;
      assistantMessageId: string;
      actionKind?: ChatActionKind;
    }
  | {
      type: 'CANCEL_LLM_JOB';
      videoKey: string;
      requestId?: string;
    }
  | {
      type: 'START_STT_JOB';
      video: VideoInfo;
      stt: SttSettings;
      force?: boolean;
      progressMessageId?: string;
      autoFollowUp?: SttAutoFollowUp;
    }
  | {
      type: 'CANCEL_STT_JOB';
      videoKey: string;
    }
  | {
      type: 'GET_TAB_JOB_STATE';
      videoKey: string;
    }
  | {
      type: 'CLEAR_SETTLED_JOBS';
      videoKey: string;
    }
  | {
      type: 'CAPTURE_VISIBLE_TAB';
    }
  | {
      type: 'TRANSCRIBE_VOICE_AUDIO';
      audioBase64: string;
      mimeType: string;
      stt: SttSettings;
    }
  | {
      type: 'FETCH_COMPANION_MATERIALS';
      video: VideoInfo;
    }
  | {
      type: 'GENERATE_COMPANION_SCRIPT';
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
    }
  | {
      type: 'SYNC_BILIBILI_HISTORY';
      force?: boolean;
    }
  | {
      type: 'TRIGGER_COMPANION_MEMORY_UPDATE';
      video: VideoInfo;
      watchedActiveSec: number;
      hotComments?: HotCommentItem[];
      danmakuHighlights?: DanmakuHighlight[];
      transcriptSegments?: TranscriptSegment[];
    }
  | {
      type: 'SYNTHESIZE_COMPANION_TTS';
      companionUrl?: string;
      text: string;
      provider: TtsProvider;
      baseUrl?: string;
      apiKey: string;
      model?: string;
      voice?: string;
      speed?: number;
    }
  | {
      type: 'CHECK_BILIBILI_HYDRATION';
    };

export interface BilibiliHydrationCheckResponse {
  ok: boolean;
  /**
   * - `true`: Vue app + root vnode + right-sidebar Vue bindings verified in MAIN world
   * - `false`: Vue watch page `#app` detected, but Vue has NOT finished hydrating yet
   * - `null`: Non-Vue layout (e.g. Next.js Bangumi) or probe unavailable
   */
  hydrated: boolean | null;
  hasVueApp?: boolean;
  hasRootVnode?: boolean;
  sidebarBound?: boolean;
}

export type ContentScriptCommand =
  | { type: 'TOGGLE_FLOATING_CARD' }
  | { type: 'OPEN_FLOATING_CARD' }
  | { type: 'URL_CHANGED'; url: string };

export interface SubtitleFetchResponse {
  ok: boolean;
  transcript?: TranscriptData;
  hint?: string;
  error?: string;
}

export interface TestProviderResponse {
  ok: boolean;
  models?: string[];
  latencyMs?: number;
  error?: string;
}

export interface CompanionHealthResult {
  ok: boolean;
  data?: CompanionHealthResponse;
  error?: string;
}

export interface StartLlmJobResponse {
  ok: boolean;
  job?: LlmJobSnapshot;
  error?: string;
}

export interface StartSttJobResponse {
  ok: boolean;
  job?: SttJobSnapshot;
  error?: string;
}

export interface TabJobStateResponse {
  ok: boolean;
  state?: TabJobsState;
  error?: string;
}

export interface CaptureVisibleTabResponse {
  ok: boolean;
  dataUrl?: string;
  error?: string;
}

export interface TranscribeVoiceAudioResponse {
  ok: boolean;
  text?: string;
  language?: string | null;
  engine?: SttEngine;
  elapsedMs?: number;
  error?: string;
}

export interface CompanionMaterialsResponse {
  ok: boolean;
  danmakuItems?: DanmakuItem[];
  hotComments?: HotCommentItem[];
  description?: string;
  error?: string;
}

export interface SyncBilibiliHistoryResponse {
  ok: boolean;
  syncedCount: number;
  totalCount: number;
  skipped?: 'disabled' | 'recent' | 'not_logged_in' | 'in_flight';
  lastSyncAt: number | null;
  error?: string;
}

export interface TriggerCompanionMemoryUpdateResponse {
  ok: boolean;
  updated?: boolean;
  skipped?: string;
  error?: string;
}

export interface CompanionScriptResponse {
  ok: boolean;
  cues?: CompanionCue[];
  error?: string;
}

export interface CompanionTtsResponse {
  ok: boolean;
  audioBase64?: string;
  contentType?: string;
  cacheStatus?: string;
  error?: string;
}

/**
 * Long-lived per-tab port (`videosider-tab-channel`) used to receive live
 * buffered LLM stream chunks and STT job progress updates without aborting
 * on disconnect or tab switches.
 */
export type TabChannelClientMessage =
  | { type: 'ATTACH'; videoKey: string }
  | { type: 'SYNC_STATE'; videoKey: string }
  | { type: 'PING' };

export type TabChannelServerEvent =
  | { type: 'STATE_SYNC'; state: TabJobsState }
  | { type: 'LLM_JOB_UPDATE'; job: LlmJobSnapshot }
  | { type: 'STT_JOB_UPDATE'; job: SttJobSnapshot }
  | { type: 'PONG' };
