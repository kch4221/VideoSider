import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompanionCue } from '../../shared/companionPlanner';
import type { CompanionAudioBehavior, NekoExpression } from '../../shared/live2dSettings';
import {
  CompanionController,
  type AudioPlaybackHandle,
  type ControllableVideoElement,
  type TtsAudioPayload,
} from '../live2d/companionController';
import { computeSpeakingHeadMotion, type IdleAttentionPose } from '../live2d/nekoEngine';
import { SYSTEM_VOICE_CUES, SystemVoicePreloader } from '../live2d/systemVoiceCues';

function makeCue(id: string, triggerSec: number, text = `第${id}句吐槽`): CompanionCue {
  return { id, triggerSec, text, expression: 'happy', basis: '弹幕高能' };
}

function makeFakeWindowTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
      const fn = typeof cb === 'function' ? cb : cb.handleEvent.bind(cb);
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
      const fn = typeof cb === 'function' ? cb : cb.handleEvent.bind(cb);
      listeners.get(type)?.delete(fn);
    },
    emit: (type: string) => {
      listeners.get(type)?.forEach((fn) => fn(new Event(type)));
    },
  };
}

function createDeferredAudio(): {
  handle: AudioPlaybackHandle;
  resolve: () => void;
  reject: (err: Error) => void;
  stopped: () => boolean;
} {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  let wasStopped = false;
  const finished = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    handle: {
      stop: () => {
        wasStopped = true;
        resolve();
      },
      finished,
    },
    resolve,
    reject,
    stopped: () => wasStopped,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('CompanionController rolling TTS prefetch queue', () => {
  it('prefetches first 3 upcoming cues and rolling-prefetches the next cue when playing', async () => {
    const requestedTexts: string[] = [];
    const deferredByText = new Map<string, (val: TtsAudioPayload) => void>();

    const video: ControllableVideoElement = { currentTime: 0, duration: 400, volume: 0.8, paused: false };
    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      prefetchAheadCount: 3,
      maxPrefetchConcurrency: 3,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: (text) => {
        requestedTexts.push(text);
        return new Promise((resolve) => {
          deferredByText.set(text, resolve);
        });
      },
      playAudio: () => {
        const d = createDeferredAudio();
        setTimeout(() => d.resolve(), 0);
        return d.handle;
      },
    });

    const cues = [
      makeCue('c0', 10, '第一句'),
      makeCue('c1', 100, '第二句'),
      makeCue('c2', 200, '第三句'),
      makeCue('c3', 300, '第四句'),
    ];
    ctrl.setEnabled(true);
    ctrl.setCues(cues);

    // Immediately pre-fetches first 3 upcoming cues (not the 4th yet)
    expect(requestedTexts).toEqual(['第一句', '第二句', '第三句']);

    // Resolve all 3 prefetches
    deferredByText.get('第一句')?.({ audioBase64: 'AAA', contentType: 'audio/mpeg' });
    deferredByText.get('第二句')?.({ audioBase64: 'BBB', contentType: 'audio/mpeg' });
    deferredByText.get('第三句')?.({ audioBase64: 'CCC', contentType: 'audio/mpeg' });
    await Promise.resolve();
    await Promise.resolve();

    // Playing c0 triggers rolling prefetch for c3
    await ctrl.deliverCue(cues[0]);
    expect(requestedTexts).toContain('第四句');

    // Invalidating cache clears & re-prefetches remaining upcoming cues
    const countBefore = requestedTexts.length;
    ctrl.invalidateAudioCache();
    expect(requestedTexts.length).toBeGreaterThan(countBefore);

    ctrl.destroy();
  });
});

