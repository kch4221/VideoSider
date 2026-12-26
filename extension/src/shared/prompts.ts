import { buildTranscriptPromptContext } from './transcript';
import type { ChatMessage, LlmMessage, SummaryPreset, TranscriptSegment, VideoInfo } from './types';

export const SUMMARY_PRESET_META: Record<
  SummaryPreset,
  { label: string; shortLabel: string; description: string }
> = {
  concise: {
    label: '精简总结',
    shortLabel: '精简',
    description: '核心结论 + 关键要点 + 重点时间戳',
  },
  detailed: {
    label: '详细章节大纲',
    shortLabel: '章节大纲',
    description: '按时间轴拆解完整章节与细节',
  },
  takeaways: {
    label: '核心观点与金句',
    shortLabel: '观点金句',
    description: '提炼核心洞察、可执行建议与原话金句',
  },
};

export const QUICK_ASK_CHIPS = [
  '这个视频最核心的结论是什么？',
  '帮我列出最关键的几个时间节点',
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

export function buildSummaryMessages(
  video: VideoInfo,
  segments: TranscriptSegment[],
  preset: SummaryPreset
): LlmMessage[] {
  const ctx = buildTranscriptPromptContext(segments, { maxChars: 28_000 });

  const presetInstructions: Record<SummaryPreset, string> = {
    concise: `请生成一份高质量的**精简中文总结**，包含以下结构：
## 一句话总结 (TL;DR)
用 1-2 句话高度概括核心主题与结论。

## 核心要点
列出 4-6 条最关键的要点，每条要点尽量附带对应时间戳，例如 \`[02:15]\`。

## 关键时间节点
按时间顺序列出 4-8 个重要节点，格式为：\`- [MM:SS] 节点标题：一句话说明\``,

    detailed: `请生成一份结构清晰的**详细中文章节大纲**，包含以下结构：
## 视频概览
用 2-3 句话概括视频背景、受众与核心结论。

## 章节拆解
按时间顺序将视频划分为若干个清晰章节，每章使用如下格式：
### [MM:SS] 章节名称
- 拆解该章节的核心论点、步骤、案例或结论（可在关键句后附加 \`[MM:SS]\` 时间戳）

## 核心收获与总结
提炼 3 条最值得带走的收获。`,

    takeaways: `请提炼视频中的**核心观点与高价值金句**（中文输出），包含以下结构：
## 核心观点与洞察
提炼 4-6 个最独特、最具启发性的观点（附 \`[MM:SS]\` 时间戳）。

## 可执行建议 / 方法论
如果视频包含方法、步骤或工具推荐，按条梳理出来（若无则总结可复用的思考框架）。

## 高光金句
摘录 3-5 句最具代表性的原话或核心表达（保留原意并附 \`[MM:SS]\` 时间戳）。`,
  };

  const systemPrompt = `你是 VideoSider，一位专业、克制、擅长提炼信息密度的中文视频分析助手。
规则：
1. 始终使用简体中文回答（专有名词、代码或必要英文术语可保留原文）。
2. 所有时间戳必须严格使用半角方括号格式 \`[MM:SS]\` 或 \`[HH:MM:SS]\`（例如 \`[01:25]\`、\`[01:12:05]\`），并且必须来源于字幕中的真实时间，严禁编造时间。
3. 忠实于视频字幕内容，不凭空捏造视频未提及的事实；如果字幕存在轻微语音识别错别字，可结合上下文自然纠偏。
4. 使用清晰紧凑的 Markdown 格式，便于在较窄的浏览器侧边栏中阅读。`;

  const userPrompt = `请根据以下视频信息与带时间戳字幕完成总结任务。

【视频信息】
${formatVideoHeader(video)}

【任务要求】
${presetInstructions[preset]}

【带时间戳字幕】
${ctx.text}`;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

export function buildChatMessages(
  video: VideoInfo,
  segments: TranscriptSegment[],
  history: ChatMessage[],
  userQuestion: string
): LlmMessage[] {
  const ctx = buildTranscriptPromptContext(segments, { maxChars: 24_000 });

  const systemPrompt = `你是 VideoSider，一个基于当前播放视频内容的中文 AI 对话助手。
请严格围绕下方视频元数据与带时间戳字幕回答用户问题：
1. 默认使用简体中文回答，条理清晰、直击重点。
2. 当引用视频中的具体观点、事实或片段时，请务必附上对应的可点击时间戳，格式严格为 \`[MM:SS]\` 或 \`[HH:MM:SS]\`（例如 \`[03:42]\`）。
3. 如果用户问到的内容视频字幕里没有提到，请明确说明“视频中未提及该内容”，再按需补充背景知识。

【视频信息】
${formatVideoHeader(video)}

【带时间戳字幕】
${ctx.text || '（当前视频暂无可用字幕，仅可基于视频标题与元数据进行有限讨论）'}`;

  // Keep the most recent 12 turns to protect context window
  const recentHistory = history.slice(-12);

  return [
    { role: 'system', content: systemPrompt },
    ...recentHistory.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userQuestion },
  ];
}
