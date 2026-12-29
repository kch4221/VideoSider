import { describe, expect, it } from 'vitest';
import {
  buildUnifiedChatMessages,
  CHAT_QUICK_ACTIONS,
  createPendingChatAction,
  evaluateSttInterception,
  filterLlmHistory,
  resolveImagesForChatAction,
  shouldAttachSilentPauseFrame,
  shouldPromptForStt,
  stripImagesFromLlmMessages,
} from '../prompts';
import { getVisibleImageAttachments, isAutoCapturedFrame } from '../frameCapture';
import {
  getSttEngineDisplayLabel,
  type ChatMessage,
  type TranscriptData,
  type VideoInfo,
} from '../types';

const SAMPLE_VIDEO: VideoInfo = {
  platform: 'youtube',
  videoId: 'abc123XYZ99',
  rawId: 'abc123XYZ99',
  title: '深入理解 TypeScript 类型系统',
  author: 'TechTalks',
  url: 'https://www.youtube.com/watch?v=abc123XYZ99',
};

const SAMPLE_TRANSCRIPT: TranscriptData = {
  videoKey: 'youtube:abc123XYZ99',
  segments: [
    { start: 0, end: 8, text: '欢迎来到今天的 TypeScript 教程。' },
    { start: 65, end: 78, text: '条件类型可以根据泛型参数动态推导结果类型。' },
  ],
  source: 'youtube-official',
  sourceLabel: 'YouTube 官方字幕',
  fetchedAt: 1700000000000,
};

describe('Unified AI Chat Prompts & Removal of 精简 / 金句 Presets', () => {
  it('exposes only unified chat quick actions (总结这个视频 & 生成章节大纲) without 精简 or 金句', () => {
    const labels = CHAT_QUICK_ACTIONS.map((a) => a.label);
    const shortLabels = CHAT_QUICK_ACTIONS.map((a) => a.shortLabel);
    expect(labels).toEqual(['总结这个视频', '生成章节大纲']);
    expect(labels.join(' ')).not.toContain('精简');
    expect(labels.join(' ')).not.toContain('金句');
    expect(shortLabels.join(' ')).not.toContain('精简');
    expect(shortLabels.join(' ')).not.toContain('金句');
  });

  it('builds structured summary & chapter outline prompts with [MM:SS] timestamp rules and transcript context', () => {
    const summaryAction = createPendingChatAction('summarize_video');
    expect(summaryAction.displayText).toBe('总结这个视频');

    const messages = buildUnifiedChatMessages(
      SAMPLE_VIDEO,
      SAMPLE_TRANSCRIPT.segments,
      [],
      summaryAction
    );
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('[MM:SS]');
    expect(messages[0].content).toContain('[01:05]');
    expect(messages[0].content).toContain('条件类型');
    expect(messages[messages.length - 1].role).toBe('user');
    expect(messages[messages.length - 1].content).toContain('## 一句话总结');
    expect(messages[messages.length - 1].content).not.toMatch(/TL;?DR/i);

    const outlineAction = createPendingChatAction('chapter_outline');
    const outlineMsgs = buildUnifiedChatMessages(
      SAMPLE_VIDEO,
      SAMPLE_TRANSCRIPT.segments,
      [],
      outlineAction
    );
    expect(outlineMsgs[outlineMsgs.length - 1].content).toContain('### [MM:SS] 章节名称');
  });

  it('enforces concise, direct AI chat replies without verbose filler openings by default', () => {
    const customAction = createPendingChatAction('custom', '什么是条件类型？');
    const withTranscript = buildUnifiedChatMessages(
      SAMPLE_VIDEO,
      SAMPLE_TRANSCRIPT.segments,
      [],
      customAction
    );
    expect(withTranscript[0].content).toContain('1～3 句短话');
    expect(withTranscript[0].content).toContain('60～180 字');
    expect(withTranscript[0].content).toContain('严禁冗余废话');
    expect(withTranscript[0].content).toContain('好的，这是一个很好的问题');

    const withoutTranscript = buildUnifiedChatMessages(SAMPLE_VIDEO, [], [], customAction);
    expect(withoutTranscript[0].content).toContain('60～180 字');
    expect(withoutTranscript[0].content).toContain('严禁客套开场白');

    const explainAction = createPendingChatAction('explain_recent', undefined, {
      playbackContext: { currentTime: 70, duration: 200, paused: false },
    });
    expect(explainAction.promptText).toContain('简短直白');
    expect(explainAction.promptText).toContain('2-4 句短话');
  });
});