describe('CompanionController smart audio ducking & restoration invariants', () => {
  it('ducks video volume to 25% while speaking and restores exact original volume on completion', async () => {
    const video: ControllableVideoElement = { currentTime: 10, duration: 300, volume: 0.8, paused: false };
    const deferred = createDeferredAudio();

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      eventTarget: null,
      synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
      playAudio: () => deferred.handle,
    });

    ctrl.setEnabled(true);
    const playPromise = ctrl.deliverCue(makeCue('c0', 10, '正在说话'));
    await new Promise((r) => setTimeout(r, 10));

    // Ducked to 0.8 * 0.25 = 0.2
    expect(video.volume).toBeCloseTo(0.2, 5);

    deferred.resolve();
    await playPromise;

    // Restored cleanly to exact 0.8
    expect(video.volume).toBeCloseTo(0.8, 5);
    ctrl.destroy();
  });

  it('restores exact original volume on audio playback error and falls back gracefully', async () => {
    vi.useFakeTimers();
    const video: ControllableVideoElement = { currentTime: 10, duration: 300, volume: 0.6, paused: false };
    const simulatedStates: boolean[] = [];

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      eventTarget: null,
      onSimulatedSpeaking: (active) => simulatedStates.push(active),
      synthesizeTts: async () => ({ audioBase64: 'BAD', contentType: 'audio/mpeg' }),
      playAudio: () => {
        const d = createDeferredAudio();
        queueMicrotask(() => d.reject(new Error('decode failed')));
        return d.handle;
      },
    });

    ctrl.setEnabled(true);
    const p = ctrl.deliverCue(makeCue('err', 10, '出错兜底测试'));
    await vi.advanceTimersByTimeAsync(7000);
    await p;

    expect(video.volume).toBeCloseTo(0.6, 5);
    expect(simulatedStates).toContain(true);
    ctrl.destroy();
  });

  it('immediately restores volume on mute, destroy, and pagehide/beforeunload', async () => {
    for (const trigger of ['mute', 'destroy', 'pagehide', 'beforeunload'] as const) {
      const video: ControllableVideoElement = { currentTime: 10, duration: 300, volume: 0.72, paused: false };
      const winTarget = makeFakeWindowTarget();
      const deferred = createDeferredAudio();

      const ctrl = new CompanionController({
        getVideo: () => video,
        canUseTts: () => true,
        getVolume: () => 0.9,
        getAudioBehavior: () => 'ducking',
        getMuted: () => false,
        duckRampMs: 0,
        eventTarget: winTarget as unknown as Window,
        synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
        playAudio: () => deferred.handle,
      });

      ctrl.setEnabled(true);
      const p = ctrl.deliverCue(makeCue('x', 10, '中断测试'));
      await new Promise((r) => setTimeout(r, 10));
      expect(video.volume).toBeCloseTo(0.72 * 0.25, 5);

      if (trigger === 'mute') ctrl.setMuted(true);
      if (trigger === 'destroy') ctrl.destroy();
      if (trigger === 'pagehide') winTarget.emit('pagehide');
      if (trigger === 'beforeunload') winTarget.emit('beforeunload');

      expect(video.volume).toBeCloseTo(0.72, 5);
      deferred.resolve();
      ctrl.destroy();
      await p;
    }
  });

  it('supports pause mode and mix mode accurately', async () => {
    const runMode = async (mode: CompanionAudioBehavior) => {
      const playSpy = vi.fn();
      const pauseSpy = vi.fn(() => {
        video.paused = true;
      });
      const video: ControllableVideoElement = {
        currentTime: 5,
        duration: 120,
        volume: 0.9,
        paused: false,
        pause: pauseSpy,
        play: playSpy,
      };
      const deferred = createDeferredAudio();
      const ctrl = new CompanionController({
        getVideo: () => video,
        canUseTts: () => true,
        getVolume: () => 0.9,
        getAudioBehavior: () => mode,
        getMuted: () => false,
        duckRampMs: 0,
        eventTarget: null,
        synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
        playAudio: () => deferred.handle,
      });
      ctrl.setEnabled(true);
      const p = ctrl.deliverCue(makeCue('m', 5, '模式测试'));
      await new Promise((r) => setTimeout(r, 10));
      const midVolume = video.volume;
      const midPaused = video.paused;
      deferred.resolve();
      await p;
      ctrl.destroy();
      return { midVolume, midPaused, pauseSpy, playSpy, endVolume: video.volume };
    };

    const pausedRes = await runMode('pause');
    expect(pausedRes.midPaused).toBe(true);
    expect(pausedRes.pauseSpy).toHaveBeenCalledTimes(1);
    expect(pausedRes.playSpy).toHaveBeenCalledTimes(1);
    expect(pausedRes.endVolume).toBeCloseTo(0.9, 5);

    const mixRes = await runMode('mix');
    expect(mixRes.midPaused).toBe(false);
    expect(mixRes.midVolume).toBeCloseTo(0.9, 5);
    expect(mixRes.pauseSpy).not.toHaveBeenCalled();
  });
});

