import {
  computeOutroTriggerSec,
  getComplementaryExpression,
  type CompanionCue,
} from '../../shared/companionPlanner';
import type { CompanionAudioBehavior, NekoExpression } from '../../shared/live2dSettings';
import type { TranscriptSegment } from '../../shared/types';
import type { IdleAttentionPose } from './nekoEngine';
import {
  buildSystemVoiceCue,
  PRELOAD_SYSTEM_CUE_IDS,
  SystemVoicePreloader,
  type SystemVoiceCueId,
} from './systemVoiceCues';

export interface ControllableVideoElement {
  currentTime: number;
  duration: number;
  volume: number;
  paused: boolean;
  ended?: boolean;
  play?: () => Promise<void> | void;
  pause?: () => void;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
}

export interface TtsAudioPayload {
  audioBase64: string;
  contentType: string;
}

export interface AudioPlaybackHandle {
  stop: () => void;
  finished: Promise<void>;
}

export interface CompanionSpeechState {
  activeCue: CompanionCue | null;
  isSpeaking: boolean;
  usingAudio: boolean;
  isExternalReading: boolean;
  prefetchedIds: string[];
  playedIds: string[];
}

export interface CompanionControllerOptions {
  getVideo: () => ControllableVideoElement | null;
  synthesizeTts: (text: string) => Promise<TtsAudioPayload | null>;
  canUseTts: () => boolean;
  getVolume: () => number;
  getAudioBehavior: () => CompanionAudioBehavior;
  getMuted: () => boolean;
  onStateChange?: (state: CompanionSpeechState) => void;
  onExpression?: (expr: NekoExpression) => void;
  onIdlePose?: (pose: IdleAttentionPose | null) => void;
  onLipSync?: (level: number) => void;
  onSimulatedSpeaking?: (active: boolean) => void;
  onTtsError?: (message: string) => void;
  onPlanSubtitleCues?: (segments: TranscriptSegment[]) => Promise<CompanionCue[]>;
  playAudio?: (
    payload: TtsAudioPayload,
    volume: number,
    onLipSync: (level: number) => void,
    onDurationKnown?: (durationMs: number) => void
  ) => AudioPlaybackHandle;
  pollIntervalMs?: number;
  duckRatio?: number;
  duckRampMs?: number;
  prefetchAheadCount?: number;
  maxPrefetchConcurrency?: number;
  /** Min/max interval for idle watching-along micro-expressions (ms) */
  idleExprMinMs?: number;
  idleExprMaxMs?: number;
  idleExprHoldMs?: number;
  /** Threshold of quiet playback before occasionally showing a cute `sleepy` micro-expression */
  sleepyAfterQuietMs?: number;
  /** Mid-speech expression transition ratio (default 0.48) */
  secondaryBeatRatio?: number;
  /** Proactively preload reusable system notification voices when enabled (default true) */
  autoPreloadSystemCues?: boolean;
  systemPreloadTrickleDelayMs?: number;
  isPageHidden?: () => boolean;
  random?: () => number;
  eventTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  documentTarget?: Pick<Document, 'addEventListener' | 'removeEventListener'> | null;
}

export const IDLE_WATCH_EXPRESSIONS: readonly NekoExpression[] = [
  'cat',
  'happy',
  'winkR',
  'surprised',
  'shy',
] as const;

export const EXTERNAL_READING_EXPRESSIONS: readonly NekoExpression[] = [
  'happy',
  'cat',
  'winkR',
  'surprised',
  'shy',
] as const;

const DEFAULT_POLL_MS = 500;
const DEFAULT_DUCK_RATIO = 0.25;
const DEFAULT_DUCK_RAMP_MS = 180;
const DEFAULT_PREFETCH_AHEAD = 4;
const DEFAULT_PREFETCH_CONCURRENCY = 2;
const DEFAULT_IDLE_EXPR_MIN_MS = 10_000;
const DEFAULT_IDLE_EXPR_MAX_MS = 18_000;
const DEFAULT_IDLE_EXPR_HOLD_MS = 3_200;
const DEFAULT_SLEEPY_AFTER_QUIET_MS = 40_000;
const DEFAULT_SECONDARY_BEAT_RATIO = 0.48;
const SYSTEM_QUEUE_GAP_MS = 280;

export function estimateSpeechDurationMs(text: string): number {
  return Math.max(2000, Math.min(6000, text.length * 185));
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 1;
  return Math.max(0, Math.min(1, val));
}

function decodeBase64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function createWebAudioPlayer(
  sharedCtxRef: { ctx: AudioContext | null }
): NonNullable<CompanionControllerOptions['playAudio']> {
  return (payload, volume, onLipSync, onDurationKnown) => {
    let stopped = false;
    let rafId: number | null = null;
    let source: AudioBufferSourceNode | null = null;
    let resolveFinished!: () => void;
    let rejectFinished!: (err: unknown) => void;

    const finished = new Promise<void>((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });

    const cleanup = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (source) {
        try {
          source.onended = null;
          source.stop();
        } catch {
          // ignore already stopped
        }
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        source = null;
      }
      onLipSync(0);
    };

    (async () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          throw new Error('AudioContext unavailable');
        }
        if (!sharedCtxRef.ctx || sharedCtxRef.ctx.state === 'closed') {
          sharedCtxRef.ctx = new AudioCtx();
        }
        const ctx = sharedCtxRef.ctx;
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        const ab = decodeBase64ToArrayBuffer(payload.audioBase64);
        const audioBuffer = await ctx.decodeAudioData(ab);
        if (stopped) {
          resolveFinished();
          return;
        }

        if (Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0) {
          onDurationKnown?.(audioBuffer.duration * 1000);
        }

        const src = ctx.createBufferSource();
        src.buffer = audioBuffer;
        const gain = ctx.createGain();
        gain.gain.value = clamp01(volume);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;

        src.connect(gain);
        gain.connect(analyser);
        analyser.connect(ctx.destination);
        source = src;

        const timeData = new Uint8Array(analyser.fftSize);
        const pumpLipSync = () => {
          if (stopped || !source) return;
          analyser.getByteTimeDomainData(timeData);
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i++) {
            const norm = (timeData[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          const level = Math.max(0, Math.min(1, (rms - 0.015) * 4.8));
          onLipSync(level);
          rafId = requestAnimationFrame(pumpLipSync);
        };

        src.onended = () => {
          cleanup();
          if (!stopped) {
            stopped = true;
            resolveFinished();
          }
        };

        src.start(0);
        rafId = requestAnimationFrame(pumpLipSync);
      } catch (err) {
        cleanup();
        if (!stopped) {
          stopped = true;
          rejectFinished(err);
        }
      }
    })();

    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        cleanup();
        resolveFinished();
      },
      finished,
    };
  };
}

