import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompanionCue } from '../../shared/companionPlanner';
import type { CompanionAudioBehavior } from '../../shared/live2dSettings';
import {
  CompanionController,
  type AudioPlaybackHandle,
  type ControllableVideoElement,
  type TtsAudioPayload,
} from '../live2d/companionController';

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
      eventTarget: null,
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