describe('Multi-beat expression transitions, speaking head motion, and idle micro-expressions', () => {
  it('transitions from primary to secondary/complementary expression mid-speech and settles back to default', async () => {
    vi.useFakeTimers();
    const expressions: NekoExpression[] = [];
    const video: ControllableVideoElement = { currentTime: 20, duration: 300, volume: 0.8, paused: false };
    const deferred = createDeferredAudio();

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      onExpression: (e) => expressions.push(e),
      synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
      playAudio: (_payload, _vol, _onLip, onDurationKnown) => {
        onDurationKnown?.(2000);
        return deferred.handle;
      },
    });

    ctrl.setEnabled(true);
    const cue: CompanionCue = {
      id: 'beat_1',
      triggerSec: 20,
      text: '哈哈哈哈“前面高能预警”！',
      expression: 'surprised',
      basis: '弹幕原话',
    };

    const p = ctrl.deliverCue(cue);
    await Promise.resolve();
    await Promise.resolve();
    expect(expressions).toEqual(['surprised']);

    // Advance past ~48% of 2000ms (960ms) -> complementary follow-up expression 'happy'
    await vi.advanceTimersByTimeAsync(1000);
    expect(expressions).toEqual(['surprised', 'happy']);

    deferred.resolve();
    await p;
    expect(expressions).toEqual(['surprised', 'happy', 'default']);
    expect(video.volume).toBeCloseTo(0.8, 5);
    ctrl.destroy();
  });

  it('runs lively idle watching-along micro-expressions while playing, and pauses when hidden or video paused', async () => {
    vi.useFakeTimers();
    const expressions: NekoExpression[] = [];
    const poses: Array<IdleAttentionPose | null> = [];
    let hidden = false;
    const video: ControllableVideoElement = { currentTime: 30, duration: 300, volume: 0.8, paused: false };
    const docTarget = makeFakeWindowTarget();

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => false,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => true,
      autoPreloadSystemCues: false,
      idleExprMinMs: 1000,
      idleExprMaxMs: 1000,
      idleExprHoldMs: 500,
      isPageHidden: () => hidden,
      random: () => 0.2,
      eventTarget: null,
      documentTarget: docTarget as unknown as Document,
      onExpression: (e) => expressions.push(e),
      onIdlePose: (pose) => poses.push(pose),
      synthesizeTts: async () => null,
    });

    ctrl.setEnabled(true);

    // First idle micro-expression fires at 1000ms
    await vi.advanceTimersByTimeAsync(1050);
    expect(expressions.length).toBe(1);
    expect(expressions[0]).not.toBe('default');
    expect(poses.some((p) => p !== null && p.tiltZ !== 0)).toBe(true);

    // Returns gently to default after holdMs (500ms)
    await vi.advanceTimersByTimeAsync(550);
    expect(expressions[expressions.length - 1]).toBe('default');

    // Second idle micro-expression never repeats the immediately preceding one
    await vi.advanceTimersByTimeAsync(1050);
    expect(expressions[2]).not.toBe(expressions[0]);

    // Pause video -> no new idle reactions fire
    await vi.advanceTimersByTimeAsync(550);
    const countBeforePause = expressions.length;
    video.paused = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(expressions.length).toBe(countBeforePause);

    // Hidden tab -> clears timers with zero CPU activity
    video.paused = false;
    hidden = true;
    docTarget.emit('visibilitychange');
    const countWhenHidden = expressions.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(expressions.length).toBe(countWhenHidden);

    ctrl.destroy();
  });

  it('couples speech RMS energy to natural head nod, tilt, and ear/ahoge bounce impulses', () => {
    const silent = computeSpeakingHeadMotion(1.0, 0.01, 0);
    expect(silent).toEqual({
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyX: 0,
      bodyZ: 0,
      earImpulse: 0,
      ahogeImpulse: 0,
    });

    const active = computeSpeakingHeadMotion(0.5, 0.72, 0.1);
    expect(Math.abs(active.angleX) + Math.abs(active.angleY) + Math.abs(active.angleZ)).toBeGreaterThan(2);
    expect(active.earImpulse).toBeGreaterThan(0);
    expect(active.ahogeImpulse).toBeGreaterThan(0);
  });
});

