import { buildTranscriptPromptContext } from './transcript';
import type {
  ChatActionKind,
  ChatMessage,
  LlmMessage,
  PendingChatAction,
  TranscriptData,
  TranscriptSegment,
  VideoInfo,
} from './types';

export interface ChatQuickActionMeta {
  id: Exclude<ChatActionKind, 'custom'>;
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
  customQuestion?: string
): PendingChatAction {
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
    };
  }

  const trimmed = (customQuestion ?? '').trim();
  return {
    action: 'custom',
    displayText: trimmed,
    promptText: trimmed,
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

/**
 * Strip UI-only interactive cards (stt_prompt, stt_progress) before building LLM context.
 */
export function filterLlmHistory(history: ChatMessage[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  return history
    .filter((m) => (!m.kind || m.kind === 'text') && m.content.trim().length > 0)
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content }));
}

export function buildUnifiedChatMessages(
  video: VideoInfo,
  segments: TranscriptSegment[],
  history: ChatMessage[],
  pendingAction: PendingChatAction
): LlmMessage[] {
  const hasTranscript = segments.length > 0;
  const ctx = hasTranscript
    ? buildTranscriptPromptContext(segments, { maxChars: 26_000 })
    : { text: '' };

  const systemPrompt = hasTranscript
    ? `你是 VideoSider，一位专业、克制、擅长提炼信息密度的中文视频 AI 助手。
请严格围绕下方视频元数据与带时间戳字幕完成总结或回答用户问题：
1. 始终使用简体中文回答（专有名词、代码或必要英文术语可保留原文）。
2. 当引用视频中的具体观点、章节、事实或片段时，请务必附上对应的可点击时间戳，格式严格为半角方括号 \`[MM:SS]\` 或 \`[HH:MM:SS]\`（例如 \`[01:25]\`、\`[01:12:05]\`），并且必须来源于字幕中的真实时间，严禁编造时间。
3. 忠实于视频字幕内容，不凭空捏造视频未提及的事实；如果用户问到的内容视频字幕里没有提到，请明确说明“视频中未提及该内容”，再按需补充背景知识；如字幕存在轻微语音识别错别字，可结合上下文自然纠偏。
4. 使用清晰紧凑的 Markdown 格式，便于在悬浮对话卡片中阅读。

【视频信息】
${formatVideoHeader(video)}

【带时间戳字幕】
${ctx.text}`
    : `你是 VideoSider，一个中文视频 AI 助手。
当前视频暂无可用字幕，用户明确选择了直接对话模式。请基于下方视频标题/元数据和你的通用知识友好回答用户问题；不要编造具体时间戳或假装看过未提供的字幕细节。

【视频信息】
${formatVideoHeader(video)}`;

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

  return [
    { role: 'system', content: systemPrompt },
    ...dedupedHistory,
    { role: 'user', content: pendingAction.promptText },
  ];
}