interface DuckState {
  video: ControllableVideoElement;
  originalVolume: number;
  pausedByCompanion: boolean;
}

export class CompanionController {
  private opts: CompanionControllerOptions;
  private sharedCtxRef: { ctx: AudioContext | null } = { ctx: null };
  private audioPlayer: NonNullable<CompanionControllerOptions['playAudio']>;
  private systemPreloader: SystemVoicePreloader;

  private enabled = false;
  private destroyed = false;
  private hasRichDanmakuCues = false;
  private subtitleReplanEpoch = 0;
  private prefetchAheadCount: number;
  private cues: CompanionCue[] = [];
  private playedIds = new Set<string>();
  private audioCache = new Map<string, TtsAudioPayload>();
  private prefetchInFlight = new Set<string>();
  private cacheEpoch = 0;
  private lastTickTimeSec: number | null = null;
  private prefetchAnchorSec: number | null = null;

  private activeCue: CompanionCue | null = null;
  private isSpeaking = false;
  private usingAudio = false;
  private externalReading = false;
  private externalExprIdx = 0;
  private speechToken = 0;

  private currentPlayback: AudioPlaybackHandle | null = null;
  private simulatedTimer: ReturnType<typeof setTimeout> | null = null;
  private secondaryExprTimer: ReturnType<typeof setTimeout> | null = null;
  private externalExprTimer: ReturnType<typeof setInterval> | null = null;
  private externalPoseTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private rampTimer: ReturnType<typeof setInterval> | null = null;
  private duckState: DuckState | null = null;

  // Idle watching-along micro-expressions
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private idleHoldTimer: ReturnType<typeof setTimeout> | null = null;
  private lastIdleExpr: NekoExpression | null = null;
  private lastSpeechEndedAt = Date.now();

  // Per-video-session outro deduplication & <video> ended listener
  private videoSessionKey = 'session_0';
  private sessionSeq = 0;
  private outroPlayedForKey: string | null = null;
  private pendingOutroAfterSpeech = false;
  private boundEndedVideo: ControllableVideoElement | null = null;
  private readonly handleVideoEndedDomEvent: EventListener = () => {
    this.onVideoEnded();
  };

  // Queued system notification cues (never violently interrupt an ongoing cue)
  private pendingSystemQueue: SystemVoiceCueId[] = [];
  private queueDrainTimer: ReturnType<typeof setTimeout> | null = null;
  private systemCueSeq = 0;

  private eventTarget: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  private documentTarget: Pick<Document, 'addEventListener' | 'removeEventListener'> | null;

  private readonly handleWindowUnload = () => {
    this.restoreVideoAudio(true);
  };

  private readonly handleVisibilityChange = () => {
    if (this.destroyed) return;
    if (this.isPageHidden()) {
      this.clearIdleTimers(true);
    } else if (this.enabled && !this.isSpeaking) {
      this.scheduleNextIdleReaction();
    }
  };