describe('Preloaded system notification voices (stt_done, summary_done, voice invalidation, queueing)', () => {
  it('preloads stt_done & summary_done on enable, plays from cache without re-fetching, and invalidates on voice change', async () => {
    const synthCalls: string[] = [];
    const video: ControllableVideoElement = { currentTime: 40, duration: 300, volume: 0.8, paused: false };

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: async (text) => {
        synthCalls.push(text);
        return { audioBase64: `AUDIO_${synthCalls.length}`, contentType: 'audio/mpeg' };
      },
      playAudio: () => {
        const d = createDeferredAudio();
        setTimeout(() => d.resolve(), 0);
        return d.handle;
      },
    });

    ctrl.setTtsVoiceSignature('volcengine|doubao|xiaohe|1');
    ctrl.setEnabled(true);
    await new Promise((r) => setTimeout(r, 15));

    // Automatically preloaded stt_done and summary_done once each
    expect(synthCalls).toEqual([
      SYSTEM_VOICE_CUES.stt_done.text,
      SYSTEM_VOICE_CUES.summary_done.text,
    ]);
    expect(ctrl.getPreloadedSystemCueIds().sort()).toEqual(['stt_done', 'summary_done']);

    // Firing stt_done and summary_done uses preloaded buffers with ZERO extra TTS requests
    await ctrl.notifySystemEvent('stt_done');
    await ctrl.notifySystemEvent('summary_done');
    expect(synthCalls).toHaveLength(2);
    expect(video.volume).toBeCloseTo(0.8, 5);

    // Changing TTS voice in Settings invalidates cache and re-preloads with new voice
    ctrl.setTtsVoiceSignature('volcengine|doubao|vivi|1');
    await new Promise((r) => setTimeout(r, 15));
    expect(synthCalls).toHaveLength(4);
    expect(synthCalls.slice(2)).toEqual([
      SYSTEM_VOICE_CUES.stt_done.text,
      SYSTEM_VOICE_CUES.summary_done.text,
    ]);

    ctrl.destroy();
  });

  it('queues system notification cleanly without interrupting an active cue and restores volume reliably', async () => {
    const deliveredTexts: string[] = [];
    const video: ControllableVideoElement = { currentTime: 10, duration: 300, volume: 0.75, paused: false };
    const firstAudio = createDeferredAudio();
    let playCount = 0;

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      onStateChange: (st) => {
        if (st.activeCue && !deliveredTexts.includes(st.activeCue.text)) {
          deliveredTexts.push(st.activeCue.text);
        }
      },
      synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
      playAudio: () => {
        playCount += 1;
        if (playCount === 1) return firstAudio.handle;
        const d = createDeferredAudio();
        setTimeout(() => d.resolve(), 10);
        return d.handle;
      },
    });

    ctrl.setEnabled(true);
    const activePromise = ctrl.deliverCue(makeCue('busy', 10, '正在吐槽弹幕'));
    await new Promise((r) => setTimeout(r, 15));
    expect(video.volume).toBeCloseTo(0.75 * 0.25, 5);

    // Trigger summary_done while busy -> must NOT stop active playback
    await ctrl.notifySystemEvent('summary_done');
    expect(firstAudio.stopped()).toBe(false);
    expect(deliveredTexts).toEqual(['正在吐槽弹幕']);

    // Finish active cue -> queued summary_done plays automatically right after
    firstAudio.resolve();
    await activePromise;
    await new Promise((r) => setTimeout(r, 420));

    expect(deliveredTexts).toEqual(['正在吐槽弹幕', SYSTEM_VOICE_CUES.summary_done.text]);
    expect(video.volume).toBeCloseTo(0.75, 5);
    ctrl.destroy();
  });

  it('shows bubble + multi-beat expressions when muted without calling TTS or ducking video', async () => {
    vi.useFakeTimers();
    const synthSpy = vi.fn(async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }));
    const expressions: NekoExpression[] = [];
    const seenTexts: string[] = [];
    const video: ControllableVideoElement = { currentTime: 10, duration: 300, volume: 0.9, paused: false };

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => true,
      duckRampMs: 0,
      eventTarget: null,
      documentTarget: null,
      onExpression: (e) => expressions.push(e),
      onStateChange: (st) => {
        if (st.activeCue) seenTexts.push(st.activeCue.text);
      },
      synthesizeTts: synthSpy,
    });

    ctrl.setEnabled(true);
    const p = ctrl.notifySystemEvent('stt_done');
    await vi.advanceTimersByTimeAsync(5000);
    await p;

    expect(synthSpy).not.toHaveBeenCalled();
    expect(seenTexts).toContain(SYSTEM_VOICE_CUES.stt_done.text);
    expect(expressions).toEqual(['surprised', 'happy', 'default']);
    expect(video.volume).toBeCloseTo(0.9, 5);
    ctrl.destroy();
  });

  it('deduplicates concurrent SystemVoicePreloader requests and discards stale results after invalidation', async () => {
    let resolveFirst!: (val: TtsAudioPayload) => void;
    let callCount = 0;
    const preloader = new SystemVoicePreloader({
      canUseTts: () => true,
      getMuted: () => false,
      synthesizeTts: () => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((res) => {
            resolveFirst = res;
          });
        }
        return Promise.resolve({ audioBase64: 'NEW_VOICE', contentType: 'audio/mpeg' });
      },
    });

    preloader.preload(['stt_done']);
    const p1 = preloader.getOrSynthesize('stt_done');
    expect(callCount).toBe(1); // deduplicated with preload

    // Voice changed while first request was in flight
    preloader.invalidate('voice-b');
    resolveFirst({ audioBase64: 'OLD_VOICE', contentType: 'audio/mpeg' });
    expect(await p1).toBeNull();
    expect(preloader.getCachedAudio('stt_done')).toBeNull();

    // Fresh fetch caches new voice buffer
    const fresh = await preloader.getOrSynthesize('stt_done');
    expect(fresh?.audioBase64).toBe('NEW_VOICE');
    expect(preloader.getCachedAudio('stt_done')?.audioBase64).toBe('NEW_VOICE');
    preloader.destroy();
  });
});
