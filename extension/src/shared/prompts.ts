import { formatTimestamp } from './timestamps';
import {
  assessTranscriptQuality,
  buildTranscriptPromptContext,
  extractFocusedTranscriptWindow,
  type TranscriptQualityAssessment,
} from './transcript';
import type {
  ChatActionKind,
  ChatImageAttachment,
  ChatMessage,
  LlmMessage,
  PendingChatAction,
  PlaybackContext,
  TranscriptData,
  TranscriptSegment,
  VideoInfo,
} from './types';

export interface ChatQuickActionMeta {
  id: Exclude<ChatActionKind, 'custom' | 'explain_recent'>;
  label: string;
  shortLabel: string;
  description: string;
}

export const CHAT_QUICK_ACTIONS: ChatQuickActionMeta[] = [
  {
    id: 'summarize_video',
    label: '总结这个视频',
    shortLabel: '总结视频',
    description: '核心结论、关键要点与带可点击时间戳的重点梳理',
  },
  {
    id: 'chapter_outline',
    label: '生成章节大纲',
    shortLabel: '章节大纲',
    description: '按时间轴完整拆解视频章节与细节',
  },
];

export const QUICK_ASK_CHIPS = [
  '这个视频最核心的结论是什么？',
  '视频里有哪些具体案例或数据？',
  '用通俗的话解释视频中的核心概念',
];

function formatVideoHeader(video: VideoInfo): string {
  const platformName = video.platform === 'youtube' ? 'YouTube' : 'Bilibili';
  const lines = [
    `平台：${platformName}`,
    `标题：${video.title || '未知标题'}`,
    `作者/UP主：${video.author || '未知'}`,
    `链接：${video.url}`,
  ];
  if (video.page && video.totalPages && video.totalPages > 1) {
    lines.push(`分P：第 ${video.page} / ${video.totalPages} P`);
  }
  return lines.join('\n');
}

export function createPendingChatAction(
  action: ChatActionKind,
  customQuestion?: string,
  options?: {
    playbackContext?: PlaybackContext;
    images?: ChatImageAttachment[];
  }
): PendingChatAction {
  const playbackContext = options?.playbackContext;
  const images = options?.images && options.images.length > 0 ? options.images : undefined;

  if (action === 'summarize_video') {
    return {
      action: 'summarize_video',
      displayText: '总结这个视频',
      promptText: `请根据当前视频的完整字幕内容，生成一份清晰、高信息密度的中文视频总结，包含以下结构：
## 一句话总结 (TL;DR)
用 1-2 句话概括视频的核心主题与最终结论。

## 核心要点
按逻辑列出关键论点、结论或方法，每条要点附上对应的真实时间戳，例如 \`[02:15]\`。

## 关键时间节点
按时间顺序列出重要节点，格式为：\`- [MM:SS] 节点标题：简明说明\``,
      playbackContext,
      images,
    };
  }

  if (action === 'chapter_outline') {
    return {
      action: 'chapter_outline',
      displayText: '生成章节大纲',
      promptText: `请根据当前视频的字幕时间轴，生成一份结构清晰的**详细中文章节大纲**，包含以下结构：
## 视频概览
用 2-3 句话概括视频背景、受众与核心结论。

## 章节拆解
按时间顺序将视频划分为若干个清晰章节，每章使用如下格式：
### [MM:SS] 章节名称
- 拆解该章节的核心论点、步骤、案例或结论（可在关键句后附加 \`[MM:SS]\` 时间戳）

## 核心收获与总结
提炼 3 条最值得带走的收获。`,
      playbackContext,
      images,
    };
  }

  if (action === 'explain_recent') {
    const hasPos = Boolean(
      playbackContext &&
        Number.isFinite(playbackContext.currentTime) &&
        playbackContext.currentTime > 0
    );
    const tsLabel = hasPos ? formatTimestamp(playbackContext!.currentTime) : '';
    const displayText = hasPos ? `解释刚才这段 (${tsLabel})` : '解释刚才这段';
    const hasImages = Boolean(images && images.length > 0);

    const promptText = hasPos
      ? `我现在看到视频 \`[${tsLabel}]\` 附近，请重点解释刚才这一段（大约到 \`[${tsLabel}]\` 为止）讲了什么核心内容、逻辑或概念${
          hasImages ? '，并结合我附带的当前画面截图进行说明' : ''
        }。请引用真实时间戳，不要剧透 \`[${tsLabel}]\` 之后的内容。`
      : `请重点解释当前视频正在讲的这一段内容、核心概念和上下文逻辑${
          hasImages ? '，并结合我附带的当前画面截图进行说明' : ''
        }。`;

    return {
      action: 'explain_recent',
      displayText,
      promptText,
      playbackContext,
      images,
    };
  }

  const trimmed = (customQuestion ?? '').trim();
  return {
    action: 'custom',
    displayText: trimmed,
    promptText: trimmed,
    playbackContext,
    images,
  };
}

