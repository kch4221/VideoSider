import { describe, expect, it, vi } from 'vitest';
import {
  BANNED_DANMAKU_META_TERMS,
  buildCompanionCueCacheKey,
  buildCompanionScriptMessages,
  buildFallbackCompanionCues,
  buildSubtitleCompanionScriptMessages,
  containsBannedDanmakuMeta,
  containsBannedSubtitleMeta,
  enforceExpressionDiversity,
  getComplementaryExpression,
  mapToValidExpression,
  parseCompanionScriptResponse,
  planCompanionCues,
  sanitizeSpokenViewerLine,
} from '../companionPlanner';
import {
  DEFAULT_DOUBAO_TTS_VOICE,
  DEFAULT_LIVE2D_COMPANION_SETTINGS,
  normalizeLive2DCompanionSettings,
  resolveCompanionScheduleBudget,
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

describe('CompanionDensity budgets & cache keys', () => {
  it('defaults density to dense and scales cue budgets for 3m, 10m, and 30m+ videos', () => {
    expect(DEFAULT_LIVE2D_COMPANION_SETTINGS.density).toBe('dense');
    expect(normalizeLive2DCompanionSettings({}).density).toBe('dense');
    expect(normalizeLive2DCompanionSettings({ density: 'quiet' }).density).toBe('quiet');

    const b3 = resolveCompanionScheduleBudget({
      density: 'dense',
      persona: 'playful_catgirl',
      durationSec: 180,
    });
    expect(b3.targetCues).toBeGreaterThanOrEqual(6);
    expect(b3.maxCues).toBeLessThanOrEqual(8);
    expect(b3.minGapSec).toBe(22);
    expect(b3.extremeSpikeMinGapSec).toBe(15);
    expect(b3.prefetchAheadCount).toBe(4);

    const b10 = resolveCompanionScheduleBudget({
      density: 'dense',
      persona: 'playful_catgirl',
      durationSec: 600,
    });
    expect(b10.targetCues).toBeGreaterThanOrEqual(19);
    expect(b10.maxCues).toBeLessThanOrEqual(22);

    const b30 = resolveCompanionScheduleBudget({
      density: 'dense',
      persona: 'playful_catgirl',
      durationSec: 1800,
    });
    expect(b30.targetCues).toBe(28);
    expect(b30.maxCues).toBe(32);

    const balanced = resolveCompanionScheduleBudget({
      density: 'balanced',
      persona: 'playful_catgirl',
      durationSec: 600,
    });
    const quiet = resolveCompanionScheduleBudget({
      density: 'quiet',
      persona: 'playful_catgirl',
      durationSec: 600,
    });
    expect(b10.targetCues).toBeGreaterThan(balanced.targetCues);
    expect(balanced.targetCues).toBeGreaterThan(quiet.targetCues);
    expect(quiet.minGapSec).toBeGreaterThan(balanced.minGapSec);
  });

  it('includes v3 schema and density in cache keys', () => {
    const kDense = buildCompanionCueCacheKey('bilibili', 'BV1xx', 'playful_catgirl', 'dense');
    const kQuiet = buildCompanionCueCacheKey('bilibili', 'BV1xx', 'playful_catgirl', 'quiet');
    expect(kDense).toContain('::v3::');
    expect(kDense).not.toBe(kQuiet);
  });
});

describe('sanitizeSpokenViewerLine & meta-commentary ban', () => {
  it('bans all viewer/danmaku meta words in spoken lines', () => {
    const requiredBanned = [
      '弹幕',
      '满屏',
      '爆屏',
      '刷屏',
      '大家都在刷',
      '大家都在发',
      '全在刷',
      '都在刷',
      '都在发',
      '网友',
      '评论区',
      '有人说',
      '热评',
      '观众',
    ];
    for (const term of requiredBanned) {
      expect(BANNED_DANMAKU_META_TERMS).toContain(term);
      const cleaned = sanitizeSpokenViewerLine(`这里${term}都在喊“前方高能预警”`, {
        fallbackQuote: '前方高能预警',
        persona: 'playful_catgirl',
      });
      expect(containsBannedDanmakuMeta(cleaned)).toBe(false);
      expect(cleaned.length).toBeGreaterThanOrEqual(4);
      expect(cleaned.length).toBeLessThanOrEqual(22);
    }
  });

  it('strips bare subtitle meta terms only when isSubtitleContext is true', () => {
    const subLine = sanitizeSpokenViewerLine('字幕里说这波操作太离谱了', {
      persona: 'playful_catgirl',
      isSubtitleContext: true,
    });
    expect(containsBannedSubtitleMeta(subLine)).toBe(false);
    expect(subLine).not.toContain('字幕');
  });
});

describe('buildCompanionScriptMessages & buildSubtitleCompanionScriptMessages', () => {
  it('instructs first-person live viewer voice, 4-22 char limit, and explicit meta-word ban', () => {
    const msgs = buildCompanionScriptMessages({
      video: { platform: 'bilibili', title: '超离谱的猫猫剪辑', author: '喵星UP', duration: 320 },
      persona: 'playful_catgirl',
      density: 'dense',
      danmakuHighlights: [
        {
          timeSec: 42,
          leadingEdgeSec: 42,
          bucketStartSec: 40,
          bucketEndSec: 50,
          count: 18,
          spikeRatio: 3.2,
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
    expect(msgs[0].content).toContain('第一人称');
    expect(msgs[0].content).toContain('4～22');
    expect(msgs[0].content).toContain('大家都在刷');
    expect(msgs[0].content).toContain('评论区');
    expect(msgs[0].content).toContain('secondaryExpression');
    expect(msgs[1].content).toContain('42s');
    expect(msgs[1].content).toContain('前面高能预警');
  });

  it('builds a dedicated subtitle-context prompt with [MM:SS] timestamps and banned meta words', () => {
    const msgs = buildSubtitleCompanionScriptMessages({
      video: { platform: 'youtube', title: 'Local AI Benchmark', author: 'TechLab', duration: 300 },
      persona: 'high_freq_danmaku',
      density: 'dense',
      subtitleWindows: [
        {
          timeSec: 18,
          startSec: 10,
          endSec: 20,
          reactionSec: 18,
          snippet: 'It actually beat every previous model!',
          timestampedLines: ['[00:10] It actually beat every previous model!'],
        },
      ],
      durationSec: 300,
    });
    expect(msgs[0].content).toContain('timeSec');
    expect(msgs[0].content).toContain('emotion');
    expect(msgs[0].content).toContain('字幕里说');
    expect(msgs[1].content).toContain('[00:10]');
    expect(msgs[1].content).toContain('18s');
  });
});

describe('parseCompanionScriptResponse & expression diversity', () => {
  it('supports timeSec/emotion, strips meta terms, trims to 22 chars, clamps timestamps, and enforces spacing', () => {
    const raw = `
      <think>reasoning about timing</think>
      \`\`\`json
      [
        { "triggerSec": -5, "text": "开场这个镜头好帅啊！（笑）😺", "expression": "excited", "secondaryExpression": "winkR", "basis": "开场吐槽" },
        { "triggerSec": 40, "text": "太近了应该被过滤掉的台词", "expression": "happy", "basis": "重复" },
        { "timeSec": 120, "text": "大家都在刷“前面高能预警”真是爆屏了", "emotion": "shock", "basis": "弹幕原话" },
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
      triggerSec: 4,
      text: '开场这个镜头好帅啊！',
      expression: 'happy',
      secondaryExpression: 'winkR',
      basis: '开场吐槽',
    });
    expect(cues[1].triggerSec).toBe(120);
    expect(cues[1].expression).toBe('surprised');
    expect(containsBannedDanmakuMeta(cues[1].text)).toBe(false);
    expect(cues[1].text).toContain('前面高能预警');
    expect(cues[1].basis).toBe('高能瞬间'); // banned basis scrubbed
    expect(cues[2].triggerSec).toBe(297);
    expect(cues[2].expression).toBe('winkR');
  });

  it('enforces non-repeating consecutive expressions and promotes bland default expressions', () => {
    const raw = JSON.stringify([
      { triggerSec: 15, text: '这波简直太真实了，笑死我！', expression: 'happy', basis: '名场面' },
      { triggerSec: 110, text: '前方高能预警，赶紧坐直了！', expression: 'happy', basis: '高能瞬间' },
      { triggerSec: 210, text: '哇哦神转折！我真没猜到喵！', expression: 'default', secondaryExpression: 'default', basis: '反转瞬间' },
      { triggerSec: 310, text: '这波操作完全在大气层！', expression: 'happy', basis: '高能瞬间' },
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

describe('buildFallbackCompanionCues & planCompanionCues', () => {
  it('generates direct viewer-voiced fallback lines free of banned meta terms', () => {
    const cues = buildFallbackCompanionCues({
      video: { title: '测试视频', platform: 'bilibili' },
      persona: 'playful_catgirl',
      density: 'dense',
      durationSec: 300,
      danmakuHighlights: [
        {
          timeSec: 50,
          leadingEdgeSec: 50,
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
          leadingEdgeSec: 150,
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
    for (const c of cues) {
      expect(containsBannedDanmakuMeta(c.text)).toBe(false);
    }
    expect(cues[0].expression).not.toBe(cues[1].expression);
  });

  it('automatically switches to subtitle-context planning when Bilibili danmaku are sparse or on YouTube', async () => {
    const resolveTranscript = vi.fn(async () => [
      { start: 10, end: 15, text: '开头居然直接上高能反转！' },
      { start: 70, end: 76, text: '关键就在这里，千万别眨眼！' },
      { start: 140, end: 145, text: '笑死我了这也太离谱了吧！' },
    ]);
    const subPlan = await planCompanionCues({
      video: { platform: 'bilibili', title: '冷门宝藏视频', author: 'UP', duration: 240 },
      persona: 'playful_catgirl',
      density: 'dense',
      danmakuItems: [{ timeSec: 12, mode: 1, text: '沙发' }],
      hotComments: [],
      durationSec: 240,
      resolveTranscriptSegments: resolveTranscript,
    });
    expect(resolveTranscript).toHaveBeenCalledTimes(1);
    expect(subPlan.source).toBe('subtitle');
    expect(subPlan.usedSubtitleFallback).toBe(true);
    expect(subPlan.cues.length).toBeGreaterThanOrEqual(2);
    for (const cue of subPlan.cues) {
      expect(containsBannedSubtitleMeta(cue.text)).toBe(false);
    }

    const ytPlan = await planCompanionCues({
      video: { platform: 'youtube', title: 'Demo Video', author: 'Creator', duration: 240 },
      persona: 'playful_catgirl',
      density: 'dense',
      danmakuItems: [],
      hotComments: [],
      durationSec: 240,
      resolveTranscriptSegments: resolveTranscript,
    });
    expect(ytPlan.source).toBe('subtitle');
    expect(ytPlan.usedSubtitleFallback).toBe(true);
  });

  it('stays on danmaku path without fetching subtitles when Bilibili danmaku are rich', async () => {
    const resolveTranscript = vi.fn(async () => []);
    const richDanmaku = [
      ...Array.from({ length: 4 }, (_, i) => ({ timeSec: 18 + i, mode: 1, text: '开头王炸' })),
      ...Array.from({ length: 5 }, (_, i) => ({ timeSec: 90 + i, mode: 1, text: '前方高能' })),
      ...Array.from({ length: 4 }, (_, i) => ({ timeSec: 180 + i, mode: 1, text: '笑死我了' })),
    ];
    const plan = await planCompanionCues({
      video: { platform: 'bilibili', title: '热门视频', author: '大UP', duration: 240 },
      persona: 'playful_catgirl',
      density: 'dense',
      danmakuItems: richDanmaku,
      hotComments: [],
      durationSec: 240,
      resolveTranscriptSegments: resolveTranscript,
    });
    expect(resolveTranscript).not.toHaveBeenCalled();
    expect(plan.source).toBe('danmaku');
    expect(plan.usedSubtitleFallback).toBe(false);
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
    expect(norm.density).toBe('dense');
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
