export type Platform = 'youtube' | 'bilibili';

export type TranscriptSource =
  | 'youtube-official'
  | 'youtube-auto'
  | 'bilibili-cc'
  | 'bilibili-ai'
  | 'local-mlx-whisper'
  | 'cloud-stt';

export interface SubtitleTrack {
  id: string;
  label: string;
  languageCode: string;
  url: string;
  isAuto?: boolean;
  source: TranscriptSource;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface VideoInfo {
  platform: Platform;
  /** Canonical ID including multi-part page for Bilibili, e.g. BV1xx_p2 */
  videoId: string;
  /** Raw ID without page suffix, e.g. BV1xx or YouTube 11-char ID */
  rawId: string;
  bvid?: string;
  aid?: string;
  cid?: number;
  page?: number;
  totalPages?: number;
  title: string;
  author: string;
  description?: string;
  url: string;
  duration?: number;
  tabId?: number;
}

export interface TranscriptData {
  videoKey: string;
  segments: TranscriptSegment[];
  source: TranscriptSource;
  sourceLabel: string;
  language?: string;
  tracks?: SubtitleTrack[];
  activeTrackId?: string;
  fetchedAt: number;
  hint?: string;
}

export type ChatActionKind = 'summarize_video' | 'chapter_outline' | 'explain_recent' | 'custom';

export interface PlaybackContext {
  currentTime: number;
  duration?: number;
  paused?: boolean;
}

export interface ChatImageAttachment {
  dataUrl: string;
  timestampSec?: number;
  source?: 'auto_pause' | 'manual';
  isAutoCaptured?: boolean;
  width?: number;
  height?: number;
}

export interface PendingChatAction {
  action: ChatActionKind;
  /** Short user-facing label displayed in the user's chat bubble */
  displayText: string;
  /** Full prompt text sent to the LLM when executing */
  promptText: string;
  /** Optional playback position snapshot captured when the user sent the message */
  playbackContext?: PlaybackContext;
  /** Optional attached video frame(s) captured when the user sent the message */
  images?: ChatImageAttachment[];
}

export type ChatMessageKind = 'text' | 'stt_prompt' | 'stt_progress';

export type SttPromptReasonKind = 'missing_subtitles' | 'incomplete_subtitles';

export interface SttPromptPayload {
  pendingAction: PendingChatAction;
  resolution?: 'accepted_stt' | 'bypassed_direct' | 'bypassed_existing_subtitles';
  hint?: string;
  reasonKind?: SttPromptReasonKind;
  qualityReason?: string;
  sourceLabel?: string;
}

export type SttJobLifecycleStatus = CompanionJobStatus | 'submitting' | 'cancelled';

export interface SttProgressPayload {
  jobId?: string;
  status: SttJobLifecycleStatus;
  progress: number;
  message: string;
  engine: SttEngine;
  chunkCurrent?: number | null;
  chunkTotal?: number | null;
  concurrency?: number | null;
  elapsedSec: number;
  error?: string | null;
  segmentCount?: number;
  sourceLabel?: string;
  pendingAction?: PendingChatAction;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  kind?: ChatMessageKind;
  images?: ChatImageAttachment[];
  playbackTimeSec?: number;
  sttPrompt?: SttPromptPayload;
  sttProgress?: SttProgressPayload;
}

export interface VideoCacheEntry {
  videoInfo: VideoInfo;
  transcript?: TranscriptData;
  chatHistory?: ChatMessage[];
  updatedAt: number;
}

export type ProviderType = 'magpie' | 'openai-compatible' | 'anthropic' | 'gemini';

export interface ProviderProfile {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  models?: string[];
}

export type SttEngine = 'local' | 'cloud';

export interface SttSettings {
  companionUrl: string;
  engine: SttEngine;
  localModel: string;
  language: string;
  cookiesBrowser: string;
  cloudBaseUrl: string;
  cloudApiKey: string;
  cloudModel: string;
}

export interface VolcengineArkUnifiedConfig {
  enabled: boolean;
  apiKey: string;
  llmBaseUrl: string;
  llmModel: string;
}

import type { BilibiliThemeSettings } from './bilibiliTheme';
import type { Live2DCompanionSettings } from './live2dSettings';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface AppSettings {
  theme: ThemeMode;
  activeProviderId: string;
  providers: ProviderProfile[];
  stt: SttSettings;
  bilibiliTheme: BilibiliThemeSettings;
  live2dCompanion: Live2DCompanionSettings;
  volcengineArk?: VolcengineArkUnifiedConfig;
  companionMemoryEnabled: boolean;
  memoryWatchThresholdMinutes: number;
  syncBilibiliHistory: boolean;
  lastHistorySyncAt?: number | null;
}

export interface FloatingCardGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: ChatImageAttachment[];
}