/**
 * Determine whether sending a chat action/question should intercept and offer
 * the interactive in-chat STT confirmation prompt instead of sending an empty transcript.
 */
export function shouldPromptForStt(
  transcript: TranscriptData | null | undefined,
  allowNoTranscript = false
): boolean {
  if (allowNoTranscript) return false;
  return !transcript || !Array.isArray(transcript.segments) || transcript.segments.length === 0;
}

export interface SttInterceptionDecision {
  shouldPrompt: boolean;
  reasonKind: 'none' | 'missing_subtitles' | 'incomplete_subtitles';
  quality?: TranscriptQualityAssessment;
}

/**
 * Evaluates whether a chat action should be intercepted with an in-chat STT confirmation
 * card BEFORE calling the LLM — covering both missing subtitles and incomplete / low-quality
 * platform AI subtitles (e.g. truncated coverage or mostly `♪ 音乐 ♪` segments).
 */
export function evaluateSttInterception(params: {
  transcript: TranscriptData | null | undefined;
  durationSec?: number | null;
  allowBypassMissing?: boolean;
  allowBypassIncomplete?: boolean;
}): SttInterceptionDecision {
  const {
    transcript,
    durationSec,
    allowBypassMissing = false,
    allowBypassIncomplete = false,
  } = params;

  if (!transcript || !Array.isArray(transcript.segments) || transcript.segments.length === 0) {
    if (allowBypassMissing) {
      return { shouldPrompt: false, reasonKind: 'none' };
    }
    return { shouldPrompt: true, reasonKind: 'missing_subtitles' };
  }

  const quality = assessTranscriptQuality(transcript.segments, durationSec, transcript.source);
  if (quality.status === 'incomplete' || quality.status === 'low_quality') {
    if (allowBypassIncomplete) {
      return { shouldPrompt: false, reasonKind: 'none', quality };
    }
    return { shouldPrompt: true, reasonKind: 'incomplete_subtitles', quality };
  }

  return { shouldPrompt: false, reasonKind: 'none', quality };
}

/**
 * Strip UI-only interactive cards (stt_prompt, stt_progress) before building LLM context.
 */
export function filterLlmHistory(history: ChatMessage[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  return history
    .filter((m) => (!m.kind || m.kind === 'text') && m.content.trim().length > 0)
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content }));
}

function formatPlaybackStatusSection(
  playbackContext: PlaybackContext,
  videoDuration?: number
): string {
  const posText = formatTimestamp(playbackContext.currentTime);
  const effectiveDuration =
    playbackContext.duration && Number.isFinite(playbackContext.duration) && playbackContext.duration > 0
      ? playbackContext.duration
      : videoDuration && Number.isFinite(videoDuration) && videoDuration > 0
        ? videoDuration
        : undefined;

  const durationPart = effectiveDuration ? ` / 总时长 ${formatTimestamp(effectiveDuration)}` : '';
  const statePart =
    typeof playbackContext.paused === 'boolean'
      ? playbackContext.paused
        ? '（当前已暂停）'
        : '（正在播放）'
      : '';

  return `【当前播放进度】
当前观看位置：[${posText}]${durationPart}${statePart}
定位与防剧透要求：当用户提到“刚才”、“这里”、“这段”、“目前为止”或“画面里”等相对指代时，请严格锚定在 [${posText}] 附近的内容进行解答；除非用户明确要求剧透或总结全片，否则避免剧透 [${posText}] 之后的视频内容。`;
}