  constructor(options: CompanionControllerOptions) {
    this.opts = options;
    this.prefetchAheadCount = Math.max(1, options.prefetchAheadCount ?? DEFAULT_PREFETCH_AHEAD);
    this.audioPlayer = options.playAudio ?? createWebAudioPlayer(this.sharedCtxRef);
    this.systemPreloader = new SystemVoicePreloader({
      synthesizeTts: options.synthesizeTts,
      canUseTts: options.canUseTts,
      getMuted: options.getMuted,
      maxConcurrency: options.maxPrefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY,
      trickleDelayMs: options.systemPreloadTrickleDelayMs,
      random: options.random,
    });

    this.eventTarget =
      options.eventTarget !== undefined
        ? options.eventTarget
        : typeof window !== 'undefined'
          ? window
          : null;
    this.documentTarget =
      options.documentTarget !== undefined
        ? options.documentTarget
        : typeof document !== 'undefined'
          ? document
          : null;

    this.eventTarget?.addEventListener('pagehide', this.handleWindowUnload);
    this.eventTarget?.addEventListener('beforeunload', this.handleWindowUnload);
    this.documentTarget?.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private isPageHidden(): boolean {
    if (this.opts.isPageHidden) return this.opts.isPageHidden();
    return typeof document !== 'undefined' && document.hidden;
  }

  private random(): number {
    return this.opts.random ? this.opts.random() : Math.random();
  }

  public getState(): CompanionSpeechState {
    return {
      activeCue: this.activeCue,
      isSpeaking: this.isSpeaking,
      usingAudio: this.usingAudio,
      isExternalReading: this.externalReading,
      prefetchedIds: Array.from(this.audioCache.keys()),
      playedIds: Array.from(this.playedIds),
    };
  }

  public setPrefetchAheadCount(count: number): void {
    const next = Math.max(1, count);
    if (this.prefetchAheadCount === next) return;
    this.prefetchAheadCount = next;
    if (this.enabled && !this.opts.getMuted()) {
      this.prefetchUpcoming(this.prefetchAnchorSec ?? undefined);
    }
  }

  public getHasRichDanmakuCues(): boolean {
    return this.hasRichDanmakuCues;
  }

  public hasOutroPlayedForSession(sessionKey?: string): boolean {
    const key = sessionKey ?? this.videoSessionKey;
    return this.outroPlayedForKey === key;
  }

  public getOutroPlayedForKey(): string | null {
    return this.outroPlayedForKey;
  }

  private detachEndedListener(): void {
    if (!this.boundEndedVideo) return;
    try {
      this.boundEndedVideo.removeEventListener?.('ended', this.handleVideoEndedDomEvent);
    } catch {
      // ignore
    }
    this.boundEndedVideo = null;
  }

  private syncEndedListener(): void {
    if (this.destroyed || !this.enabled) {
      this.detachEndedListener();
      return;
    }
    const video = this.opts.getVideo();
    if (video === this.boundEndedVideo) return;
    this.detachEndedListener();
    if (video && typeof video.addEventListener === 'function') {
      try {
        video.addEventListener('ended', this.handleVideoEndedDomEvent);
        this.boundEndedVideo = video;
      } catch {
        this.boundEndedVideo = null;
      }
    }
  }

  private shouldPrefetchOutro(
    outroCue: CompanionCue | undefined,
    nowTimeSec: number
  ): boolean {
    if (!outroCue) return false;
    if (this.hasOutroPlayedForSession()) return false;
    if (this.playedIds.has(outroCue.id)) return false;
    if (this.audioCache.has(outroCue.id) || this.prefetchInFlight.has(outroCue.id)) {
      return false;
    }
    const video = this.opts.getVideo();
    const rawDur = video?.duration;
    const effDuration =
      typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0
        ? rawDur
        : outroCue.triggerSec > 0
          ? outroCue.triggerSec + 1.5
          : 0;
    if (effDuration > 0 && effDuration <= 120) return true;
    if (effDuration > 0 && effDuration - nowTimeSec <= 45) return true;
    return outroCue.triggerSec - nowTimeSec <= 45;
  }

  public getPreloadedSystemCueIds(): SystemVoiceCueId[] {
    return this.systemPreloader.getPreloadedIds();
  }

  private emitState(): void {
    this.opts.onStateChange?.(this.getState());
  }

  public setEnabled(enabled: boolean): void {
    if (this.destroyed) return;
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      this.lastSpeechEndedAt = Date.now();
      this.syncEndedListener();
      this.startPolling();
      this.prefetchUpcoming();
      this.preloadSystemCues();
      this.scheduleNextIdleReaction();
    } else {
      this.subtitleReplanEpoch += 1;
      this.pendingSystemQueue = [];
      this.pendingOutroAfterSpeech = false;
      this.detachEndedListener();
      this.clearQueueDrainTimer();
      this.clearExternalTimers();
      this.externalReading = false;
      this.clearIdleTimers(true);
      this.stopPolling();
      this.stopSpeaking();
      this.restoreVideoAudio(true);
    }
  }

  public setMuted(muted: boolean): void {
    if (this.destroyed) return;
    if (muted) {
      // Immediately restore video audio and halt audio playback if muted mid-cue
      if (this.usingAudio && this.currentPlayback) {
        this.currentPlayback.stop();
        this.currentPlayback = null;
        this.usingAudio = false;
        this.restoreVideoAudio(true);
        this.opts.onLipSync?.(0);
        if (this.activeCue) {
          void this.runSimulatedSpeech(this.activeCue, this.speechToken);
        } else {
          this.opts.onSimulatedSpeaking?.(false);
          this.emitState();
        }
      } else {
        this.restoreVideoAudio(true);
      }
    } else if (this.enabled) {
      this.prefetchUpcoming();
      this.preloadSystemCues();
    }
  }

  public setCues(
    cues: CompanionCue[],
    options?: {
      fromRichDanmaku?: boolean;
      interruptSpeech?: boolean;
      prefetchFromSec?: number;
      videoSessionKey?: string;
    }
  ): void {
    if (this.destroyed) return;
    const interruptSpeech = options?.interruptSpeech ?? true;
    if (interruptSpeech) {
      this.stopSpeaking();
      this.restoreVideoAudio(true);
    }

    const sameSession =
      Boolean(options?.videoSessionKey) && options?.videoSessionKey === this.videoSessionKey;
    if (options?.videoSessionKey) {
      if (!sameSession) {
        this.videoSessionKey = options.videoSessionKey;
        this.pendingOutroAfterSpeech = false;
      }
    } else {
      this.sessionSeq += 1;
      this.videoSessionKey = `session_${this.sessionSeq}`;
      this.pendingOutroAfterSpeech = false;
    }

    const outroAlreadyPlayed = sameSession && this.hasOutroPlayedForSession();
    this.cacheEpoch += 1;
    this.hasRichDanmakuCues = Boolean(options?.fromRichDanmaku);
    this.cues = [...cues].sort((a, b) => a.triggerSec - b.triggerSec);
    this.playedIds.clear();
    if (outroAlreadyPlayed) {
      for (const cue of this.cues) {
        if (cue.isOutro) this.playedIds.add(cue.id);
      }
    }
    this.audioCache.clear();
    this.prefetchInFlight.clear();
    this.lastTickTimeSec = options?.prefetchFromSec ?? null;
    this.prefetchAnchorSec = options?.prefetchFromSec ?? null;
    this.syncEndedListener();
    this.emitState();
    if (this.enabled && !this.opts.getMuted()) {
      this.prefetchUpcoming(options?.prefetchFromSec);
    }
  }

  /**
   * Reactively triggers subtitle-context companion planning when a transcript
   * arrives later (e.g., after user-initiated Cloud STT) on a video lacking rich danmaku cues.
   */
  public async onTranscriptAvailable(
    segments: TranscriptSegment[],
    options?: { force?: boolean }
  ): Promise<boolean> {
    if (this.destroyed || !this.enabled || !Array.isArray(segments) || segments.length === 0) {
      return false;
    }
    if (!options?.force && this.hasRichDanmakuCues) return false;
    const planner = this.opts.onPlanSubtitleCues;
    if (!planner) return false;

    const reqEpoch = ++this.subtitleReplanEpoch;
    let planned: CompanionCue[] = [];
    try {
      planned = await planner(segments);
    } catch {
      return false;
    }
    if (this.destroyed || !this.enabled || reqEpoch !== this.subtitleReplanEpoch) {
      return false;
    }
    if (!Array.isArray(planned) || planned.length === 0) return false;
    const nowSec = this.opts.getVideo()?.currentTime ?? 0;
    this.setCues(planned, {
      fromRichDanmaku: false,
      interruptSpeech: false,
      prefetchFromSec: nowSec,
      videoSessionKey: this.videoSessionKey,
    });
    return true;
  }