describe('No-Subtitle Interception & In-Chat STT Prompt Flow', () => {
  it('intercepts when transcript is missing or empty so empty transcript is never blindly sent to LLM', () => {
    expect(shouldPromptForStt(null)).toBe(true);
    expect(shouldPromptForStt(undefined)).toBe(true);
    expect(
      shouldPromptForStt({
        ...SAMPLE_TRANSCRIPT,
        segments: [],
      })
    ).toBe(true);

    // When user explicitly chooses "仅直接对话（不提取字幕）", allow bypass
    expect(shouldPromptForStt(null, true)).toBe(false);

    // When transcript has real segments, proceed directly without prompting
    expect(shouldPromptForStt(SAMPLE_TRANSCRIPT)).toBe(false);
  });

  it('intercepts incomplete Bilibili AI subtitles before LLM, supports bypass ("仍按现有字幕继续"), and never re-prompts after STT', () => {
    const incompleteBiliAiTranscript: TranscriptData = {
      videoKey: 'bilibili:BV1PressConf',
      source: 'bilibili-ai',
      sourceLabel: 'B站 AI 字幕',
      fetchedAt: 1700000000000,
      segments: [
        ...Array.from({ length: 16 }, (_, i) => ({
          start: i * 1.5,
          end: i * 1.5 + 1.4,
          text: '♪ 音乐 ♪',
        })),
        { start: 24.5, end: 27, text: '无论什么' },
      ],
    };

    // 1. Intercepts before calling LLM -> shows STT confirmation card
    const decision = evaluateSttInterception({
      transcript: incompleteBiliAiTranscript,
      durationSec: 300,
    });
    expect(decision.shouldPrompt).toBe(true);
    expect(decision.reasonKind).toBe('incomplete_subtitles');
    expect(decision.quality?.status).toBe('incomplete');
    expect(decision.quality?.details.spokenChars).toBe(4);

    // 2. User clicks 「仍按现有字幕继续」 -> remembers bypass and proceeds directly to LLM
    const bypassed = evaluateSttInterception({
      transcript: incompleteBiliAiTranscript,
      durationSec: 300,
      allowBypassIncomplete: true,
    });
    expect(bypassed.shouldPrompt).toBe(false);
    expect(bypassed.reasonKind).toBe('none');

    // 3. After user clicks 「使用 STT 提取完整字幕并继续」 and STT finishes -> never re-prompted
    const sttTranscript: TranscriptData = {
      videoKey: 'bilibili:BV1PressConf',
      source: 'cloud-stt',
      sourceLabel: '云端 STT（火山方舟）',
      fetchedAt: 1700000050000,
      segments: [
        { start: 0, end: 15, text: '欢迎来到今天的发布会现场。' },
        { start: 15, end: 290, text: '接下来介绍全新架构的核心升级与定价方案。' },
      ],
    };
    const afterStt = evaluateSttInterception({
      transcript: sttTranscript,
      durationSec: 300,
    });
    expect(afterStt.shouldPrompt).toBe(false);
    expect(afterStt.reasonKind).toBe('none');
  });

  it('filters interactive stt_prompt and stt_progress cards out of LLM conversation history', () => {
    const history: ChatMessage[] = [
      { id: 'u1', role: 'user', content: '总结这个视频', createdAt: 1, kind: 'text' },
      {
        id: 'p1',
        role: 'assistant',
        content: '',
        createdAt: 2,
        kind: 'stt_prompt',
        sttPrompt: {
          pendingAction: createPendingChatAction('summarize_video'),
          resolution: 'accepted_stt',
        },
      },
      {
        id: 'prog1',
        role: 'assistant',
        content: '语音转文字完成（共 2 条字幕）',
        createdAt: 3,
        kind: 'stt_progress',
        sttProgress: {
          status: 'completed',
          progress: 100,
          message: '完成',
          engine: 'cloud',
          elapsedSec: 12,
          segmentCount: 2,
        },
      },
      { id: 'a1', role: 'assistant', content: '这是总结内容 [01:05]', createdAt: 4, kind: 'text' },
    ];

    const filtered = filterLlmHistory(history);
    expect(filtered).toEqual([
      { role: 'user', content: '总结这个视频' },
      { role: 'assistant', content: '这是总结内容 [01:05]' },
    ]);
  });

  it('formats STT engine display labels cleanly for Volcengine Ark, OpenAI, and local mlx-whisper', () => {
    expect(
      getSttEngineDisplayLabel({
        engine: 'cloud',
        cloudBaseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
        cloudModel: 'doubao-seed-asr-2.0',
      })
    ).toBe('云端 STT（火山方舟）');

    expect(
      getSttEngineDisplayLabel({
        engine: 'local',
        cloudBaseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
        cloudModel: 'doubao-seed-asr-2.0',
      })
    ).toBe('本地 mlx-whisper');

    expect(
      getSttEngineDisplayLabel({
        engine: 'cloud',
        cloudBaseUrl: 'https://api.openai.com/v1',
        cloudModel: 'whisper-1',
      })
    ).toBe('云端 STT（OpenAI）');
  });
});