export function buildUnifiedChatMessages(
  video: VideoInfo,
  segments: TranscriptSegment[],
  history: ChatMessage[],
  pendingAction: PendingChatAction,
  options?: {
    playbackContext?: PlaybackContext;
    maxTotalTranscriptChars?: number;
  }
): LlmMessage[] {
  const hasTranscript = segments.length > 0;
  const playbackContext = options?.playbackContext ?? pendingAction.playbackContext;
  const hasPlaybackPos = Boolean(
    playbackContext &&
      Number.isFinite(playbackContext.currentTime) &&
      playbackContext.currentTime > 0
  );
  const totalBudget = options?.maxTotalTranscriptChars ?? 26_000;

  let focusedSection = '';
  let focusedChars = 0;
  if (hasTranscript && hasPlaybackPos && playbackContext) {
    const focused = extractFocusedTranscriptWindow(segments, playbackContext.currentTime, {
      windowBeforeSec: 90,
      windowAfterSec: 20,
      maxChars: Math.min(4_500, Math.floor(totalBudget * 0.35)),
    });
    if (focused.text) {
      focusedSection = `\n\n【用户当前观看位置附近的字幕（${formatTimestamp(focused.startSec)} - ${formatTimestamp(focused.endSec)}）】\n${focused.text}`;
      focusedChars = focusedSection.length;
    }
  }

  const playbackStatusBlock =
    hasPlaybackPos && playbackContext
      ? `\n\n${formatPlaybackStatusSection(playbackContext, video.duration)}`
      : '';

  const fullTranscriptBudget = Math.max(2_000, totalBudget - focusedChars);
  const ctx = hasTranscript
    ? buildTranscriptPromptContext(segments, { maxChars: fullTranscriptBudget })
    : { text: '' };

  const hasImages = Boolean(pendingAction.images && pendingAction.images.length > 0);
  const imageInstruction = hasImages
    ? '\n5. 用户同时附带了当前视频画面截图，请结合画面中的文字、图表、代码或视觉细节与字幕内容一起作答。'
    : '';

  const systemPrompt = hasTranscript
    ? `你是 VideoSider，一位专业、克制、擅长提炼信息密度的中文视频 AI 助手。
请严格围绕下方视频元数据与带时间戳字幕完成总结或回答用户问题：
1. 始终使用简体中文回答（专有名词、代码或必要英文术语可保留原文）。
2. 当引用视频中的具体观点、章节、事实或片段时，请务必附上对应的可点击时间戳，格式严格为半角方括号 \`[MM:SS]\` 或 \`[HH:MM:SS]\`（例如 \`[01:25]\`、\`[01:12:05]\`），并且必须来源于字幕中的真实时间，严禁编造时间。
3. 忠实于视频字幕内容，不凭空捏造视频未提及的事实；如果用户问到的内容视频字幕里没有提到，请明确说明“视频中未提及该内容”，再按需补充背景知识；如字幕存在轻微语音识别错别字，可结合上下文自然纠偏。
4. 使用清晰紧凑的 Markdown 格式，便于在悬浮对话卡片中阅读。${imageInstruction}

【视频信息】
${formatVideoHeader(video)}${playbackStatusBlock}${focusedSection}

【带时间戳字幕】
${ctx.text}`
    : `你是 VideoSider，一个中文视频 AI 助手。
当前视频暂无可用字幕，用户明确选择了直接对话模式。请基于下方视频标题/元数据${
        hasImages ? '、用户附带的视频画面截图' : ''
      }和你的通用知识友好回答用户问题；不要编造具体时间戳或假装看过未提供的字幕细节。

【视频信息】
${formatVideoHeader(video)}${playbackStatusBlock}`;

  const cleanHistory = filterLlmHistory(history);

  // Avoid duplicating the latest user turn if it is already the last entry in cleanHistory
  const lastTurn = cleanHistory[cleanHistory.length - 1];
  const dedupedHistory =
    lastTurn &&
    lastTurn.role === 'user' &&
    (lastTurn.content.trim() === pendingAction.displayText.trim() ||
      lastTurn.content.trim() === pendingAction.promptText.trim())
      ? cleanHistory.slice(0, -1)
      : cleanHistory;

  const userTurn: LlmMessage = {
    role: 'user',
    content: pendingAction.promptText,
    ...(hasImages ? { images: pendingAction.images } : {}),
  };

  return [
    { role: 'system', content: systemPrompt },
    ...dedupedHistory,
    userTurn,
  ];
}