  /**
   * Re-prioritizes rolling TTS prefetch toward the next peak windows after a seek.
   */
  public onVideoSeeked(newTimeSec: number): void {
    if (this.destroyed || !Number.isFinite(newTimeSec)) return;
    const clamped = Math.max(0, newTimeSec);
    if (this.lastTickTimeSec !== null && clamped < this.lastTickTimeSec - 5) {
      for (const cue of this.cues) {
        // Never reset outro cue play state within the same video session
        if (cue.isOutro) continue;
        if (cue.triggerSec >= clamped - 2) {
          this.playedIds.delete(cue.id);
        }
      }
    }
    this.lastTickTimeSec = clamped;
    this.prefetchAnchorSec = clamped;
    if (this.enabled && !this.opts.getMuted()) {
      this.prefetchUpcoming(clamped);
    }
  }

  public setTtsVoiceSignature(signature: string): void {
    if (this.destroyed) return;
    const prev = this.systemPreloader.getVoiceSignature();
    if (!prev) {
      this.systemPreloader.setInitialVoiceSignatureIfUnset(signature);
      if (this.enabled && !this.opts.getMuted()) {
        this.preloadSystemCues();
      }
      return;
    }
    if (prev !== signature) {
      this.systemPreloader.invalidate(signature);
      this.invalidateAudioCache();
    }
  }

  public invalidateAudioCache(): void {
    if (this.destroyed) return;
    this.cacheEpoch += 1;
    this.audioCache.clear();
    this.prefetchInFlight.clear();
    this.systemPreloader.invalidate();
    this.emitState();
    if (this.enabled && !this.opts.getMuted()) {
      this.prefetchUpcoming();
      this.preloadSystemCues();
    }
  }

  public preloadSystemCues(ids: readonly SystemVoiceCueId[] = PRELOAD_SYSTEM_CUE_IDS): void {
    if (this.destroyed || !this.enabled || this.opts.autoPreloadSystemCues === false) return;
    this.systemPreloader.preload(ids);
  }

  public getCueCount(): number {
    return this.cues.length;
  }

  public getNextUnplayedCue(currentTime?: number): CompanionCue | null {
    const t =
      typeof currentTime === 'number'
        ? currentTime
        : (this.opts.getVideo()?.currentTime ?? 0);
    const ahead = this.cues.find((c) => !this.playedIds.has(c.id) && c.triggerSec >= t - 2);
    if (ahead) return ahead;
    return this.cues.find((c) => !this.playedIds.has(c.id)) ?? null;
  }

  public prefetchUpcoming(fromTimeSec?: number): void {
    if (this.destroyed || !this.enabled || this.opts.getMuted() || !this.opts.canUseTts()) {
      return;
    }
    const nowTime =
      typeof fromTimeSec === 'number'
        ? fromTimeSec
        : (this.prefetchAnchorSec ?? this.opts.getVideo()?.currentTime ?? 0);
    this.prefetchAnchorSec = nowTime;
    const aheadCount = Math.max(1, this.prefetchAheadCount);
    const maxConcurrency = Math.max(
      1,
      this.opts.maxPrefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY
    );

    const upcoming = this.cues
      .filter(
        (c) =>
          !this.playedIds.has(c.id) &&
          c.triggerSec >= nowTime - 2 &&
          (!c.isOutro || this.shouldPrefetchOutro(c, nowTime))
      )
      .slice(0, aheadCount);

    const baseCandidates =
      upcoming.length > 0
        ? upcoming
        : this.cues
            .filter(
              (c) =>
                !this.playedIds.has(c.id) &&
                (!c.isOutro || this.shouldPrefetchOutro(c, nowTime))
            )
            .slice(0, aheadCount);

    const candidates = [...baseCandidates];
    const outroCue = this.cues.find((c) => c.isOutro && !this.playedIds.has(c.id));
    if (
      outroCue &&
      this.shouldPrefetchOutro(outroCue, nowTime) &&
      !candidates.some((c) => c.id === outroCue.id)
    ) {
      candidates.push(outroCue);
    }

    const epoch = this.cacheEpoch;
    for (const cue of candidates) {
      const isUrgentOutro = Boolean(cue.isOutro && this.shouldPrefetchOutro(cue, nowTime));
      if (!isUrgentOutro && this.prefetchInFlight.size >= maxConcurrency) break;
      if (this.audioCache.has(cue.id) || this.prefetchInFlight.has(cue.id)) continue;
      this.startPrefetch(cue, epoch);
    }
  }

  private startPrefetch(cue: CompanionCue, epoch: number): void {
    this.prefetchInFlight.add(cue.id);
    this.opts
      .synthesizeTts(cue.text)
      .then((payload) => {
        if (this.destroyed || epoch !== this.cacheEpoch) return;
        if (payload && payload.audioBase64) {
          this.audioCache.set(cue.id, payload);
          this.emitState();
        }
      })
      .catch(() => {
        // Silent prefetch failure; playback gracefully falls back to bubble + simulated lip-sync
      })
      .finally(() => {
        if (epoch === this.cacheEpoch) {
          this.prefetchInFlight.delete(cue.id);
          // Fill remaining concurrency slots in the rolling window
          if (this.enabled && !this.opts.getMuted() && !this.destroyed) {
            const videoTime = this.prefetchAnchorSec ?? this.opts.getVideo()?.currentTime ?? 0;
            const remaining = this.cues
              .filter(
                (c) =>
                  !this.playedIds.has(c.id) &&
                  c.triggerSec >= videoTime - 2 &&
                  !this.audioCache.has(c.id) &&
                  !this.prefetchInFlight.has(c.id) &&
                  (!c.isOutro || this.shouldPrefetchOutro(c, videoTime))
              )
              .slice(0, Math.max(1, this.prefetchAheadCount));
            const maxConc = Math.max(
              1,
              this.opts.maxPrefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY
            );
            if (remaining.length > 0 && this.prefetchInFlight.size < maxConc) {
              this.startPrefetch(remaining[0], epoch);
            }
          }
        }
      });
  }