describe('Real-Time Playback Awareness Context Builder', () => {
  it('injects playback position, anti-spoiler guidance, and focused transcript window around currentTime while preserving total budget on long videos', () => {
    // Build a long 2-hour transcript (> 35,000 chars) with a distinctive segment right at 42:10 (2530s)
    const longSegments = Array.from({ length: 600 }, (_, i) => {
      const start = i * 12;
      const text =
        i === 210
          ? '【关键核心公式】这里推导了注意力机制的缩放点积公式 sqrt(d_k)。'
          : `第 ${i} 段常规讲解内容，包含若干案例说明与背景知识补充，用于模拟超长视频字幕上下文。`;
      return { start, end: start + 11, text };
    });

    const action = createPendingChatAction('explain_recent', undefined, {
      playbackContext: { currentTime: 2535, duration: 7200, paused: true },
      images: [
        {
          dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
          timestampSec: 2535,
          source: 'auto_pause',
        },
      ],
    });

    expect(action.displayText).toBe('解释刚才这段 (42:15)');
    expect(action.promptText).toContain('[42:15]');
    expect(action.promptText).toContain('画面截图');

    const messages = buildUnifiedChatMessages(SAMPLE_VIDEO, longSegments, [], action, {
      maxTotalTranscriptChars: 8_000,
    });

    const sys = messages[0].content;
    // Current playback position and duration
    expect(sys).toContain('[42:15]');
    expect(sys).toContain('02:00:00');
    // Anti-spoiler instruction
    expect(sys).toContain('避免剧透 [42:15] 之后的视频内容');
    // Labeled focused transcript window preserving the exact segment near 42:15 despite truncation
    expect(sys).toContain('【用户当前观看位置附近的字幕');
    expect(sys).toContain('缩放点积公式 sqrt(d_k)');
    // Stays safely bounded under budget (+ system prompt boilerplate overhead)
    expect(sys.length).toBeLessThan(10_500);

    // User turn carries attached video frame images
    const userTurn = messages[messages.length - 1];
    expect(userTurn.role).toBe('user');
    expect(userTurn.images).toHaveLength(1);
    expect(userTurn.images?.[0].timestampSec).toBe(2535);
  });

  it('omits playback focus section when playbackContext is disabled or currentTime is 0', () => {
    const action = createPendingChatAction('custom', '这个视频讲了啥？', {
      playbackContext: { currentTime: 0, duration: 300, paused: false },
    });
    const messages = buildUnifiedChatMessages(SAMPLE_VIDEO, SAMPLE_TRANSCRIPT.segments, [], action);
    expect(messages[0].content).not.toContain('【当前播放进度】');
    expect(messages[0].content).not.toContain('【用户当前观看位置附近的字幕');
  });
});

