import type { CompanionCue } from '../../shared/companionPlanner';
import type { NekoExpression } from '../../shared/live2dSettings';

export type SystemVoiceCueId =
  | 'stt_done'
  | 'summary_done'
  | 'companion_ready'
  | 'stt_failed';

export interface SystemVoiceAudioPayload {
  audioBase64: string;
  contentType: string;
}

export interface SystemVoiceCueDefinition {
  id: SystemVoiceCueId;
  text: string;
  expression: NekoExpression;
  secondaryExpression: NekoExpression;
  basis: string;
  preloadByDefault: boolean;
}

export const SYSTEM_VOICE_CUES: Record<SystemVoiceCueId, SystemVoiceCueDefinition> = {
  stt_done: {
    id: 'stt_done',
    text: '语音转文字完成啦，字幕已经准备好咯！',
    expression: 'surprised',
    secondaryExpression: 'happy',
    basis: '语音转文字',
    preloadByDefault: true,
  },
  summary_done: {
    id: 'summary_done',
    text: '视频总结写好啦，重点都帮你理清楚咯！',
    expression: 'winkR',
    secondaryExpression: 'happy',
    basis: '视频总结',
    preloadByDefault: true,
  },
  companion_ready: {
    id: 'companion_ready',
    text: '陪看上线啦，弹幕我已经帮你盯紧咯！',
    expression: 'cat',
    secondaryExpression: 'happy',
    basis: '陪看上线',
    preloadByDefault: false,
  },
  stt_failed: {
    id: 'stt_failed',
    text: '哎呀，语音转文字失败了，快检查一下设置吧！',
    expression: 'puff',
    secondaryExpression: 'shy',
    basis: '识别失败',
    preloadByDefault: false,
  },
};

export const PRELOAD_SYSTEM_CUE_IDS: readonly SystemVoiceCueId[] = [
  'stt_done',
  'summary_done',
] as const;

export function buildSystemVoiceCue(id: SystemVoiceCueId, seq = Date.now()): CompanionCue {
  const def = SYSTEM_VOICE_CUES[id];
  return {
    id: `sys_${id}_${seq}`,
    triggerSec: 0,
    text: def.text,
    expression: def.expression,
    secondaryExpression: def.secondaryExpression,
    basis: def.basis,
  };
}

export interface SystemVoicePreloaderOptions {
  synthesizeTts: (text: string) => Promise<SystemVoiceAudioPayload | null>;
  canUseTts: () => boolean;
  getMuted: () => boolean;
}

/**
 * In-memory preloader for reusable system notification voices (`stt_done`,
 * `summary_done`, etc.), backed by Companion's persistent SHA-256 disk cache.
 * Deduplicates concurrent requests and cleanly invalidates when TTS voice/model changes.
 */
export class SystemVoicePreloader {
  private readonly opts: SystemVoicePreloaderOptions;
  private readonly cache = new Map<SystemVoiceCueId, SystemVoiceAudioPayload>();
  private readonly inFlight = new Map<SystemVoiceCueId, Promise<SystemVoiceAudioPayload | null>>();
  private epoch = 0;
  private voiceSignature = '';
  private destroyed = false;

  constructor(options: SystemVoicePreloaderOptions) {
    this.opts = options;
  }

  public getVoiceSignature(): string {
    return this.voiceSignature;
  }

  public getCachedAudio(id: SystemVoiceCueId): SystemVoiceAudioPayload | null {
    return this.cache.get(id) ?? null;
  }

  public getPreloadedIds(): SystemVoiceCueId[] {
    return Array.from(this.cache.keys());
  }

  public setInitialVoiceSignatureIfUnset(signature: string): void {
    if (!this.voiceSignature && signature) {
      this.voiceSignature = signature;
    }
  }

  /**
   * Invalidates cached buffers when voice/provider/model/speed settings change.
   * Returns `true` if cache was invalidated.
   */
  public invalidate(nextVoiceSignature?: string): boolean {
    if (nextVoiceSignature !== undefined && nextVoiceSignature === this.voiceSignature) {
      return false;
    }
    if (nextVoiceSignature !== undefined) {
      this.voiceSignature = nextVoiceSignature;
    }
    this.epoch += 1;
    this.cache.clear();
    this.inFlight.clear();
    return true;
  }

  public preload(ids: readonly SystemVoiceCueId[] = PRELOAD_SYSTEM_CUE_IDS): void {
    if (this.destroyed || this.opts.getMuted() || !this.opts.canUseTts()) {
      return;
    }
    for (const id of ids) {
      if (this.cache.has(id) || this.inFlight.has(id)) continue;
      void this.fetchAndCache(id, true);
    }
  }

  public async getOrSynthesize(id: SystemVoiceCueId): Promise<SystemVoiceAudioPayload | null> {
    if (this.destroyed || this.opts.getMuted() || !this.opts.canUseTts()) {
      return null;
    }
    const cached = this.cache.get(id);
    if (cached) return cached;

    const existing = this.inFlight.get(id);
    if (existing) return existing;

    return this.fetchAndCache(id, false);
  }

  private fetchAndCache(
    id: SystemVoiceCueId,
    silent: boolean
  ): Promise<SystemVoiceAudioPayload | null> {
    const def = SYSTEM_VOICE_CUES[id];
    const reqEpoch = this.epoch;

    const promise = this.opts
      .synthesizeTts(def.text)
      .then((payload) => {
        if (this.destroyed || reqEpoch !== this.epoch) return null;
        if (payload && payload.audioBase64) {
          this.cache.set(id, payload);
          return payload;
        }
        return null;
      })
      .catch((err) => {
        if (silent) return null;
        throw err;
      })
      .finally(() => {
        if (reqEpoch === this.epoch) {
          this.inFlight.delete(id);
        }
      });

    this.inFlight.set(id, promise);
    return promise;
  }

  public destroy(): void {
    this.destroyed = true;
    this.epoch += 1;
    this.cache.clear();
    this.inFlight.clear();
  }
}