  public tick(): void {
    if (this.destroyed || !this.enabled) return;
    this.syncEndedListener();
    if (this.isSpeaking || this.externalReading) return;
    const video = this.opts.getVideo();
    if (!video || video.paused) return;
    const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;

    if (this.lastTickTimeSec !== null && Math.abs(currentTime - this.lastTickTimeSec) > 5) {
      this.onVideoSeeked(currentTime);
    } else {
      this.lastTickTimeSec = currentTime;
    }

    const outroCue = this.cues.find((c) => c.isOutro && !this.playedIds.has(c.id));
    if (outroCue && this.shouldPrefetchOutro(outroCue, currentTime)) {
      this.prefetchUpcoming(currentTime);
    }

    const match = this.cues.find((cue) => {
      if (this.playedIds.has(cue.id)) return false;
      if (cue.isOutro) {
        if (this.hasOutroPlayedForSession()) return false;
        const effTrigger =
          Number.isFinite(video.duration) && video.duration > 0
            ? computeOutroTriggerSec(video.duration)
            : cue.triggerSec;
        return currentTime >= effTrigger && currentTime <= effTrigger + 4;
      }
      return cue.triggerSec <= currentTime && currentTime <= cue.triggerSec + 4;
    });
    if (match) {
      if (match.isOutro) {
        this.outroPlayedForKey = this.videoSessionKey;
      }
      void this.deliverCue(match);
    }
  }

  /**
   * Backup trigger bound to HTML5 `<video>` `ended` event.
   * Strictly deduplicated per video session and NEVER cancels an already-playing outro line.
   */
  public onVideoEnded(): void {
    if (this.destroyed || !this.enabled || this.externalReading) return;
    // Never interrupt or cut off an outro cue that is already speaking
    if (this.isSpeaking && this.activeCue?.isOutro) {
      return;
    }
    if (this.hasOutroPlayedForSession()) {
      return;
    }
    const outroCue = this.cues.find((c) => c.isOutro);
    if (!outroCue) return;

    if (this.isSpeaking) {
      this.pendingOutroAfterSpeech = true;
      return;
    }

    this.outroPlayedForKey = this.videoSessionKey;
    void this.deliverCue(outroCue);
  }

  public async speakCueNow(overrideCue?: CompanionCue): Promise<boolean> {
    if (this.destroyed) return false;
    const target = overrideCue ?? this.getNextUnplayedCue();
    if (!target) return false;
    this.stopSpeaking();
    this.restoreVideoAudio(true);
    await this.deliverCue(target);
    return true;
  }

  /**
   * Play a preloaded system notification voice (`stt_done`, `summary_done`,
   * `companion_ready`, `stt_failed`). Never violently interrupts an ongoing cue:
   * if currently speaking, queues cleanly to play right after the active cue finishes.
   */
  public async notifySystemEvent(id: SystemVoiceCueId): Promise<void> {
    if (this.destroyed || !this.enabled) return;

    if (this.isSpeaking) {
      if (!this.pendingSystemQueue.includes(id)) {
        if (this.pendingSystemQueue.length >= 2) {
          this.pendingSystemQueue.shift();
        }
        this.pendingSystemQueue.push(id);
      }
      return;
    }

    await this.deliverSystemCueNow(id);
  }

  private async deliverSystemCueNow(id: SystemVoiceCueId): Promise<void> {
    if (this.destroyed || !this.enabled) return;
    const picked = this.systemPreloader.pickNextVariant(id);
    const cue = buildSystemVoiceCue(id, ++this.systemCueSeq, picked.variantIndex);

    await this.deliverCueInternal(cue, {
      isSystemCue: true,
      resolveAudio: async () =>
        this.systemPreloader.getOrSynthesizeVariant(id, picked.variantIndex),
    });
  }

  // -------------------------------------------------------------------------
  // External Assistant Chat Message Read-Aloud Integration
  // -------------------------------------------------------------------------

  private clearExternalTimers(): void {
    if (this.externalExprTimer !== null) {
      clearInterval(this.externalExprTimer);
      this.externalExprTimer = null;
    }
    if (this.externalPoseTimer !== null) {
      clearInterval(this.externalPoseTimer);
      this.externalPoseTimer = null;
    }
  }

  private applyExternalExpressionAndPose(rotateExpr: boolean): void {
    if (this.destroyed || !this.enabled || !this.externalReading) return;
    if (rotateExpr) {
      const expr =
        EXTERNAL_READING_EXPRESSIONS[this.externalExprIdx % EXTERNAL_READING_EXPRESSIONS.length];
      this.externalExprIdx += 1;
      this.opts.onExpression?.(expr);
    }
    const tiltDir = this.random() < 0.5 ? -1 : 1;
    this.opts.onIdlePose?.({
      tiltZ: tiltDir * (3.2 + this.random() * 3.0),
      lookX: -0.18 + (this.random() - 0.5) * 0.28,
      lookY: (this.random() - 0.35) * 0.22,
    });
  }

  /**
   * Animates the Live2D companion during external AI chat message read-aloud without
   * setting `activeCue` (so no duplicate chat-text speech bubble covers the chat).
   * Restores ducked volume WITHOUT calling `video.play()` so read-aloud's auto-pause persists.
   */
  public beginExternalSpeech(_chunkMeta?: { chunkIndex?: number; totalChunks?: number }): void {
    if (this.destroyed || !this.enabled) return;
    if (this.isSpeaking) {
      this.stopCompanionSpeechOnly(true);
    }
    this.clearIdleTimers(false);
    this.clearExternalTimers();
    this.externalReading = true;
    this.activeCue = null;
    this.opts.onSimulatedSpeaking?.(false);
    this.applyExternalExpressionAndPose(true);
    this.emitState();

    this.externalExprTimer = setInterval(() => {
      if (this.destroyed || !this.enabled || !this.externalReading) return;
      this.applyExternalExpressionAndPose(true);
    }, 5000);
    this.externalPoseTimer = setInterval(() => {
      if (this.destroyed || !this.enabled || !this.externalReading) return;
      this.applyExternalExpressionAndPose(false);
    }, 3200);
  }

