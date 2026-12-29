import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  containsBannedDanmakuMeta,
  type CompanionCue,
} from '../../shared/companionPlanner';
import type { CompanionAudioBehavior, NekoExpression } from '../../shared/live2dSettings';
import {
  CAPSULE_AUTO_HIDE_MS,
  CapsuleAutoHideController,
} from '../components/Live2DCompanion';
import {
  CompanionController,
  type AudioPlaybackHandle,
  type ControllableVideoElement,
  type TtsAudioPayload,
} from '../live2d/companionController';
import {
  cleanMarkdownForSpeech,
  MessageTtsReader,
  splitSpeechChunks,
  TTS_MAX_CHUNK_LEN,
} from '../live2d/messageTtsReader';
import { computeSpeakingHeadMotion, type IdleAttentionPose } from '../live2d/nekoEngine';
import {
  PRELOAD_SYSTEM_CUE_IDS,
  SYSTEM_VOICE_CUES,
  SystemVoicePreloader,
} from '../live2d/systemVoiceCues';

function makeCue(id: string, triggerSec: number, text = `第${id}句吐槽`): CompanionCue {
  return { id, triggerSec, text, expression: 'happy', basis: '高能瞬间' };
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

describe('CompanionController rolling TTS prefetch queue & seek re-prioritization', () => {
  it('prefetches first 4 upcoming cues in dense mode and rolling-prefetches the next cue', async () => {
    const requestedTexts: string[] = [];
    const deferredByText = new Map<string, (val: TtsAudioPayload) => void>();

    const video: ControllableVideoElement = { currentTime: 0, duration: 500, volume: 0.8, paused: false };
    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      prefetchAheadCount: 4,
      maxPrefetchConcurrency: 4,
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
      makeCue('c4', 400, '第五句'),
    ];
    ctrl.setEnabled(true);
    ctrl.setCues(cues);

    expect(requestedTexts).toEqual(['第一句', '第二句', '第三句', '第四句']);

    for (const t of ['第一句', '第二句', '第三句', '第四句']) {
      deferredByText.get(t)?.({ audioBase64: 'AAA', contentType: 'audio/mpeg' });
    }
    await Promise.resolve();
    await Promise.resolve();

    await ctrl.deliverCue(cues[0]);
    expect(requestedTexts).toContain('第五句');

    ctrl.destroy();
  });

  it('re-prioritizes rolling prefetch ahead of the new playhead on video seek', async () => {
    const requestedTexts: string[] = [];
    const deferredByText = new Map<string, (val: TtsAudioPayload) => void>();
    const video: ControllableVideoElement = { currentTime: 0, duration: 500, volume: 0.8, paused: false };
    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      prefetchAheadCount: 2,
      maxPrefetchConcurrency: 1,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: (text) => {
        requestedTexts.push(text);
        return new Promise((resolve) => {
          deferredByText.set(text, resolve);
        });
      },
    });

    const cues = [
      makeCue('c0', 10, '开头'),
      makeCue('c1', 50, '前段'),
      makeCue('c2', 250, '中段'),
      makeCue('c3', 300, '后段'),
    ];
    ctrl.setEnabled(true);
    ctrl.setCues(cues);
    expect(requestedTexts).toEqual(['开头']);

    // Seek forward past c1 while c0 is still in-flight
    video.currentTime = 240;
    ctrl.onVideoSeeked(240);

    // Completing c0 must immediately prioritize c2 ('中段') & c3 ('后段') instead of c1 ('前段')
    deferredByText.get('开头')?.({ audioBase64: 'AAA', contentType: 'audio/mpeg' });
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    expect(requestedTexts).toEqual(['开头', '中段']);

    deferredByText.get('中段')?.({ audioBase64: 'BBB', contentType: 'audio/mpeg' });
    await new Promise((r) => setTimeout(r, 10));
    expect(requestedTexts).toEqual(['开头', '中段', '后段']);

    ctrl.destroy();
  });
});

