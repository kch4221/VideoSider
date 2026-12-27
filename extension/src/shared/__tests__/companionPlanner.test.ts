import { describe, expect, it } from 'vitest';
import {
  buildCompanionScriptMessages,
  buildFallbackCompanionCues,
  enforceExpressionDiversity,
  getComplementaryExpression,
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
  it('instructs direct verbatim Bilibili danmaku quoting and varied multi-beat expressions', () => {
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
          samples: ['哈哈哈', '前面高能预警', '太离谱了'],
          topLines: ['前面高能预警', '太离谱了', '哈哈哈'],
        },
      ],
      hotComments: [{ text: '45秒那里笑到打鸣', likes: 520 }],
      transcriptHighlights: [],
      durationSec: 320,
    });
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toContain('猫娘');
    expect(msgs[0].content).toContain('弹幕原话');
    expect(msgs[0].content).toContain('原样引用');
    expect(msgs[0].content).toContain('绝对不能重复');
    expect(msgs[0].content).toContain('secondaryExpression');
    expect(msgs[0].content).toContain('10～28 字');
    expect(msgs[1].content).toContain('弹幕原话：“前面高能预警”');
    expect(msgs[1].content).toContain('哈哈哈');
    expect(msgs[1].content).toContain('45秒那里笑到打鸣');
  });
});

describe('parseCompanionScriptResponse & expression diversity', () => {
  it('strips think blocks & code fences, validates expressions, clamps timestamps, enforces spacing, and parses secondaryExpression', () => {
    const raw = `
      <think>reasoning about timing</think>
      \`\`\`json
      [
        { "triggerSec": -5, "text": "开场这个镜头好帅啊！（笑）😺", "expression": "excited", "secondaryExpression": "winkR", "basis": "开场吐槽" },
        { "triggerSec": 40, "text": "太近了应该被过滤掉的台词", "expression": "happy", "basis": "重复" },
        { "triggerSec": 120, "text": "哈哈哈哈“前面高能预警”！我也坐直了！", "expression": "shock", "basis": "弹幕原话" },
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
      secondaryExpression: 'winkR',
      basis: '开场吐槽',
    });
    expect(cues[1].triggerSec).toBe(120);
    expect(cues[1].expression).toBe('surprised');
    expect(cues[2].triggerSec).toBe(297); // clamped to duration - 3
    expect(cues[2].expression).toBe('winkR');
  });

  it('enforces non-repeating consecutive expressions and promotes bland default expressions', () => {
    const raw = JSON.stringify([
      { triggerSec: 15, text: '弹幕全在刷“太真实了”，笑死我了！', expression: 'happy', basis: '弹幕原话' },
      { triggerSec: 110, text: '哈哈哈哈“前面高能预警”！坐直了！', expression: 'happy', basis: '弹幕原话' },
      { triggerSec: 210, text: '哇“神转折”！我真没猜到喵！', expression: 'default', secondaryExpression: 'default', basis: '弹幕原话' },
      { triggerSec: 310, text: '“这波在大气层”笑死我了！', expression: 'happy', basis: '弹幕原话' },
    ]);
    const cues = parseCompanionScriptResponse(raw, {
      durationSec: 400,
      minGapSec: 60,
      maxCues: 6,
      idPrefix: 'div',
    });

    expect(cues).toHaveLength(4);
    for (let i = 0; i < cues.length; i++) {
      expect(cues[i].expression).not.toBe('default');
      if (i > 0) {
        expect(cues[i].expression).not.toBe(cues[i - 1].expression);
      }
      if (cues[i].secondaryExpression) {
        expect(cues[i].secondaryExpression).not.toBe(cues[i].expression);
        expect(cues[i].secondaryExpression).not.toBe('default');
      }
    }
    expect(new Set(cues.map((c) => c.expression)).size).toBeGreaterThanOrEqual(3);
  });

  it('provides complementary expression pairs distinct from primary', () => {
    expect(getComplementaryExpression('surprised')).toBe('happy');
    expect(getComplementaryExpression('puff')).toBe('cat');
    expect(getComplementaryExpression('shy')).toBe('winkR');
    expect(getComplementaryExpression('sleepy')).toBe('surprised');
    expect(getComplementaryExpression('winkR')).toBe('happy');

    const diversified = enforceExpressionDiversity([
      { expression: 'happy' as const },
      { expression: 'happy' as const },
      { expression: 'happy' as const },
    ]);
    expect(diversified[0].expression).not.toBe(diversified[1].expression);
    expect(diversified[1].expression).not.toBe(diversified[2].expression);
  });
});

describe('buildFallbackCompanionCues', () => {
  it('directly quotes original danmaku lines verbatim with varied non-repeating expressions', () => {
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
          topPhrases: [{ text: '哈哈哈', count: 5 }],
          samples: ['哈哈哈', '前面高能预警'],
          topLines: ['前面高能预警', '哈哈哈'],
        },
        {
          timeSec: 150,
          bucketStartSec: 150,
          bucketEndSec: 165,
          count: 12,
          score: 22,
          topPhrases: [{ text: '太真实了', count: 4 }],
          samples: ['太真实了'],
          topLines: ['太真实了'],
        },
      ],
      transcriptHighlights: [],
    });
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toContain('前面高能预警');
    expect(cues[1].text).toContain('太真实了');
    expect(cues[0].expression).not.toBe(cues[1].expression);
    expect(cues[0].secondaryExpression).toBeDefined();
    expect(cues[0].secondaryExpression).not.toBe(cues[0].expression);
  });

  it('incorporates nearest real original danmaku line in ad-hoc fallback roasts', () => {
    const cues = buildFallbackCompanionCues({
      video: { title: '测试视频', platform: 'bilibili' },
      persona: 'playful_catgirl',
      danmakuHighlights: [
        {
          timeSec: 20,
          bucketStartSec: 15,
          bucketEndSec: 30,
          count: 8,
          score: 12,
          topPhrases: [{ text: '开场王炸', count: 3 }],
          samples: ['开场王炸'],
          topLines: ['开场王炸'],
        },
        {
          timeSec: 130,
          bucketStartSec: 120,
          bucketEndSec: 135,
          count: 15,
          score: 25,
          topPhrases: [{ text: '这波在大气层', count: 6 }],
          samples: ['这波在大气层'],
          topLines: ['这波在大气层'],
        },
      ],
      transcriptHighlights: [],
      singleAdHocAtSec: 128,
    });
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toContain('这波在大气层');
    expect(cues[0].basis).toBe('弹幕原话');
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