  public updateExternalLipSync(level: number): void {
    if (this.destroyed || !this.enabled || !this.externalReading) return;
    const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    this.opts.onLipSync?.(clamped);
  }

  public endExternalSpeech(): void {
    this.clearExternalTimers();
    if (!this.externalReading) return;
    this.externalReading = false;
    this.opts.onLipSync?.(0);
    this.opts.onSimulatedSpeaking?.(false);
    this.opts.onIdlePose?.(null);
    this.opts.onExpression?.('default');
    this.lastSpeechEndedAt = Date.now();
    this.emitState();
    if (this.enabled && !this.destroyed) {
      this.scheduleNextIdleReaction();
    }
  }

  public async deliverCue(cue: CompanionCue): Promise<void> {
    await this.deliverCueInternal(cue, { isSystemCue: false });
  }

  private clearSecondaryExprTimer(): void {
    if (this.secondaryExprTimer !== null) {
      clearTimeout(this.secondaryExprTimer);
      this.secondaryExprTimer = null;
    }
  }

  private scheduleSecondaryExpression(
    cue: CompanionCue,
    token: number,
    totalDurationMs: number
  ): void {
    this.clearSecondaryExprTimer();
    const secondary =
      cue.secondaryExpression &&
      cue.secondaryExpression !== 'default' &&
      cue.secondaryExpression !== cue.expression
        ? cue.secondaryExpression
        : getComplementaryExpression(cue.expression);

    if (secondary === cue.expression) return;
    const ratio = this.opts.secondaryBeatRatio ?? DEFAULT_SECONDARY_BEAT_RATIO;
    const clampedRatio = Math.max(0.35, Math.min(0.7, ratio));
    const delayMs = Math.max(350, Math.round(totalDurationMs * clampedRatio));

    this.secondaryExprTimer = setTimeout(() => {
      this.secondaryExprTimer = null;
      if (token === this.speechToken && !this.destroyed && this.isSpeaking) {
        this.opts.onExpression?.(secondary);
      }
    }, delayMs);
  }