describe('CompanionController reactive STT subtitle hook', () => {
  it('triggers subtitle-context planning when transcript arrives on sparse-danmaku video, and skips rich danmaku', async () => {
    const plannerSpy = vi.fn(async () => [makeCue('sub_0', 12, '这句太有意思了喵！')]);
    const video: ControllableVideoElement = { currentTime: 0, duration: 240, volume: 0.8, paused: false };
    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => false,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => true,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: async () => null,
      onPlanSubtitleCues: plannerSpy,
    });

    ctrl.setEnabled(true);
    ctrl.setCues([], { fromRichDanmaku: false });
    const triggered = await ctrl.onTranscriptAvailable([{ start: 5, end: 10, text: '测试台词' }]);
    expect(triggered).toBe(true);
    expect(plannerSpy).toHaveBeenCalledTimes(1);
    expect(ctrl.getCueCount()).toBe(1);

    // Rich danmaku cues should NOT be overwritten automatically by STT hook
    ctrl.setCues([makeCue('dm_0', 20, '前方高能！')], { fromRichDanmaku: true });
    const skipped = await ctrl.onTranscriptAvailable([{ start: 5, end: 10, text: '另一段台词' }]);
    expect(skipped).toBe(false);
    expect(plannerSpy).toHaveBeenCalledTimes(1);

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
      autoPreloadSystemCues: false,
      eventTarget: null,
      synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
      playAudio: () => deferred.handle,
    });

    ctrl.setEnabled(true);
    const playPromise = ctrl.deliverCue(makeCue('c0', 10, '正在说话'));
    await new Promise((r) => setTimeout(r, 10));
    expect(video.volume).toBeCloseTo(0.2, 5);

    deferred.resolve();
    await playPromise;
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
      autoPreloadSystemCues: false,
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
        autoPreloadSystemCues: false,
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
        autoPreloadSystemCues: false,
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
      text: '前方高能预警！',
      expression: 'surprised',
      basis: '高能瞬间',
    };

    const p = ctrl.deliverCue(cue);
    await Promise.resolve();
    await Promise.resolve();
    expect(expressions).toEqual(['surprised']);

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
    await vi.advanceTimersByTimeAsync(1050);
    expect(expressions.length).toBe(1);
    expect(expressions[0]).not.toBe('default');
    expect(poses.some((p) => p !== null && p.tiltZ !== 0)).toBe(true);

    await vi.advanceTimersByTimeAsync(550);
    expect(expressions[expressions.length - 1]).toBe('default');

    await vi.advanceTimersByTimeAsync(1050);
    expect(expressions[2]).not.toBe(expressions[0]);

    await vi.advanceTimersByTimeAsync(550);
    const countBeforePause = expressions.length;
    video.paused = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(expressions.length).toBe(countBeforePause);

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