export interface CompanionHealthResponse {
  status: string;
  version?: string;
  platform?: string;
  machine?: string;
  python_version?: string;
  yt_dlp: { available: boolean; version?: string | null };
  ffmpeg: { available: boolean; version?: string | null };
  mlx_whisper: { available: boolean; version?: string | null; reason?: string | null };
  cache: { entries: number; size_bytes: number };
}

export type CompanionJobStatus =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'converting'
  | 'transcribing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface CompanionSubtitlesResponse {
  found: boolean;
  segments: TranscriptSegment[];
  language?: string | null;
  is_auto?: boolean;
  source_label?: string;
}

export interface CompanionJobResponse {
  job_id: string;
  status: CompanionJobStatus;
  progress: number;
  message: string;
  cached?: boolean;
  error?: string | null;
  chunk_current?: number | null;
  chunk_total?: number | null;
  concurrency?: number | null;
  elapsed_sec?: number;
  engine?: SttEngine | null;
  result?: {
    segments: TranscriptSegment[];
    language?: string | null;
    engine: SttEngine;
    duration?: number | null;
    source_label: string;
  } | null;
}

export type LlmJobStatus = 'running' | 'completed' | 'error' | 'aborted';

export interface LlmJobSnapshot {
  requestId: string;
  tabId: number;
  videoKey: string;
  status: LlmJobStatus;
  accumulatedText: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  assistantMessageId: string;
  userMessageId?: string;
  model: string;
  hadImages?: boolean;
  hasOnlyAutoCapturedImages?: boolean;
  actionKind?: ChatActionKind;
}

export interface SttAutoFollowUp {
  provider: ProviderProfile;
  video: VideoInfo;
  pendingAction: PendingChatAction;
  historyBefore: ChatMessage[];
  userMessageId?: string;
  assistantMessageId: string;
}

export interface SttJobSnapshot {
  jobId: string;
  tabId: number;
  videoKey: string;
  status: SttJobLifecycleStatus;
  progress: number;
  message: string;
  error?: string | null;
  chunkCurrent?: number | null;
  chunkTotal?: number | null;
  concurrency?: number | null;
  elapsedSec: number;
  engine: SttEngine;
  startedAt: number;
  updatedAt: number;
  transcript?: TranscriptData;
  pendingAction?: PendingChatAction;
  progressMessageId?: string;
}

export interface TabJobsState {
  videoKey: string;
  llmJob: LlmJobSnapshot | null;
  sttJob: SttJobSnapshot | null;
}

export function getVideoKey(video: Pick<VideoInfo, 'platform' | 'videoId'>): string {
  return `${video.platform}:${video.videoId}`;
}

export function getTranscriptSourceLabel(source: TranscriptSource): string {
  switch (source) {
    case 'youtube-official':
      return 'YouTube 官方字幕';
    case 'youtube-auto':
      return 'YouTube 自动字幕';
    case 'bilibili-cc':
      return 'B站字幕';
    case 'bilibili-ai':
      return 'B站 AI 字幕';
    case 'local-mlx-whisper':
      return '本地 mlx-whisper';
    case 'cloud-stt':
      return '云端 STT';
  }
}

export function getSttEngineDisplayLabel(
  stt: Pick<SttSettings, 'engine' | 'cloudBaseUrl' | 'cloudModel'>,
  overrideEngine?: SttEngine
): string {
  const engine = overrideEngine ?? stt.engine;
  if (engine === 'local') {
    return '本地 mlx-whisper';
  }
  const base = (stt.cloudBaseUrl || '').toLowerCase();
  const model = (stt.cloudModel || '').toLowerCase();
  if (base.includes('volces.com') || model.includes('doubao')) {
    return '云端 STT（火山方舟）';
  }
  if (base.includes('openai.com')) {
    return '云端 STT（OpenAI）';
  }
  if (base.includes('groq.com')) {
    return '云端 STT（Groq）';
  }
  if (base.includes('siliconflow')) {
    return '云端 STT（SiliconFlow）';
  }
  return '云端 STT';
}