  private async deliverCueInternal(
    cue: CompanionCue,
    meta: {
      isSystemCue: boolean;
      resolveAudio?: () => Promise<TtsAudioPayload | null>;
    }
  ): Promise<void> {
    if (this.destroyed) return;
    const token = ++this.speechToken;
    if (!meta.isSystemCue) {
      this.playedIds.add(cue.id);
      if (cue.isOutro) {
        this.outroPlayedForKey = this.videoSessionKey;
        this.pendingOutroAfterSpeech = false;
      }
    }

    // Pause idle watching reactions while speaking
    this.clearIdleTimers(true);
    this.clearSecondaryExprTimer();

    this.activeCue = cue;
    this.isSpeaking = true;
    this.usingAudio = false;
    this.opts.onExpression?.(cue.expression);
    this.emitState();

    // Rolling pre-load next script cues ahead of this trigger point
    if (!meta.isSystemCue) {
      this.prefetchUpcoming(cue.triggerSec + 1);
    }

    const canPlayAudio = !this.opts.getMuted() && this.opts.canUseTts();
    let audioPayload: TtsAudioPayload | null = null;

    if (canPlayAudio) {
      if (meta.resolveAudio) {
        try {
          audioPayload = await meta.resolveAudio();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.opts.onTtsError?.(msg);
          audioPayload = null;
        }
      } else {
        audioPayload = this.audioCache.get(cue.id) ?? null;
        if (!audioPayload) {
          try {
            audioPayload = await this.opts.synthesizeTts(cue.text);
            if (audioPayload && audioPayload.audioBase64) {
              this.audioCache.set(cue.id, audioPayload);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.opts.onTtsError?.(msg);
            audioPayload = null;
          }
        }
      }
    }

    if (this.destroyed || token !== this.speechToken) {
      return;
    }

    // Re-check mute after async TTS synthesis
    if (audioPayload && audioPayload.audioBase64 && !this.opts.getMuted()) {
      const video = this.opts.getVideo();
      if (cue.isOutro) {
        // When video is already ended/paused at the tail, skip ducking/pausing completely
        if (video && !video.ended && !video.paused) {
          this.applyVideoAudioDucking(video, { forceDuckInsteadOfPause: true });
        }
      } else if (video && !video.paused) {
        this.applyVideoAudioDucking(video);
      } else if (video && !meta.isSystemCue) {
        // Preserve existing behavior for script cues triggered manually when video may be paused
        this.applyVideoAudioDucking(video);
      }
      this.usingAudio = true;
      this.opts.onSimulatedSpeaking?.(false);
      this.emitState();

      // Schedule mid-speech complementary expression beat (refined if exact audio duration is reported)
      this.scheduleSecondaryExpression(cue, token, estimateSpeechDurationMs(cue.text));

      try {
        const handle = this.audioPlayer(
          audioPayload,
          this.opts.getVolume(),
          (lvl) => {
            if (token === this.speechToken && !this.destroyed) {
              this.opts.onLipSync?.(lvl);
            }
          },
          (durationMs) => {
            if (
              token === this.speechToken &&
              !this.destroyed &&
              this.isSpeaking &&
              Number.isFinite(durationMs) &&
              durationMs > 500
            ) {
              this.scheduleSecondaryExpression(cue, token, durationMs);
            }
          }
        );
        this.currentPlayback = handle;
        await handle.finished;
        if (token === this.speechToken && !this.destroyed) {
          this.finishSpeech(token);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.onTtsError?.(msg);
        if (token === this.speechToken && !this.destroyed) {
          this.currentPlayback = null;
          this.usingAudio = false;
          this.restoreVideoAudio(false);
          this.opts.onLipSync?.(0);
          await this.runSimulatedSpeech(cue, token);
        }
      } finally {
        if (token === this.speechToken) {
          this.currentPlayback = null;
          this.opts.onLipSync?.(0);
          this.restoreVideoAudio(false);
        }
      }
      return;
    }

    // Fallback: bubble + multi-beat expression + simulated mouth cadence (no ducking when muted/no audio)
    await this.runSimulatedSpeech(cue, token);
  }

  private runSimulatedSpeech(cue: CompanionCue, token: number): Promise<void> {
    if (this.destroyed || token !== this.speechToken) {
      return Promise.resolve();
    }
    this.usingAudio = false;
    this.opts.onSimulatedSpeaking?.(true);
    this.emitState();

    const durationMs = estimateSpeechDurationMs(cue.text);
    this.scheduleSecondaryExpression(cue, token, durationMs);

    return new Promise((resolve) => {
      if (this.simulatedTimer !== null) {
        clearTimeout(this.simulatedTimer);
      }
      this.simulatedTimer = setTimeout(() => {
        this.simulatedTimer = null;
        if (token === this.speechToken && !this.destroyed) {
          this.finishSpeech(token);
        }
        resolve();
      }, durationMs);
    });
  }

  private clearQueueDrainTimer(): void {
    if (this.queueDrainTimer !== null) {
      clearTimeout(this.queueDrainTimer);
      this.queueDrainTimer = null;
    }
  }

  private finishSpeech(token: number): void {
    if (token !== this.speechToken) return;
    this.currentPlayback = null;
    this.clearSecondaryExprTimer();
    if (this.simulatedTimer !== null) {
      clearTimeout(this.simulatedTimer);
      this.simulatedTimer = null;
    }
    this.isSpeaking = false;
    this.usingAudio = false;
    this.activeCue = null;
    this.lastSpeechEndedAt = Date.now();
    this.opts.onSimulatedSpeaking?.(false);
    this.opts.onLipSync?.(0);
    this.opts.onExpression?.('default');
    this.restoreVideoAudio(false);
    this.emitState();

    // Drain pending outro queued from `ended` during a mid-video cue before idle reactions
    if (this.pendingOutroAfterSpeech && this.enabled && !this.destroyed) {
      this.pendingOutroAfterSpeech = false;
      if (!this.hasOutroPlayedForSession()) {
        const outroCue = this.cues.find((c) => c.isOutro);
        if (outroCue) {
          this.outroPlayedForKey = this.videoSessionKey;
          void this.deliverCue(outroCue);
          return;
        }
      }
    }

    // Drain any queued system notification cleanly after a brief breathing pause
    if (this.pendingSystemQueue.length > 0 && this.enabled && !this.destroyed) {
      const nextId = this.pendingSystemQueue.shift()!;
      this.clearQueueDrainTimer();
      this.queueDrainTimer = setTimeout(() => {
        this.queueDrainTimer = null;
        if (!this.destroyed && this.enabled && !this.isSpeaking) {
          void this.deliverSystemCueNow(nextId);
        }
      }, SYSTEM_QUEUE_GAP_MS);
      return;
    }

    if (this.enabled && !this.destroyed) {
      this.scheduleNextIdleReaction();
    }
  }

  private stopCompanionSpeechOnly(restoreVolumeWithoutPlay: boolean): void {
    this.speechToken += 1;
    this.clearSecondaryExprTimer();
    this.clearQueueDrainTimer();
    if (this.currentPlayback) {
      const pb = this.currentPlayback;
      this.currentPlayback = null;
      pb.stop();
    }
    if (this.simulatedTimer !== null) {
      clearTimeout(this.simulatedTimer);
      this.simulatedTimer = null;
    }
    this.isSpeaking = false;
    this.usingAudio = false;
    this.activeCue = null;
    this.opts.onSimulatedSpeaking?.(false);
    this.opts.onLipSync?.(0);
    if (restoreVolumeWithoutPlay) {
      const st = this.duckState;
      this.duckState = null;
      this.clearRampTimer();
      if (st && !st.pausedByCompanion) {
        try {
          st.video.volume = clamp01(st.originalVolume);
        } catch {
          // ignore
        }
      }
    } else {
      this.restoreVideoAudio(true);
    }
  }

  public stopSpeaking(suppressVideoResume = false): void {
    this.clearExternalTimers();
    this.externalReading = false;
    this.stopCompanionSpeechOnly(suppressVideoResume);
    this.opts.onExpression?.('default');
    this.emitState();

    if (this.enabled && !this.destroyed) {
      this.scheduleNextIdleReaction();
    }
  }

  // -------------------------------------------------------------------------
  // Idle Watching-Along Micro-Expression Scheduler
  // -------------------------------------------------------------------------

  private clearIdleTimers(resetPose = false): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.idleHoldTimer !== null) {
      clearTimeout(this.idleHoldTimer);
      this.idleHoldTimer = null;
    }
    if (resetPose) {
      this.opts.onIdlePose?.(null);
    }
  }