describe('External message read-aloud integration with Live2D & MessageTtsReader', () => {
  it('cleans Markdown cleanly and splits into 180-260 char natural speech chunks', () => {
    const md = [
      '## 核心结论',
      '这是一段**加粗**和*斜体*以及 [点击查看](https://example.com) 的回答 [01:23]。',
      '```ts',
      'const ignored = 123;',
      '```',
      Array.from({ length: 12 }, (_, i) => `第${i + 1}句话解释了一个非常关键的技术细节与实测结果，听起来特别清楚。`).join(''),
    ].join('\n');

    const cleaned = cleanMarkdownForSpeech(md);
    expect(cleaned).not.toContain('##');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('https://example.com');
    expect(cleaned).not.toContain('[01:23]');
    expect(cleaned).not.toContain('const ignored');
    expect(cleaned).toContain('点击查看');

    const chunks = splitSpeechChunks(cleaned);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(TTS_MAX_CHUNK_LEN);
      expect(c.length).toBeLessThanOrEqual(260);
    }
  });

  it('auto-pauses video, interrupts companion speech without resuming, prefetches next chunk, and resets mouth reliably', async () => {
    const pauseVideo = vi.fn();
    const playVideo = vi.fn();
    const expressions: NekoExpression[] = [];
    const lipLevels: number[] = [];
    const synthCalls: string[] = [];
    const audioQueue: Array<ReturnType<typeof createDeferredAudio>> = [];

    const video: ControllableVideoElement = {
      currentTime: 20,
      duration: 240,
      volume: 0.8,
      paused: false,
      pause: () => {
        video.paused = true;
      },
      play: playVideo,
    };

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'pause',
      getMuted: () => false,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      onExpression: (e) => expressions.push(e),
      onLipSync: (lvl) => lipLevels.push(lvl),
      synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
      playAudio: () => {
        const d = createDeferredAudio();
        audioQueue.push(d);
        return d.handle;
      },
    });
    ctrl.setEnabled(true);

    // Start a companion remark in pause mode so it pauses the video
    const remarkPromise = ctrl.deliverCue(makeCue('r1', 20, '陪看吐槽中'));
    await new Promise((r) => setTimeout(r, 10));
    expect(video.paused).toBe(true);

    const reader = new MessageTtsReader({
      pauseVideo,
      stopCompanionSpeech: () => ctrl.stopSpeaking(true),
      canUseTts: () => true,
      synthesizeTts: async (text) => {
        synthCalls.push(text);
        return { audioBase64: `AUD_${synthCalls.length}`, contentType: 'audio/mpeg' };
      },
      getVolume: () => 1.0,
      playAudio: (_p, _v, onLip) => {
        const d = createDeferredAudio();
        onLip(0.65);
        audioQueue.push(d);
        return d.handle;
      },
      onChunkStarted: (idx, total) => ctrl.beginExternalSpeech({ chunkIndex: idx, totalChunks: total }),
      onLipSync: (lvl) => ctrl.updateExternalLipSync(lvl),
      onPlaybackEnded: () => ctrl.endExternalSpeech(),
    });

    const longText =
      '第一段重点总结。'.repeat(28) + '\n' + '第二段详细拆解。'.repeat(28);
    const readPromise = reader.toggle('msg_1', longText);
    await new Promise((r) => setTimeout(r, 20));

    // Video was auto-paused, companion remark was interrupted WITHOUT resuming video!
    expect(pauseVideo).toHaveBeenCalledTimes(1);
    expect(playVideo).not.toHaveBeenCalled();
    expect(ctrl.getState().activeCue).toBeNull();
    expect(ctrl.getState().isExternalReading).toBe(true);
    // Next chunk was prefetched while chunk 0 played
    expect(synthCalls.length).toBeGreaterThanOrEqual(2);
    expect(lipLevels.some((l) => l > 0.5)).toBe(true);

    // Finish chunk 0 & chunk 1
    audioQueue[0].resolve(); // interrupted remark
    await remarkPromise;
    audioQueue[1].resolve();
    await new Promise((r) => setTimeout(r, 15));
    audioQueue[2]?.resolve();
    await readPromise;

    expect(ctrl.getState().isExternalReading).toBe(false);
    expect(lipLevels[lipLevels.length - 1]).toBe(0);
    expect(expressions[expressions.length - 1]).toBe('default');
    expect(reader.getActiveMessageId()).toBeNull();

    // Toggling while playing stops immediately and resets cleanly
    const reader2 = new MessageTtsReader({
      pauseVideo,
      stopCompanionSpeech: () => ctrl.stopSpeaking(true),
      canUseTts: () => true,
      synthesizeTts: async () => ({ audioBase64: 'AAA', contentType: 'audio/mpeg' }),
      getVolume: () => 1.0,
      playAudio: (_p, _v, onLip) => {
        const d = createDeferredAudio();
        onLip(0.8);
        audioQueue.push(d);
        return d.handle;
      },
      onChunkStarted: () => ctrl.beginExternalSpeech(),
      onLipSync: (lvl) => ctrl.updateExternalLipSync(lvl),
      onPlaybackEnded: () => ctrl.endExternalSpeech(),
    });
    const p2 = reader2.toggle('msg_2', '短消息朗读测试。');
    await new Promise((r) => setTimeout(r, 15));
    expect(reader2.getActiveMessageId()).toBe('msg_2');
    await reader2.toggle('msg_2', '短消息朗读测试。');
    await p2;
    expect(ctrl.getState().isExternalReading).toBe(false);
    expect(lipLevels[lipLevels.length - 1]).toBe(0);

    reader.destroy();
    reader2.destroy();
    ctrl.destroy();
  });

  it('plays audio cleanly without error when Live2D companion is hidden/disabled', async () => {
    const notices: string[] = [];
    const ctrl = new CompanionController({
      getVideo: () => null,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => true,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: async () => null,
    });
    ctrl.setEnabled(false);

    let played = false;
    const reader = new MessageTtsReader({
      pauseVideo: vi.fn(),
      stopCompanionSpeech: () => ctrl.stopSpeaking(true),
      canUseTts: () => true,
      synthesizeTts: async () => ({ audioBase64: 'OK', contentType: 'audio/mpeg' }),
      getVolume: () => 1.0,
      playAudio: () => {
        played = true;
        return { stop: () => {}, finished: Promise.resolve() };
      },
      onChunkStarted: () => ctrl.beginExternalSpeech(),
      onLipSync: (lvl) => ctrl.updateExternalLipSync(lvl),
      onPlaybackEnded: () => ctrl.endExternalSpeech(),
      onNotice: (m) => notices.push(m),
    });

    await reader.toggle('msg_hidden', '隐藏伴侣时依然正常朗读。');
    expect(played).toBe(true);
    expect(notices).toHaveLength(0);
    expect(ctrl.getState().isExternalReading).toBe(false);

    reader.destroy();
    ctrl.destroy();
  });
});

