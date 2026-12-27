import { describe, expect, it } from 'vitest';
import {
  buildCompanionScriptMessages,
  buildFallbackCompanionCues,
  mapToValidExpression,
  parseCompanionScriptResponse,
} from '../companionPlanner';
import {
  DEFAULT_DOUBAO_TTS_VOICE,
  DEFAULT_LIVE2D_COMPANION_SETTINGS,
  normalizeLive2DCompanionSettings,
  resolveEffectiveTtsConfig,
} from '../live2dSettings';

describe('mapToValidExpression', () => {
  it('maps exact expressions and synonyms safely with cat fallback', () => {
    expect(mapToValidExpression('winkR')).toBe('winkR');
    expect(mapToValidExpression('surprised')).toBe('surprised');
    expect(mapToValidExpression('excited')).toBe('happy');
    expect(mapToValidExpression('tsundere')).toBe('puff');
    expect(mapToValidExpression('blush')).toBe('shy');
    expect(mapToValidExpression('unknown-mood')).toBe('cat');
  });
});

describe('buildCompanionScriptMessages', () => {
  it('builds persona-aware prompts including danmaku peaks and hot comments', () => {
    const msgs = buildCompanionScriptMessages({
      video: { platform: 'bilibili', title: '超离谱的猫猫剪辑', author: '喵星UP', duration: 320 },
      persona: 'playful_catgirl',
      danmakuHighlights: [
        {
          timeSec: 45,
          bucketStartSec: 45,
          bucketEndSec: 60,
          count: 18,
          score: 30,
          topPhrases: [{ text: '哈哈哈', count: 7 }],
          samples: ['哈哈哈', '太离谱了'],
        },
      ],
      hotComments: [{ text: '45秒那里笑到打鸣', likes: 520 }],
      transcriptHighlights: [],
      durationSec: 320,
    });
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toContain('猫娘');
    expect(msgs[1].content).toContain('哈哈哈');
    expect(msgs[1].content).toContain('45秒那里笑到打鸣');
  });
});

describe('parseCompanionScriptResponse', () => {
  it('strips think blocks & code fences, validates expressions, clamps timestamps, and enforces spacing', () => {
    const raw = `
      <think>reasoning about timing</think>
      \`\`\`json
      [
        { "triggerSec": -5, "text": "开场这个镜头好帅啊！（笑）😺", "expression": "excited", "basis": "开场吐槽" },
        { "triggerSec": 40, "text": "太近了应该被过滤掉的台词", "expression": "happy", "basis": "重复" },
        { "triggerSec": 120, "text": "哇塞满屏都是哈哈哈，这反转也太突然了吧！", "expression": "shock", "basis": "弹幕高能" },
        { "triggerSec": 999, "text": "末尾这个彩蛋居然还能圆回来，服气喵！", "expression": "winkR", "basis": "结尾彩蛋" },
        { "triggerSec": 260, "text": "好", "expression": "cat", "basis": "过短" }
      ]
      \`\`\`
    `;
    const cues = parseCompanionScriptResponse(raw, {
      durationSec: 300,
      minGapSec: 90,
      maxCues: 5,
      idPrefix: 'test',
    });

    expect(cues).toHaveLength(3);
    expect(cues[0]).toEqual({
      id: 'test_0',
      triggerSec: 4, // clamped from -5
      text: '开场这个镜头好帅啊！', // stage direction & emoji stripped
      expression: 'happy', // synonym mapped
      basis: '开场吐槽',
    });
    expect(cues[1].triggerSec).toBe(120);
    expect(cues[1].expression).toBe('surprised');
    expect(cues[2].triggerSec).toBe(297); // clamped to duration - 3
    expect(cues[2].expression).toBe('winkR');
  });
});

describe('buildFallbackCompanionCues', () => {
  it('creates deterministic fallback cues from danmaku highlights', () => {
    const cues = buildFallbackCompanionCues({
      video: { title: '测试视频', platform: 'bilibili' },
      persona: 'playful_catgirl',
      danmakuHighlights: [
        {
          timeSec: 50,
          bucketStartSec: 45,
          bucketEndSec: 60,
          count: 10,
          score: 18,
          topPhrases: [{ text: '牛啊', count: 5 }],
          samples: ['牛啊'],
        },
      ],
      transcriptHighlights: [],
    });
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toContain('牛啊');
  });
});

describe('live2dSettings defaults & TTS key reuse', () => {
  it('defaults Doubao TTS voice to 小何 2.0 (zh_female_xiaohe_uranus_bigtts)', () => {
    expect(DEFAULT_DOUBAO_TTS_VOICE).toBe('zh_female_xiaohe_uranus_bigtts');
    expect(DEFAULT_LIVE2D_COMPANION_SETTINGS.ttsVoice).toBe('zh_female_xiaohe_uranus_bigtts');
    const norm = normalizeLive2DCompanionSettings({});
    expect(norm.ttsVoice).toBe('zh_female_xiaohe_uranus_bigtts');
    expect(norm.audioBehavior).toBe('ducking');
    expect(norm.persona).toBe('playful_catgirl');
  });

  it('reuses cloud STT Ark key when enabled and standalone TTS key is blank', () => {
    const reused = resolveEffectiveTtsConfig(DEFAULT_LIVE2D_COMPANION_SETTINGS, {
      cloudApiKey: 'stt-ark-placeholder',
    });
    expect(reused.reusedSttKey).toBe(true);
    expect(reused.apiKey).toBe('stt-ark-placeholder');
    expect(reused.voice).toBe('zh_female_xiaohe_uranus_bigtts');

    const own = resolveEffectiveTtsConfig(
      { ...DEFAULT_LIVE2D_COMPANION_SETTINGS, ttsApiKey: 'tts-own-placeholder' },
      { cloudApiKey: 'stt-ark-placeholder' }
    );
    expect(own.reusedSttKey).toBe(false);
    expect(own.apiKey).toBe('tts-own-placeholder');
  });
});