  private scheduleNextIdleReaction(): void {
    this.clearIdleTimers(false);
    if (this.destroyed || !this.enabled || this.isSpeaking || this.isPageHidden()) {
      return;
    }
    const minMs = Math.max(500, this.opts.idleExprMinMs ?? DEFAULT_IDLE_EXPR_MIN_MS);
    const maxMs = Math.max(minMs, this.opts.idleExprMaxMs ?? DEFAULT_IDLE_EXPR_MAX_MS);
    const delayMs = Math.round(minMs + this.random() * (maxMs - minMs));

    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.triggerIdleReaction();
    }, delayMs);
  }

  private triggerIdleReaction(): void {
    if (this.destroyed || !this.enabled || this.isPageHidden()) return;
    if (this.isSpeaking) {
      this.scheduleNextIdleReaction();
      return;
    }

    const video = this.opts.getVideo();
    if (!video || video.paused) {
      // Video is paused or absent: stay calm and check again on next idle window
      this.scheduleNextIdleReaction();
      return;
    }

    const quietMs = Date.now() - this.lastSpeechEndedAt;
    const sleepyThreshold = this.opts.sleepyAfterQuietMs ?? DEFAULT_SLEEPY_AFTER_QUIET_MS;
    let chosen: NekoExpression;
    if (quietMs >= sleepyThreshold && this.lastIdleExpr !== 'sleepy' && this.random() < 0.35) {
      chosen = 'sleepy';
    } else {
      const pool = IDLE_WATCH_EXPRESSIONS.filter((e) => e !== this.lastIdleExpr);
      const idx = Math.floor(this.random() * pool.length);
      chosen = pool[idx] ?? 'cat';
    }

    this.lastIdleExpr = chosen;
    this.opts.onExpression?.(chosen);

    // Subtle curious head tilt looking toward the video
    const tiltDir = this.random() < 0.5 ? -1 : 1;
    const pose: IdleAttentionPose =
      chosen === 'sleepy'
        ? { tiltZ: tiltDir * 6.5, lookX: -0.25, lookY: -0.25 }
        : {
            tiltZ: tiltDir * (4.2 + this.random() * 3.0),
            lookX: -0.35 - this.random() * 0.25,
            lookY: (this.random() - 0.4) * 0.25,
          };
    this.opts.onIdlePose?.(pose);

    const holdMs = Math.max(400, this.opts.idleExprHoldMs ?? DEFAULT_IDLE_EXPR_HOLD_MS);
    this.idleHoldTimer = setTimeout(() => {
      this.idleHoldTimer = null;
      if (this.destroyed || !this.enabled || this.isSpeaking) return;
      this.opts.onExpression?.('default');
      this.opts.onIdlePose?.(null);
      this.scheduleNextIdleReaction();
    }, holdMs);
  }

  // -------------------------------------------------------------------------
  // Smart Video Audio Ducking & Volume Restoration
  // -------------------------------------------------------------------------

  private clearRampTimer(): void {
    if (this.rampTimer !== null) {
      clearInterval(this.rampTimer);
      this.rampTimer = null;
    }
  }

  private rampVolume(
    video: ControllableVideoElement,
    targetVolume: number,
    durationMs: number
  ): void {
    this.clearRampTimer();
    const clampedTarget = clamp01(targetVolume);
    if (durationMs <= 0) {
      try {
        video.volume = clampedTarget;
      } catch {
        // ignore read-only volume errors
      }
      return;
    }
    const startVol = clamp01(video.volume);
    const steps = 6;
    const stepMs = Math.max(15, Math.round(durationMs / steps));
    let currentStep = 0;

    this.rampTimer = setInterval(() => {
      currentStep += 1;
      const ratio = Math.min(1, currentStep / steps);
      try {
        video.volume = startVol + (clampedTarget - startVol) * ratio;
      } catch {
        this.clearRampTimer();
        return;
      }
      if (ratio >= 1) {
        this.clearRampTimer();
      }
    }, stepMs);
  }

  private applyVideoAudioDucking(
    video: ControllableVideoElement,
    options?: { forceDuckInsteadOfPause?: boolean }
  ): void {
    const behavior = this.opts.getAudioBehavior();
    if (behavior === 'mix') return;

    // Idempotent: never overwrite originalVolume if already ducking this video!
    if (this.duckState && this.duckState.video === video) {
      return;
    }
    if (this.duckState) {
      this.restoreVideoAudio(true);
    }

    const originalVolume = clamp01(video.volume);
    if (behavior === 'pause' && !options?.forceDuckInsteadOfPause) {
      const wasPlaying = !video.paused;
      this.duckState = {
        video,
        originalVolume,
        pausedByCompanion: wasPlaying,
      };
      if (wasPlaying) {
        try {
          video.pause?.();
        } catch {
          // ignore
        }
      }
      return;
    }

    // Smart Audio Ducking: smoothly lower to 25% of original volume
    const duckRatio = this.opts.duckRatio ?? DEFAULT_DUCK_RATIO;
    const rampMs = this.opts.duckRampMs ?? DEFAULT_DUCK_RAMP_MS;
    this.duckState = {
      video,
      originalVolume,
      pausedByCompanion: false,
    };
    this.rampVolume(video, originalVolume * duckRatio, rampMs);
  }

  public restoreVideoAudio(immediate = false): void {
    this.clearRampTimer();
    const state = this.duckState;
    if (!state) return;
    this.duckState = null;

    if (state.pausedByCompanion) {
      const atEnd =
        Boolean(state.video.ended) ||
        (Number.isFinite(state.video.duration) &&
          state.video.duration > 0 &&
          state.video.currentTime >= state.video.duration - 0.5);
      if (state.video.paused && !atEnd) {
        try {
          void Promise.resolve(state.video.play?.()).catch(() => {});
        } catch {
          // ignore autoplay rejections
        }
      }
      return;
    }

    const rampMs = immediate ? 0 : (this.opts.duckRampMs ?? DEFAULT_DUCK_RAMP_MS);
    this.rampVolume(state.video, state.originalVolume, rampMs);
  }

  private startPolling(): void {
    if (this.pollTimer !== null) return;
    const intervalMs = Math.max(200, this.opts.pollIntervalMs ?? DEFAULT_POLL_MS);
    this.pollTimer = setInterval(() => this.tick(), intervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.subtitleReplanEpoch += 1;
    this.pendingSystemQueue = [];
    this.pendingOutroAfterSpeech = false;
    this.detachEndedListener();
    this.clearQueueDrainTimer();
    this.clearExternalTimers();
    this.externalReading = false;
    this.clearIdleTimers(true);
    this.clearSecondaryExprTimer();
    this.stopPolling();
    this.stopSpeaking();
    this.restoreVideoAudio(true);
    this.systemPreloader.destroy();
    this.eventTarget?.removeEventListener('pagehide', this.handleWindowUnload);
    this.eventTarget?.removeEventListener('beforeunload', this.handleWindowUnload);
    this.documentTarget?.removeEventListener('visibilitychange', this.handleVisibilityChange);
    if (this.sharedCtxRef.ctx) {
      try {
        void this.sharedCtxRef.ctx.close();
      } catch {
        // ignore
      }
      this.sharedCtxRef.ctx = null;
    }
  }
}