describe('CapsuleAutoHideController (3s auto-hide, tap toggle, button reset, unmount cleanup)', () => {
  it('starts hidden, reveals on tap, auto-hides after 3s, resets timer on interaction, and cleans up on destroy', () => {
    vi.useFakeTimers();
    const states: boolean[] = [];
    const cap = new CapsuleAutoHideController({
      autoHideMs: CAPSULE_AUTO_HIDE_MS,
      onChange: (v) => states.push(v),
    });

    expect(CAPSULE_AUTO_HIDE_MS).toBe(3000);
    expect(cap.isVisible()).toBe(false);

    // First tap reveals
    expect(cap.toggleFromTap()).toBe(true);
    expect(cap.isVisible()).toBe(true);
    expect(states).toEqual([true]);

    // Button click at 2s resets the 3s timer
    vi.advanceTimersByTime(2000);
    cap.resetTimer();
    vi.advanceTimersByTime(2000);
    expect(cap.isVisible()).toBe(true);

    // Full 3s elapsed since reset -> auto-hides
    vi.advanceTimersByTime(1000);
    expect(cap.isVisible()).toBe(false);
    expect(states).toEqual([true, false]);

    // Second tap toggles off immediately when visible
    expect(cap.toggleFromTap()).toBe(true);
    expect(cap.toggleFromTap()).toBe(false);
    expect(cap.isVisible()).toBe(false);

    // Destroy clears pending timers without firing callbacks
    cap.show();
    const countBeforeDestroy = states.length;
    cap.destroy();
    vi.advanceTimersByTime(5000);
    expect(states.length).toBe(countBeforeDestroy);
  });
});

