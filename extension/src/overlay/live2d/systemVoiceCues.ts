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
  /** Default/first variant text kept for convenience */
  text: string;
  /** 5 distinct lively, meta-free Chinese variants per cue type */
  variants: readonly string[];
  expression: NekoExpression;
  secondaryExpression: NekoExpression;
  basis: string;
  preloadByDefault: boolean;
}

export const SYSTEM_VOICE_CUES: Record<SystemVoiceCueId, SystemVoiceCueDefinition> = {
  stt_done: {
    id: 'stt_done',
    text: '语音转好啦，字幕已经铺整齐咯！',
    variants: [
      '语音转好啦，字幕已经铺整齐咯！',
      '识别搞定，现在可以放心看内容啦！',
      '字幕提取完成，重点一眼就能找到！',
      '全部听写完毕，随时可以问我哟！',
      '转文字完成啦，快来看看准确不喵！',
    ],
    expression: 'surprised',
    secondaryExpression: 'happy',
    basis: '语音转文字',
    preloadByDefault: true,
  },
  summary_done: {
    id: 'summary_done',
    text: '总结写好啦，重点都帮你理清楚咯！',
    variants: [
      '总结写好啦，重点都帮你理清楚咯！',
      '核心内容整理完毕，快瞄一眼吧！',
      '这份省流笔记出炉啦，干货满满哟！',
      '梳理好啦，关键脉络全都在这儿！',
      '搞定收工，精华总结已经递给你喵！',
    ],
    expression: 'winkR',
    secondaryExpression: 'happy',
    basis: '视频总结',
    preloadByDefault: true,
  },
  companion_ready: {
    id: 'companion_ready',
    text: '我来啦，搬好小板凳一起看咯！',
    variants: [
      '我来啦，搬好小板凳一起看咯！',
      '就位完毕，高能处我可不会错过！',
      '开看开看，今天也陪你刷到最后喵！',
      '上线咯，有好看的画面记得一起乐！',
      '准备好啦，零食拿稳我们开始吧！',
    ],
    expression: 'cat',
    secondaryExpression: 'happy',
    basis: '陪看上线',
    preloadByDefault: true,
  },
  stt_failed: {
    id: 'stt_failed',
    text: '哎呀，语音转文字失败了，快检查一下设置吧！',
    variants: [
      '哎呀，语音转文字失败了，快检查一下设置吧！',
      '呜，刚刚没识别成功，再试一次或者看看配置？',
      '转文字卡住啦，检查一下密钥和网络吧！',
      '这次识别翻车了，稍后重试应该就好喵！',
      '没能顺利提取字幕，麻烦看一眼服务设置咯！',
    ],
    expression: 'puff',
    secondaryExpression: 'shy',
    basis: '识别失败',
    preloadByDefault: true,
  },
};

export const PRELOAD_SYSTEM_CUE_IDS: readonly SystemVoiceCueId[] = [
  'companion_ready',
  'stt_done',
  'summary_done',
  'stt_failed',
] as const;

export function buildSystemVoiceCue(
  id: SystemVoiceCueId,
  seq = Date.now(),
  variantIndex = 0
): CompanionCue {
  const def = SYSTEM_VOICE_CUES[id];
  const idx = Math.max(0, Math.min(def.variants.length - 1, Math.floor(variantIndex)));
  return {
    id: `sys_${id}_${seq}_v${idx}`,
    triggerSec: 0,
    text: def.variants[idx],
    expression: def.expression,
    secondaryExpression: def.secondaryExpression,
    basis: def.basis,
  };
}

export interface SystemVoicePreloaderOptions {
  synthesizeTts: (text: string) => Promise<SystemVoiceAudioPayload | null>;
  canUseTts: () => boolean;
  getMuted: () => boolean;
  maxConcurrency?: number;
  immediateVariantsPerCue?: number;
  trickleDelayMs?: number;
  random?: () => number;
}

interface VariantKeyObj {
  id: SystemVoiceCueId;
  variantIndex: number;
  key: string;
}

function makeVariantKey(id: SystemVoiceCueId, variantIndex: number): string {
  return `${id}:${variantIndex}`;
}

/**
 * Multi-variant preloader for reusable system notification voices, backed by the
 * MV3 Background Cache API (voice-keyed isolation, zero duplicate calls on hit).
 * Warms initial variants immediately with bounded concurrency (<= 2), trickles
 * remaining variants in the background, and never plays the same variant twice in a row.
 */
