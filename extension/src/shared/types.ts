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

export type SummaryPreset = 'concise' | 'detailed' | 'takeaways';

export interface SummaryRecord {
  content: string;
  model: string;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface VideoCacheEntry {
  videoInfo: VideoInfo;
  transcript?: TranscriptData;
  summaries?: Partial<Record<SummaryPreset, SummaryRecord>>;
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

export type ThemeMode = 'system' | 'light' | 'dark';

export interface AppSettings {
  theme: ThemeMode;
  activeProviderId: string;
  providers: ProviderProfile[];
  stt: SttSettings;
  defaultSummaryPreset: SummaryPreset;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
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
  | 'downloading'
  | 'converting'
  | 'transcribing'
  | 'completed'
  | 'failed';

export interface CompanionJobResponse {
  job_id: string;
  status: CompanionJobStatus;
  progress: number;
  message: string;
  cached?: boolean;
  error?: string | null;
  chunk_current?: number | null;
  chunk_total?: number | null;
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
