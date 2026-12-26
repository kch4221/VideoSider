import type {
  CompanionHealthResponse,
  CompanionJobResponse,
  LlmMessage,
  ProviderProfile,
  SttSettings,
  SubtitleTrack,
  TranscriptData,
  VideoInfo,
} from './types';

export type BackgroundRequest =
  | { type: 'OPEN_SIDE_PANEL' }
  | { type: 'VIDEO_CHANGED'; video: VideoInfo | null }
  | { type: 'GET_ACTIVE_VIDEO' }
  | { type: 'SEEK_ACTIVE_VIDEO'; seconds: number; tabId?: number }
  | { type: 'GET_PLAYBACK_TIME'; tabId?: number }
  | { type: 'FETCH_PLATFORM_SUBTITLES'; video: VideoInfo }
  | { type: 'FETCH_SUBTITLE_TRACK'; video: VideoInfo; track: SubtitleTrack }
  | { type: 'TEST_LLM_PROVIDER'; provider: ProviderProfile }
  | { type: 'COMPANION_HEALTH'; companionUrl: string }
  | {
      type: 'COMPANION_START_TRANSCRIBE';
      video: VideoInfo;
      stt: SttSettings;
      force?: boolean;
    }
  | { type: 'COMPANION_POLL_JOB'; companionUrl: string; jobId: string }
  | { type: 'COMPANION_CLEAR_CACHE'; companionUrl: string };

export interface PlaybackTimeResponse {
  ok: boolean;
  currentTime: number;
  duration: number;
  paused: boolean;
}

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

export interface CompanionJobResult {
  ok: boolean;
  data?: CompanionJobResponse;
  error?: string;
}

export type StreamPortRequest =
  | {
      type: 'START_STREAM';
      requestId: string;
      provider: ProviderProfile;
      messages: LlmMessage[];
    }
  | {
      type: 'ABORT_STREAM';
      requestId: string;
    };

export type StreamPortEvent =
  | { type: 'DELTA'; requestId: string; text: string }
  | { type: 'DONE'; requestId: string }
  | { type: 'ERROR'; requestId: string; error: string };