describe('Multi-variant preloaded system notification voices (all 4 cue IDs, 5 variants each)', () => {
  it('defines 5 distinct meta-free Chinese variants for every SystemVoiceCueId', () => {
    expect(PRELOAD_SYSTEM_CUE_IDS).toHaveLength(4);
    for (const id of PRELOAD_SYSTEM_CUE_IDS) {
      const def = SYSTEM_VOICE_CUES[id];
      expect(def.variants).toHaveLength(5);
      expect(new Set(def.variants).size).toBe(5);
      for (const line of def.variants) {
        expect(containsBannedDanmakuMeta(line)).toBe(false);
      }
    }
  });

  it('preloads with bounded concurrency <= 2, never repeats consecutive variants, and invalidates on voice change', async () => {
    let activeNow = 0;
    let peakActive = 0;
    const synthTexts: string[] = [];

    const preloader = new SystemVoicePreloader({
      canUseTts: () => true,
      getMuted: () => false,
      maxConcurrency: 2,
      immediateVariantsPerCue: 1,
      trickleDelayMs: 0,
      random: () => 0.3,
      synthesizeTts: async (text) => {
        activeNow += 1;
        peakActive = Math.max(peakActive, activeNow);
        synthTexts.push(text);
        await new Promise((r) => setTimeout(r, 2));
        activeNow -= 1;
        return { audioBase64: `AUD_${synthTexts.length}`, contentType: 'audio/mpeg' };
      },
    });

    preloader.preload();
    await new Promise((r) => setTimeout(r, 120));
    expect(peakActive).toBeLessThanOrEqual(2);
    expect(preloader.getPreloadedIds().sort()).toEqual([...PRELOAD_SYSTEM_CUE_IDS].sort());
    expect(preloader.getCachedVariantsFor('stt_done')).toHaveLength(5);

    // Non-repeating consecutive variant picks
    const picked: number[] = [];
    for (let i = 0; i < 8; i++) {
      picked.push(preloader.pickNextVariant('stt_done').variantIndex);
    }
    for (let i = 1; i < picked.length; i++) {
      expect(picked[i]).not.toBe(picked[i - 1]);
    }

    // Voice change clears cache & allows fresh preloads
    expect(preloader.invalidate('voice-next')).toBe(true);
    expect(preloader.getCachedAudio('stt_done')).toBeNull();
    preloader.destroy();
  });

  it('plays preloaded variants from cache with zero extra requests and invalidates on voice change', async () => {
    const synthCalls: string[] = [];
    const video: ControllableVideoElement = { currentTime: 40, duration: 300, volume: 0.8, paused: false };

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      duckRampMs: 0,
      maxPrefetchConcurrency: 2,
      systemPreloadTrickleDelayMs: 0,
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
    await new Promise((r) => setTimeout(r, 40));

    expect(ctrl.getPreloadedSystemCueIds().sort()).toEqual([...PRELOAD_SYSTEM_CUE_IDS].sort());
    const countAfterPreload = synthCalls.length;
    expect(countAfterPreload).toBe(20); // 4 cues × 5 variants

    await ctrl.notifySystemEvent('stt_done');
    await ctrl.notifySystemEvent('summary_done');
    expect(synthCalls).toHaveLength(countAfterPreload); // ZERO extra calls on cache hit

    ctrl.setTtsVoiceSignature('volcengine|doubao|vivi|1');
    await new Promise((r) => setTimeout(r, 40));
    expect(synthCalls.length).toBeGreaterThan(countAfterPreload);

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
    const activePromise = ctrl.deliverCue(makeCue('busy', 10, '前方高能预警'));
    await new Promise((r) => setTimeout(r, 15));
    expect(video.volume).toBeCloseTo(0.75 * 0.25, 5);

    await ctrl.notifySystemEvent('summary_done');
    expect(firstAudio.stopped()).toBe(false);
    expect(deliveredTexts).toEqual(['前方高能预警']);

    firstAudio.resolve();
    await activePromise;
    await new Promise((r) => setTimeout(r, 420));

    expect(deliveredTexts).toHaveLength(2);
    expect(SYSTEM_VOICE_CUES.summary_done.variants).toContain(deliveredTexts[1]);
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
    expect(seenTexts.some((t) => SYSTEM_VOICE_CUES.stt_done.variants.includes(t))).toBe(true);
    expect(expressions).toEqual(['surprised', 'happy', 'default']);
    expect(video.volume).toBeCloseTo(0.9, 5);
    ctrl.destroy();
  });

  it('deduplicates concurrent SystemVoicePreloader variant requests and discards stale results after invalidation', async () => {
    let resolveFirst!: (val: TtsAudioPayload) => void;
    let callCount = 0;
    const preloader = new SystemVoicePreloader({
      canUseTts: () => true,
      getMuted: () => false,
      immediateVariantsPerCue: 1,
      trickleDelayMs: 60_000,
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
    const p1 = preloader.getOrSynthesizeVariant('stt_done', 0);
    expect(callCount).toBe(1);

    preloader.invalidate('voice-b');
    resolveFirst({ audioBase64: 'OLD_VOICE', contentType: 'audio/mpeg' });
    expect(await p1).toBeNull();
    expect(preloader.getCachedAudio('stt_done', 0)).toBeNull();

    const fresh = await preloader.getOrSynthesizeVariant('stt_done', 0);
    expect(fresh?.audioBase64).toBe('NEW_VOICE');
    expect(preloader.getCachedAudio('stt_done', 0)?.audioBase64).toBe('NEW_VOICE');
    preloader.destroy();
  });
});

describe('CompanionController end-of-video outro cue lifecycle', () => {
  function makeEventedVideo(duration: number, initialTime = 0): ControllableVideoElement & {
    emit: (type: string) => void;
  } {
    const listeners = new Map<string, Set<EventListener>>();
    return {
      currentTime: initialTime,
      duration,
      volume: 0.8,
      paused: false,
      ended: false,
      play: vi.fn(),
      pause: vi.fn(),
      addEventListener: (type: string, listener: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
      },
      removeEventListener: (type: string, listener: EventListener) => {
        listeners.get(type)?.delete(listener);
      },
      emit: (type: string) => {
        listeners.get(type)?.forEach((fn) => fn(new Event(type)));
      },
    };
  }

  it('prefetches outro immediately for short videos <= 120s and within final 45s for longer videos', async () => {
    const shortSynth: string[] = [];
    const shortVideo = makeEventedVideo(90, 0);
    const shortCtrl = new CompanionController({
      getVideo: () => shortVideo,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      prefetchAheadCount: 1,
      maxPrefetchConcurrency: 1,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: async (text) => {
        shortSynth.push(text);
        return { audioBase64: 'AAA', contentType: 'audio/mpeg' };
      },
    });
    shortCtrl.setEnabled(true);
    shortCtrl.setCues(
      [
        makeCue('m0', 10, '开头一句'),
        makeCue('m1', 45, '中段一句'),
        { id: 'outro_s', triggerSec: 88.5, text: '看完啦真满足呀喵！', expression: 'happy', basis: '看完全片', isOutro: true },
      ],
      { videoSessionKey: 'bilibili:short1' }
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(shortSynth).toContain('看完啦真满足呀喵！');
    shortCtrl.destroy();

    const longSynth: string[] = [];
    const longVideo = makeEventedVideo(600, 0);
    const longCtrl = new CompanionController({
      getVideo: () => longVideo,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'ducking',
      getMuted: () => false,
      prefetchAheadCount: 1,
      maxPrefetchConcurrency: 1,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: async (text) => {
        longSynth.push(text);
        return { audioBase64: 'AAA', contentType: 'audio/mpeg' };
      },
    });
    longCtrl.setEnabled(true);
    longCtrl.setCues(
      [
        makeCue('l0', 10, '远离开场'),
        makeCue('l1', 300, '中段吐槽'),
        { id: 'outro_l', triggerSec: 598.5, text: '长视频终于看完啦好充实喵！', expression: 'happy', basis: '看完全片', isOutro: true },
      ],
      { videoSessionKey: 'bilibili:long1' }
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(longSynth).not.toContain('长视频终于看完啦好充实喵！');

    longVideo.currentTime = 560;
    longCtrl.tick();
    await new Promise((r) => setTimeout(r, 15));
    expect(longSynth).toContain('长视频终于看完啦好充实喵！');
    longCtrl.destroy();
  });

  it('triggers outro at duration-1.5s, deduplicates against ended & seek-back, and survives ended without cancelling TTS or calling play()', async () => {
    let playAudioCount = 0;
    const lipLevels: number[] = [];
    const video = makeEventedVideo(180, 178.6);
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
      onLipSync: (lvl) => lipLevels.push(lvl),
      synthesizeTts: async () => ({ audioBase64: 'OUTRO_AUDIO', contentType: 'audio/mpeg' }),
      playAudio: (_payload, _vol, onLip) => {
        playAudioCount += 1;
        onLip(0.75);
        return playAudioCount === 1
          ? deferred.handle
          : { stop: () => {}, finished: Promise.resolve() };
      },
    });

    ctrl.setEnabled(true);
    ctrl.setCues(
      [
        makeCue('m0', 20, '中段反应'),
        { id: 'outro_1', triggerSec: 178.5, text: '这期收尾真有余韵喵！', expression: 'happy', basis: '看完全片', isOutro: true },
      ],
      { videoSessionKey: 'bilibili:BV_OUTRO_1' }
    );

    ctrl.tick();
    await new Promise((r) => setTimeout(r, 15));
    expect(ctrl.hasOutroPlayedForSession('bilibili:BV_OUTRO_1')).toBe(true);
    expect(ctrl.getState().activeCue?.isOutro).toBe(true);
    expect(video.volume).toBeCloseTo(0.2, 5);
    expect(lipLevels.some((l) => l > 0.5)).toBe(true);

    // <video> fires ended & pauses right as outro is still speaking -> MUST NOT cancel or cut off!
    video.ended = true;
    video.paused = true;
    video.currentTime = 180;
    video.emit('ended');
    ctrl.onVideoEnded();

    expect(deferred.stopped()).toBe(false);
    expect(ctrl.getState().isSpeaking).toBe(true);
    expect(ctrl.getState().activeCue?.isOutro).toBe(true);

    // Finish outro naturally -> restores exact original volume and resets lip-sync without calling play()
    deferred.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(ctrl.getState().isSpeaking).toBe(false);
    expect(video.volume).toBeCloseTo(0.8, 5);
    expect(video.play).not.toHaveBeenCalled();
    expect(lipLevels[lipLevels.length - 1]).toBe(0);

    // Seeking backward and reaching end again in SAME session MUST NOT re-fire outro
    video.ended = false;
    video.paused = false;
    video.currentTime = 100;
    ctrl.onVideoSeeked(100);
    video.currentTime = 179;
    ctrl.tick();
    video.emit('ended');
    await new Promise((r) => setTimeout(r, 15));
    expect(playAudioCount).toBe(1);

    // Switching to a NEW video session DOES allow outro to fire once
    video.currentTime = 19;
    video.duration = 20;
    ctrl.setCues(
      [{ id: 'outro_2', triggerSec: 19, text: '短视频看完啦真开心喵！', expression: 'cat', basis: '看完全片', isOutro: true }],
      { videoSessionKey: 'bilibili:BV_OUTRO_2' }
    );
    ctrl.tick();
    await new Promise((r) => setTimeout(r, 15));
    expect(ctrl.hasOutroPlayedForSession('bilibili:BV_OUTRO_2')).toBe(true);
    expect(playAudioCount).toBe(2);
    ctrl.destroy();
  });

  it('uses ended event as backup trigger for short <=20s videos when tick missed duration-1.0s', async () => {
    const video = makeEventedVideo(15, 15);
    video.ended = true;
    video.paused = true;
    let played = 0;

    const ctrl = new CompanionController({
      getVideo: () => video,
      canUseTts: () => true,
      getVolume: () => 0.9,
      getAudioBehavior: () => 'pause',
      getMuted: () => false,
      duckRampMs: 0,
      autoPreloadSystemCues: false,
      eventTarget: null,
      documentTarget: null,
      synthesizeTts: async () => ({ audioBase64: 'SHORT', contentType: 'audio/mpeg' }),
      playAudio: () => {
        played += 1;
        return { stop: () => {}, finished: Promise.resolve() };
      },
    });

    ctrl.setEnabled(true);
    ctrl.setCues(
      [{ id: 'outro_short', triggerSec: 14, text: '十五秒看完好干脆喵！', expression: 'winkR', basis: '看完全片', isOutro: true }],
      { videoSessionKey: 'bilibili:short_backup' }
    );

    video.emit('ended');
    await new Promise((r) => setTimeout(r, 20));
    expect(played).toBe(1);
    expect(video.pause).not.toHaveBeenCalled();
    expect(video.play).not.toHaveBeenCalled();
    ctrl.destroy();
  });
});
