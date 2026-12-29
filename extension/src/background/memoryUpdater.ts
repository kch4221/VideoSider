import {
  buildMemoryMaintainerMessages,
  extractMemorySummarySnippet,
  isValidCompanionMemoryMarkdown,
  MAX_COMPANION_MEMORY_CHARS,
  sanitizeCompanionMemoryMarkdown,
  shouldTriggerCompanionMemoryUpdate,
} from '../shared/companionMemory';
import {
  selectDanmakuHighlights,
  type DanmakuHighlight,
  type DanmakuItem,
  type HotCommentItem,
} from '../shared/danmaku';
import type { StreamCallbacks } from '../shared/llm';
import type { TriggerCompanionMemoryUpdateResponse } from '../shared/messages';
import { buildTranscriptPromptContext } from '../shared/transcript';
import {
  getVideoKey,
  type AppSettings,
  type LlmMessage,
  type ProviderProfile,
  type TranscriptData,
  type TranscriptSegment,
  type VideoCacheEntry,
  type VideoInfo,
} from '../shared/types';
import type { WatchHistoryEntry } from '../shared/watchHistory';

export interface CompanionMemoryUpdaterDeps {
  loadSettings: () => Promise<AppSettings>;
  loadVideoCache: (videoKey: string) => Promise<VideoCacheEntry | null>;
  loadWatchHistory: () => Promise<WatchHistoryEntry[]>;
  markWatchHistoryMemorySummarized: (
    videoKey: string,
    snippet?: string
  ) => Promise<WatchHistoryEntry | null>;
  loadCompanionMemory: () => Promise<string>;
  saveCompanionMemory: (markdown: string) => Promise<string>;
  fetchPlatformSubtitles: (video: VideoInfo) => Promise<{ transcript?: TranscriptData; hint?: string }>;
  fetchBilibiliMaterials: (
    video: VideoInfo
  ) => Promise<{ danmakuItems: DanmakuItem[]; hotComments: HotCommentItem[]; description?: string }>;
  streamLlm: (
    provider: ProviderProfile,
    messages: LlmMessage[],
    callbacks: StreamCallbacks,
    signal?: AbortSignal
  ) => Promise<void>;
  onActiveCountChange?: (activeCount: number) => void;
  timeoutMs?: number;
}

export interface TriggerMemoryUpdateParams {
  video: VideoInfo;
  watchedActiveSec: number;
  hotComments?: HotCommentItem[];
  danmakuHighlights?: DanmakuHighlight[];
  transcriptSegments?: TranscriptSegment[];
  provider?: ProviderProfile;
}

/**
 * Quiet background updater for `companion_memory.md`.
 * - Triggered ONLY when real active playback reaches `memoryWatchThresholdMinutes`.
 * - Strictly deduplicated in-flight and per-video (`memorySummarized`).
 * - Lazily fetches official platform subtitles when uncached; NEVER triggers STT.
 */
export class CompanionMemoryUpdater {
  private readonly deps: CompanionMemoryUpdaterDeps;
  private readonly inFlightKeys = new Set<string>();
  private readonly completedKeys = new Set<string>();

  constructor(deps: CompanionMemoryUpdaterDeps) {
    this.deps = deps;
  }

  public getActiveCount(): number {
    return this.inFlightKeys.size;
  }