describe('Silent Auto-Captured Pause Frames', () => {
  const autoFrame = {
    dataUrl: 'data:image/jpeg;base64,/9j/AUTO==',
    timestampSec: 42,
    source: 'auto_pause' as const,
    isAutoCaptured: true,
  };
  const manualFrame = {
    dataUrl: 'data:image/jpeg;base64,/9j/MANUAL==',
    timestampSec: 42,
    source: 'manual' as const,
    isAutoCaptured: false,
  };

  it('skips silent auto-pause frames for summarize_video and chapter_outline, attaches them only on custom/explain_recent while paused', () => {
    expect(shouldAttachSilentPauseFrame('summarize_video')).toBe(false);
    expect(shouldAttachSilentPauseFrame('chapter_outline')).toBe(false);
    expect(shouldAttachSilentPauseFrame('custom')).toBe(true);
    expect(shouldAttachSilentPauseFrame('explain_recent')).toBe(true);

    expect(
      resolveImagesForChatAction('summarize_video', {
        silentPauseFrame: autoFrame,
        isVideoPaused: true,
      })
    ).toBeUndefined();
    expect(
      resolveImagesForChatAction('chapter_outline', {
        silentPauseFrame: autoFrame,
        isVideoPaused: true,
      })
    ).toBeUndefined();
    expect(
      resolveImagesForChatAction('custom', {
        silentPauseFrame: autoFrame,
        isVideoPaused: false,
      })
    ).toBeUndefined();
    expect(
      resolveImagesForChatAction('custom', {
        silentPauseFrame: autoFrame,
        isVideoPaused: true,
      })
    ).toEqual([autoFrame]);
    expect(
      resolveImagesForChatAction('explain_recent', {
        manualFrame,
        silentPauseFrame: autoFrame,
        isVideoPaused: true,
      })
    ).toEqual([manualFrame, autoFrame]);
  });

  it('hides auto-captured frames from visible UI attachments and strips images cleanly for silent text-only retries', () => {
    expect(isAutoCapturedFrame(autoFrame)).toBe(true);
    expect(isAutoCapturedFrame({ dataUrl: 'data:image/jpeg;base64,X', source: 'auto_pause' })).toBe(true);
    expect(isAutoCapturedFrame(manualFrame)).toBe(false);
    expect(getVisibleImageAttachments([autoFrame, manualFrame])).toEqual([manualFrame]);
    expect(getVisibleImageAttachments([autoFrame])).toEqual([]);

    const action = createPendingChatAction('explain_recent', undefined, {
      playbackContext: { currentTime: 42, duration: 200, paused: true },
      images: [autoFrame],
    });
    const built = buildUnifiedChatMessages(SAMPLE_VIDEO, SAMPLE_TRANSCRIPT.segments, [], action);
    expect(built[built.length - 1].images).toEqual([autoFrame]);
    const stripped = stripImagesFromLlmMessages(built);
    expect(stripped[0].content).not.toContain('附带了当前视频画面截图');
    expect(stripped[stripped.length - 1].images).toBeUndefined();
    expect(stripped[stripped.length - 1].content).not.toContain('并结合我附带的当前画面截图说明');
  });
});