export class SystemVoicePreloader {
  private readonly opts: SystemVoicePreloaderOptions;
  private readonly maxConcurrency: number;
  private readonly immediateVariantsPerCue: number;
  private readonly trickleDelayMs: number;
  private readonly randomFn: () => number;

  private readonly cache = new Map<string, SystemVoiceAudioPayload>();
  private readonly inFlight = new Map<string, Promise<SystemVoiceAudioPayload | null>>();
  private readonly lastPlayedVariant = new Map<SystemVoiceCueId, number>();
  private phase1Queue: VariantKeyObj[] = [];
  private phase2Queue: VariantKeyObj[] = [];
  private trickleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCount = 0;
  private epoch = 0;
  private voiceSignature = '';
  private destroyed = false;

  constructor(options: SystemVoicePreloaderOptions) {
    this.opts = options;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 2);
    this.immediateVariantsPerCue = Math.max(1, options.immediateVariantsPerCue ?? 2);
    this.trickleDelayMs = Math.max(0, options.trickleDelayMs ?? 350);
    this.randomFn = options.random ?? Math.random;
  }

  public getVoiceSignature(): string {
    return this.voiceSignature;
  }

  public getActiveFetchCount(): number {
    return this.activeCount;
  }

  public getCachedAudio(id: SystemVoiceCueId, variantIndex?: number): SystemVoiceAudioPayload | null {
    if (variantIndex !== undefined) {
      return this.cache.get(makeVariantKey(id, variantIndex)) ?? null;
    }
    const prefix = `${id}:`;
    for (const [key, val] of this.cache.entries()) {
      if (key.startsWith(prefix)) return val;
    }
    return null;
  }

  public getCachedVariantsFor(id: SystemVoiceCueId): number[] {
    const prefix = `${id}:`;
    const indices: number[] = [];
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        const idx = parseInt(key.slice(prefix.length), 10);
        if (Number.isFinite(idx)) indices.push(idx);
      }
    }
    return indices.sort((a, b) => a - b);
  }

  public getPreloadedIds(): SystemVoiceCueId[] {
    const seen = new Set<SystemVoiceCueId>();
    for (const key of this.cache.keys()) {
      const id = key.split(':')[0] as SystemVoiceCueId;
      seen.add(id);
    }
    return Array.from(seen);
  }

  public setInitialVoiceSignatureIfUnset(signature: string): void {
    if (!this.voiceSignature && signature) {
      this.voiceSignature = signature;
    }
  }

  public invalidate(nextVoiceSignature?: string): boolean {
    if (nextVoiceSignature !== undefined && nextVoiceSignature === this.voiceSignature) {
      return false;
    }
    if (nextVoiceSignature !== undefined) {
      this.voiceSignature = nextVoiceSignature;
    }
    this.epoch += 1;
    if (this.trickleTimer !== null) {
      clearTimeout(this.trickleTimer);
      this.trickleTimer = null;
    }
    this.phase1Queue = [];
    this.phase2Queue = [];
    this.cache.clear();
    this.inFlight.clear();
    this.activeCount = 0;
    return true;
  }

  /**
   * Picks a random variant for `id`, never repeating the immediately preceding index
   * when multiple variants exist, and preferring already-cached variants.
   */
  public pickNextVariant(id: SystemVoiceCueId): { variantIndex: number; text: string } {
    const def = SYSTEM_VOICE_CUES[id];
    const count = def.variants.length;
    if (count <= 1) {
      this.lastPlayedVariant.set(id, 0);
      return { variantIndex: 0, text: def.variants[0] };
    }
    const last = this.lastPlayedVariant.get(id);
    const eligible: number[] = [];
    for (let i = 0; i < count; i++) {
      if (i !== last) eligible.push(i);
    }
    const cachedEligible = eligible.filter((i) => this.cache.has(makeVariantKey(id, i)));
    const pool = cachedEligible.length > 0 ? cachedEligible : eligible;
    const rawRand = this.randomFn();
    const safeRand = Number.isFinite(rawRand) ? Math.max(0, Math.min(0.999999, rawRand)) : 0;
    const chosen = pool[Math.floor(safeRand * pool.length)] ?? pool[0];
    this.lastPlayedVariant.set(id, chosen);
    return { variantIndex: chosen, text: def.variants[chosen] };
  }

  public preload(ids: readonly SystemVoiceCueId[] = PRELOAD_SYSTEM_CUE_IDS): void {
    if (this.destroyed || this.opts.getMuted() || !this.opts.canUseTts()) {
      return;
    }
    const queuedKeys = new Set([
      ...this.phase1Queue.map((q) => q.key),
      ...this.phase2Queue.map((q) => q.key),
    ]);
    for (const id of ids) {
      const variants = SYSTEM_VOICE_CUES[id].variants;
      for (let v = 0; v < variants.length; v++) {
        const key = makeVariantKey(id, v);
        if (this.cache.has(key) || this.inFlight.has(key) || queuedKeys.has(key)) continue;
        queuedKeys.add(key);
        const item: VariantKeyObj = { id, variantIndex: v, key };
        if (v < this.immediateVariantsPerCue) {
          this.phase1Queue.push(item);
        } else {
          this.phase2Queue.push(item);
        }
      }
    }
    this.pumpQueue();
  }

  private pumpQueue(): void {
    if (this.destroyed || this.opts.getMuted() || !this.opts.canUseTts()) {
      return;
    }
    while (this.activeCount < this.maxConcurrency && this.phase1Queue.length > 0) {
      const next = this.phase1Queue.shift()!;
      void this.fetchAndCache(next.id, next.variantIndex, true);
    }

    if (
      this.phase1Queue.length === 0 &&
      this.phase2Queue.length > 0 &&
      this.activeCount < this.maxConcurrency &&
      this.trickleTimer === null
    ) {
      if (this.trickleDelayMs <= 0) {
        while (this.activeCount < this.maxConcurrency && this.phase2Queue.length > 0) {
          const next = this.phase2Queue.shift()!;
          void this.fetchAndCache(next.id, next.variantIndex, true);
        }
      } else {
        const reqEpoch = this.epoch;
        this.trickleTimer = setTimeout(() => {
          this.trickleTimer = null;
          if (
            this.destroyed ||
            reqEpoch !== this.epoch ||
            this.opts.getMuted() ||
            !this.opts.canUseTts()
          ) {
            return;
          }
          if (this.activeCount < this.maxConcurrency && this.phase2Queue.length > 0) {
            const next = this.phase2Queue.shift()!;
            void this.fetchAndCache(next.id, next.variantIndex, true);
          }
          this.pumpQueue();
        }, this.trickleDelayMs);
      }
    }
  }

  public async getOrSynthesize(id: SystemVoiceCueId): Promise<SystemVoiceAudioPayload | null> {
    const picked = this.pickNextVariant(id);
    return this.getOrSynthesizeVariant(id, picked.variantIndex);
  }

  public async getOrSynthesizeVariant(
    id: SystemVoiceCueId,
    variantIndex: number
  ): Promise<SystemVoiceAudioPayload | null> {
    if (this.destroyed || this.opts.getMuted() || !this.opts.canUseTts()) {
      return null;
    }
    const key = makeVariantKey(id, variantIndex);
    const cached = this.cache.get(key);
    if (cached) return cached;

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    this.phase1Queue = this.phase1Queue.filter((q) => q.key !== key);
    this.phase2Queue = this.phase2Queue.filter((q) => q.key !== key);
    return this.fetchAndCache(id, variantIndex, false);
  }

  private fetchAndCache(
    id: SystemVoiceCueId,
    variantIndex: number,
    silent: boolean
  ): Promise<SystemVoiceAudioPayload | null> {
    const def = SYSTEM_VOICE_CUES[id];
    const safeIdx = Math.max(0, Math.min(def.variants.length - 1, variantIndex));
    const text = def.variants[safeIdx];
    const key = makeVariantKey(id, safeIdx);
    const reqEpoch = this.epoch;
    this.activeCount += 1;

    const promise = this.opts
      .synthesizeTts(text)
      .then((payload) => {
        if (this.destroyed || reqEpoch !== this.epoch) return null;
        if (payload && payload.audioBase64) {
          this.cache.set(key, payload);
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
          this.inFlight.delete(key);
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.pumpQueue();
        }
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  public destroy(): void {
    this.destroyed = true;
    this.epoch += 1;
    if (this.trickleTimer !== null) {
      clearTimeout(this.trickleTimer);
      this.trickleTimer = null;
    }
    this.phase1Queue = [];
    this.phase2Queue = [];
    this.cache.clear();
    this.inFlight.clear();
    this.activeCount = 0;
  }
}