  public async triggerUpdate(
    params: TriggerMemoryUpdateParams
  ): Promise<TriggerCompanionMemoryUpdateResponse> {
    const videoKey = getVideoKey(params.video);
    if (this.inFlightKeys.has(videoKey) || this.completedKeys.has(videoKey)) {
      return { ok: true, updated: false, skipped: 'deduplicated' };
    }

    // Reserve in-flight synchronously before any await so concurrent calls deduplicate deterministically
    this.inFlightKeys.add(videoKey);
    let keptActiveCount = false;

    try {
      const settings = await this.deps.loadSettings();
      const provider =
        params.provider ??
        settings.providers.find((p) => p.id === settings.activeProviderId) ??
        settings.providers[0];
      const hasLlmModel = Boolean(provider && provider.model.trim());

      const historyList = await this.deps.loadWatchHistory();
      const existingHist = historyList.find((e) => e.videoKey === videoKey);
      const alreadySummarized = Boolean(existingHist?.memorySummarized);

      const canRun = shouldTriggerCompanionMemoryUpdate({
        enabled: settings.companionMemoryEnabled,
        thresholdMinutes: settings.memoryWatchThresholdMinutes,
        watchedActiveSec: params.watchedActiveSec,
        memorySummarized: alreadySummarized,
        hasLlmModel,
        inFlight: false,
      });

      if (!canRun) {
        const skipped = !settings.companionMemoryEnabled
          ? 'disabled'
          : alreadySummarized
            ? 'already_summarized'
            : !hasLlmModel
              ? 'no_llm'
              : 'below_threshold';
        if (alreadySummarized) {
          this.completedKeys.add(videoKey);
        }
        return { ok: true, updated: false, skipped };
      }

      keptActiveCount = true;
      this.deps.onActiveCountChange?.(this.inFlightKeys.size);
      // 1. Subtitles/transcript (cached or lazily fetched OFFICIAL subtitles only — zero STT!)
      let segments: TranscriptSegment[] = params.transcriptSegments ?? [];
      if (segments.length === 0) {
        const cached = await this.deps.loadVideoCache(videoKey).catch(() => null);
        if (cached?.transcript?.segments?.length) {
          segments = cached.transcript.segments;
        }
      }
      if (segments.length === 0) {
        try {
          const subRes = await this.deps.fetchPlatformSubtitles(params.video);
          if (subRes?.transcript?.segments?.length) {
            segments = subRes.transcript.segments;
          }
        } catch {
          // Best-effort; continue with title/description/comments/danmaku
        }
      }

      // 2. Top liked comments, danmaku highlights & description
      let hotComments: HotCommentItem[] = params.hotComments ?? [];
      let danmakuHighlights: DanmakuHighlight[] = params.danmakuHighlights ?? [];
      let description = params.video.description;

      if (
        params.video.platform === 'bilibili' &&
        (hotComments.length === 0 || danmakuHighlights.length === 0 || !description)
      ) {
        try {
          const mats = await this.deps.fetchBilibiliMaterials(params.video);
          if (hotComments.length === 0 && mats.hotComments.length > 0) {
            hotComments = mats.hotComments;
          }
          if (danmakuHighlights.length === 0 && mats.danmakuItems.length > 0) {
            danmakuHighlights = selectDanmakuHighlights(mats.danmakuItems, {
              durationSec: params.video.duration,
              targetCount: 8,
              minGapSec: 20,
            });
          }
          if (!description && mats.description) {
            description = mats.description;
          }
        } catch {
          // Best-effort
        }
      }

      const transcriptExcerpt =
        segments.length > 0
          ? buildTranscriptPromptContext(segments, { maxChars: 3500 }).text
          : '';

      const currentMemoryMarkdown = await this.deps.loadCompanionMemory();
      const messages = buildMemoryMaintainerMessages({
        currentMemoryMarkdown,
        video: {
          ...params.video,
          description,
        },
        watchedActiveSec: params.watchedActiveSec,
        transcriptExcerpt,
        hotComments,
        danmakuHighlights,
      });

      const controller = new AbortController();
      const timeoutMs = this.deps.timeoutMs ?? 45_000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let accumulated = '';
      let streamError: string | null = null;

      try {
        await this.deps.streamLlm(
          provider,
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
        clearTimeout(timer);
      }

      if (streamError) {
        return { ok: false, updated: false, error: streamError };
      }

      const cleaned = sanitizeCompanionMemoryMarkdown(accumulated, MAX_COMPANION_MEMORY_CHARS);
      if (!isValidCompanionMemoryMarkdown(cleaned, 20)) {
        return { ok: false, updated: false, error: '模型返回的记忆 Markdown 为空或过短' };
      }

      await this.deps.saveCompanionMemory(cleaned);
      const snippet = extractMemorySummarySnippet(cleaned, params.video.title);
      await this.deps.markWatchHistoryMemorySummarized(videoKey, snippet);
      this.completedKeys.add(videoKey);

      return { ok: true, updated: true };
    } catch (err) {
      return {
        ok: false,
        updated: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.inFlightKeys.delete(videoKey);
      if (keptActiveCount) {
        this.deps.onActiveCountChange?.(this.inFlightKeys.size);
      }
    }
  }
}
