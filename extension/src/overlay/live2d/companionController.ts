import type { CompanionCue } from '../../shared/companionPlanner';
import type { CompanionAudioBehavior, NekoExpression } from '../../shared/live2dSettings';

export interface ControllableVideoElement {
  currentTime: number;
  duration: number;
  volume: number;
  paused: boolean;
  play?: () => Promise<void> | void;
  pause?: () => void;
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
  onLipSync?: (level: number) => void;
  onSimulatedSpeaking?: (active: boolean) => void;
  onTtsError?: (message: string) => void;
  playAudio?: (
    payload: TtsAudioPayload,
    volume: number,
    onLipSync: (level: number) => void
  ) => AudioPlaybackHandle;
  pollIntervalMs?: number;
  duckRatio?: number;
  duckRampMs?: number;
  prefetchAheadCount?: number;
  maxPrefetchConcurrency?: number;
  eventTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
}

const DEFAULT_POLL_MS = 500;
const DEFAULT_DUCK_RATIO = 0.25;
const DEFAULT_DUCK_RAMP_MS = 180;
const DEFAULT_PREFETCH_AHEAD = 3;
const DEFAULT_PREFETCH_CONCURRENCY = 2;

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

function createWebAudioPlayer(
  sharedCtxRef: { ctx: AudioContext | null }
): NonNullable<CompanionControllerOptions['playAudio']> {
  return (payload, volume, onLipSync) => {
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

  private enabled = false;
  private destroyed = false;
  private cues: CompanionCue[] = [];
  private playedIds = new Set<string>();
  private audioCache = new Map<string, TtsAudioPayload>();
  private prefetchInFlight = new Set<string>();
  private cacheEpoch = 0;

  private activeCue: CompanionCue | null = null;
  private isSpeaking = false;
  private usingAudio = false;
  private speechToken = 0;

  private currentPlayback: AudioPlaybackHandle | null = null;
  private simulatedTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private rampTimer: ReturnType<typeof setInterval> | null = null;
  private duckState: DuckState | null = null;
  private eventTarget: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;

  private readonly handleWindowUnload = () => {
    this.restoreVideoAudio(true);
  };

  constructor(options: CompanionControllerOptions) {
    this.opts = options;
    this.audioPlayer = options.playAudio ?? createWebAudioPlayer(this.sharedCtxRef);
    this.eventTarget =
      options.eventTarget !== undefined
        ? options.eventTarget
        : typeof window !== 'undefined'
          ? window
          : null;

    this.eventTarget?.addEventListener('pagehide', this.handleWindowUnload);
    this.eventTarget?.addEventListener('beforeunload', this.handleWindowUnload);
  }

  public getState(): CompanionSpeechState {
    return {
      activeCue: this.activeCue,
      isSpeaking: this.isSpeaking,
      usingAudio: this.usingAudio,
      prefetchedIds: Array.from(this.audioCache.keys()),
      playedIds: Array.from(this.playedIds),
    };
  }

  private emitState(): void {
    this.opts.onStateChange?.(this.getState());
  }

  public setEnabled(enabled: boolean): void {
    if (this.destroyed) return;
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      this.startPolling();
      this.prefetchUpcoming();
    } else {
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
          void this.runSimulatedSpeech(this.activeCue.text, this.speechToken);
        } else {
          this.opts.onSimulatedSpeaking?.(false);
          this.emitState();
        }
      } else {
        this.restoreVideoAudio(true);
      }
    } else if (this.enabled) {
      this.prefetchUpcoming();
    }
  }

  public setCues(cues: CompanionCue[]): void {
    if (this.destroyed) return;
    this.stopSpeaking();
    this.restoreVideoAudio(true);
    this.cacheEpoch += 1;
    this.cues = [...cues].sort((a, b) => a.triggerSec - b.triggerSec);
    this.playedIds.clear();
    this.audioCache.clear();
    this.prefetchInFlight.clear();
    this.emitState();
    if (this.enabled && !this.opts.getMuted()) {
      this.prefetchUpcoming();
    }
  }

  public invalidateAudioCache(): void {
    if (this.destroyed) return;
    this.cacheEpoch += 1;
    this.audioCache.clear();
    this.prefetchInFlight.clear();
    this.emitState();
    if (this.enabled && !this.opts.getMuted()) {
      this.prefetchUpcoming();
    }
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
        : (this.opts.getVideo()?.currentTime ?? 0);
    const aheadCount = Math.max(1, this.opts.prefetchAheadCount ?? DEFAULT_PREFETCH_AHEAD);
    const maxConcurrency = Math.max(
      1,
      this.opts.maxPrefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY
    );

    const upcoming = this.cues
      .filter((c) => !this.playedIds.has(c.id) && c.triggerSec >= nowTime - 2)
      .slice(0, aheadCount);

    const candidates =
      upcoming.length > 0
        ? upcoming
        : this.cues.filter((c) => !this.playedIds.has(c.id)).slice(0, aheadCount);

    const epoch = this.cacheEpoch;
    for (const cue of candidates) {
      if (this.prefetchInFlight.size >= maxConcurrency) break;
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
            const videoTime = this.opts.getVideo()?.currentTime ?? 0;
            const remaining = this.cues
              .filter(
                (c) =>
                  !this.playedIds.has(c.id) &&
                  c.triggerSec >= videoTime - 2 &&
                  !this.audioCache.has(c.id) &&
                  !this.prefetchInFlight.has(c.id)
              )
              .slice(0, Math.max(1, this.opts.prefetchAheadCount ?? DEFAULT_PREFETCH_AHEAD));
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
    if (this.destroyed || !this.enabled || this.isSpeaking) return;
    const video = this.opts.getVideo();
    if (!video || video.paused) return;
    const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;

    const match = this.cues.find(
      (cue) =>
        !this.playedIds.has(cue.id) &&
        cue.triggerSec <= currentTime &&
        currentTime <= cue.triggerSec + 4
    );
    if (match) {
      void this.deliverCue(match);
    }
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

  public async deliverCue(cue: CompanionCue): Promise<void> {
    if (this.destroyed) return;
    const token = ++this.speechToken;
    this.playedIds.add(cue.id);

    this.activeCue = cue;
    this.isSpeaking = true;
    this.usingAudio = false;
    this.opts.onExpression?.(cue.expression);
    this.emitState();

    // Rolling pre-load next cues ahead of this trigger point
    this.prefetchUpcoming(cue.triggerSec + 1);

    const canPlayAudio = !this.opts.getMuted() && this.opts.canUseTts();
    let audioPayload: TtsAudioPayload | null = null;

    if (canPlayAudio) {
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

    if (this.destroyed || token !== this.speechToken) {
      return;
    }

    // Re-check mute after async TTS synthesis
    if (audioPayload && audioPayload.audioBase64 && !this.opts.getMuted()) {
      const video = this.opts.getVideo();
      if (video) {
        this.applyVideoAudioDucking(video);
      }
      this.usingAudio = true;
      this.opts.onSimulatedSpeaking?.(false);
      this.emitState();

      try {
        const handle = this.audioPlayer(audioPayload, this.opts.getVolume(), (lvl) => {
          if (token === this.speechToken && !this.destroyed) {
            this.opts.onLipSync?.(lvl);
          }
        });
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
          await this.runSimulatedSpeech(cue.text, token);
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

    // Fallback: bubble + expression + simulated mouth cadence (no ducking when muted/no audio)
    await this.runSimulatedSpeech(cue.text, token);
  }

  private runSimulatedSpeech(text: string, token: number): Promise<void> {
    if (this.destroyed || token !== this.speechToken) {
      return Promise.resolve();
    }
    this.usingAudio = false;
    this.opts.onSimulatedSpeaking?.(true);
    this.emitState();

    const durationMs = Math.max(2200, Math.min(6200, text.length * 185));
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

  private finishSpeech(token: number): void {
    if (token !== this.speechToken) return;
    this.currentPlayback = null;
    if (this.simulatedTimer !== null) {
      clearTimeout(this.simulatedTimer);
      this.simulatedTimer = null;
    }
    this.isSpeaking = false;
    this.usingAudio = false;
    this.activeCue = null;
    this.opts.onSimulatedSpeaking?.(false);
    this.opts.onLipSync?.(0);
    this.opts.onExpression?.('default');
    this.restoreVideoAudio(false);
    this.emitState();
  }

  public stopSpeaking(): void {
    this.speechToken += 1;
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
    this.opts.onExpression?.('default');
    this.restoreVideoAudio(true);
    this.emitState();
  }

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

  private applyVideoAudioDucking(video: ControllableVideoElement): void {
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
    if (behavior === 'pause') {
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
      if (state.video.paused) {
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
    this.stopPolling();
    this.stopSpeaking();
    this.restoreVideoAudio(true);
    this.eventTarget?.removeEventListener('pagehide', this.handleWindowUnload);
    this.eventTarget?.removeEventListener('beforeunload', this.handleWindowUnload);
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
