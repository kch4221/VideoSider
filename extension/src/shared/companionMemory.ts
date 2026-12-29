import { sanitizeVideoDescription, type DanmakuHighlight, type HotCommentItem } from './danmaku';
import { formatTimestamp } from './timestamps';
import type { LlmMessage, VideoInfo } from './types';
import {
  getRecentWatchHistoryForPrompt,
  type RecentWatchHistoryItem,
  type WatchHistoryEntry,
} from './watchHistory';

export const COMPANION_MEMORY_STORAGE_KEY = 'videosider_companion_memory_md_v1';
export const MAX_COMPANION_MEMORY_CHARS = 1200;
export const MEMORY_WATCH_THRESHOLD_OPTIONS = [5, 10, 15, 20] as const;

export const REQUIRED_MEMORY_SECTIONS = [
  '## 兴趣偏好',
  '## 常看 UP 主与风格',
  '## 近期深度观看',
  '## 陪看互动风格',
] as const;

const RECENT_WATCH_HEADING = '## 近期深度观看';

function trimOldestRecentWatchBullets(markdown: string, maxChars: number): string {
  const sectionIdx = markdown.indexOf(RECENT_WATCH_HEADING);
  if (sectionIdx === -1) return markdown;

  const afterHeadingIdx = markdown.indexOf('\n', sectionIdx);
  if (afterHeadingIdx === -1) return markdown;

  const nextHeadingMatch = markdown.slice(afterHeadingIdx + 1).search(/^##\s+/m);
  const bodyEnd =
    nextHeadingMatch === -1 ? markdown.length : afterHeadingIdx + 1 + nextHeadingMatch;

  const prefix = markdown.slice(0, afterHeadingIdx + 1);
  const body = markdown.slice(afterHeadingIdx + 1, bodyEnd);
  const suffix = markdown.slice(bodyEnd);

  const lines = body.split('\n');
  const bulletIndices = lines
    .map((line, i) => (/^\s*[-*]\s+/.test(line) ? i : -1))
    .filter((i) => i >= 0);

  // Drop oldest bullets (tail of the section) while preserving at least 2 recent items if possible
  let cur = markdown;
  while (cur.length > maxChars && bulletIndices.length > 2) {
    const dropIdx = bulletIndices.pop()!;
    lines[dropIdx] = '';
    const nextBody = lines
      .filter((line, i) => line !== '' || i === 0)
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
    cur = `${prefix}${nextBody.trimEnd()}\n${suffix ? `\n${suffix.trimStart()}` : ''}`.trim();
  }
  return cur;
}

export function sanitizeCompanionMemoryMarkdown(
  raw: string,
  maxChars = MAX_COMPANION_MEMORY_CHARS
): string {
  if (!raw || typeof raw !== 'string') return '';
  const safeMax = Math.max(100, Math.floor(maxChars));

  let text = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  const fenced = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (fenced) {
    text = fenced[1].trim();
  }

  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (text.length <= safeMax) return text;

  text = trimOldestRecentWatchBullets(text, safeMax);
  if (text.length <= safeMax) return text;

  const slice = text.slice(0, safeMax);
  const lastNewline = slice.lastIndexOf('\n');
  if (lastNewline >= Math.floor(safeMax * 0.6)) {
    return slice.slice(0, lastNewline).trim();
  }
  return slice.trim();
}

export function isValidCompanionMemoryMarkdown(markdown: string, minChars = 20): boolean {
  if (!markdown || typeof markdown !== 'string') return false;
  const trimmed = markdown.trim();
  return trimmed.length >= Math.max(1, minChars);
}

export function extractMemorySummarySnippet(markdown: string, videoTitle: string): string {
  const cleanTitle = (videoTitle || '').trim();
  const shortTitle = cleanTitle.slice(0, 12);

  if (markdown && typeof markdown === 'string') {
    const lines = markdown.split('\n');
    if (shortTitle) {
      const matchLine = lines.find(
        (l) => /^\s*[-*]\s+/.test(l) && l.includes(shortTitle)
      );
      if (matchLine) {
        const cleaned = matchLine.replace(/^\s*[-*]\s+/, '').trim();
        return cleaned.length > 120 ? `${cleaned.slice(0, 117)}...` : cleaned;
      }
    }
    const secIdx = markdown.indexOf(RECENT_WATCH_HEADING);
    if (secIdx >= 0) {
      const secLines = markdown.slice(secIdx).split('\n').slice(1);
      for (const l of secLines) {
        if (/^##\s+/.test(l)) break;
        if (/^\s*[-*]\s+/.test(l)) {
          const cleaned = l.replace(/^\s*[-*]\s+/, '').trim();
          if (cleaned) {
            return cleaned.length > 120 ? `${cleaned.slice(0, 117)}...` : cleaned;
          }
        }
      }
    }
  }

  return cleanTitle ? `深度观看：《${cleanTitle.slice(0, 36)}》` : '已完成深度观看记忆更新';
}

export function shouldTriggerCompanionMemoryUpdate(params: {
  enabled: boolean;
  thresholdMinutes: number;
  watchedActiveSec: number;
  memorySummarized: boolean;
  hasLlmModel: boolean;
  inFlight: boolean;
}): boolean {
  if (!params.enabled) return false;
  if (params.memorySummarized) return false;
  if (!params.hasLlmModel) return false;
  if (params.inFlight) return false;
  const thresholdSec = Math.max(1, params.thresholdMinutes) * 60;
  return Number.isFinite(params.watchedActiveSec) && params.watchedActiveSec >= thresholdSec;
}

export function buildMemoryMaintainerMessages(params: {
  currentMemoryMarkdown: string;
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'description' | 'duration'>;
  watchedActiveSec: number;
  transcriptExcerpt?: string;
  hotComments?: HotCommentItem[];
  danmakuHighlights?: DanmakuHighlight[];
}): LlmMessage[] {
  const systemLines = [
    '你是用户的「长期陪看记忆维护助手」，负责把用户刚刚深度观看的视频浓缩更新进简洁的 Markdown 记忆档案 `companion_memory.md`。',
    '严格要求：',
    '1. 只输出更新后的纯 Markdown 正文，不要任何解释、前后缀或 ```markdown 代码块包裹。',
    '2. 必须且仅保留以下 4 个二级标题结构：',
    '   - `## 兴趣偏好`（3-5 条简短要点，提炼题材、领域、笑点与知识兴趣）',
    '   - `## 常看 UP 主与风格`（3-5 条简短要点，记录偏好的创作者与剪辑/讲述风格）',
    '   - `## 近期深度观看`（滚动保留最近 6～8 条，每条 1 行：`《标题》- 作者：一句话核心收获/槽点`，超过 8 条时淘汰最旧的）',
    '   - `## 陪看互动风格`（2-4 条简短要点，记录更适合的吐槽节奏、梗密度与情绪偏好）',
    '3. 全文必须精炼紧凑，严格控制在 1000 个字符以内（上限 1200 字符），严禁冗余套话或编造未出现的信息。',
    '4. 保留历史记忆中仍然有效的长期偏好，把本次视频自然融合进去。',
  ];

  const userLines: string[] = [
    '【当前 companion_memory.md】',
    params.currentMemoryMarkdown.trim() || '（暂无历史记忆，请初始化）',
    '',
    '【本次深度观看视频】',
    `平台：${params.video.platform === 'bilibili' ? 'Bilibili' : 'YouTube'}`,
    `标题：${params.video.title}`,
  ];

  if (params.video.author) {
    userLines.push(`作者：${params.video.author}`);
  }
  const desc = sanitizeVideoDescription(params.video.description, 480);
  if (desc) {
    userLines.push(`简介：${desc}`);
  }
  if (params.video.duration && params.video.duration > 0) {
    userLines.push(`视频时长：${formatTimestamp(params.video.duration)}`);
  }
  userLines.push(`实际有效观看时长：约 ${Math.max(1, Math.round(params.watchedActiveSec / 60))} 分钟`);

  if (params.transcriptExcerpt && params.transcriptExcerpt.trim()) {
    userLines.push('', '【字幕/台词摘要（节选）】', params.transcriptExcerpt.trim().slice(0, 3500));
  }

  if (params.hotComments && params.hotComments.length > 0) {
    userLines.push('', '【高赞评论参考】');
    for (const c of params.hotComments.slice(0, 10)) {
      const likePart = c.likes > 0 ? `[赞${c.likes}] ` : '';
      userLines.push(`- ${likePart}${c.text}`);
    }
  }

  if (params.danmakuHighlights && params.danmakuHighlights.length > 0) {
    userLines.push('', '【高能弹幕峰值亮点】');
    for (const h of params.danmakuHighlights.slice(0, 8)) {
      const phrases = (h.topLines?.length ? h.topLines : h.samples).slice(0, 3).join(' / ');
      userLines.push(`- ${formatTimestamp(h.leadingEdgeSec ?? h.timeSec)} (${h.count}条)：${phrases}`);
    }
  }

  return [
    { role: 'system', content: systemLines.join('\n') },
    { role: 'user', content: userLines.join('\n') },
  ];
}

export function buildCompactMemoryForCompanionPrompt(params: {
  memoryMarkdown?: string;
  recentHistory?: WatchHistoryEntry[];
  currentVideoKey?: string;
  memoryEnabled?: boolean;
}): {
  memorySnippet: string;
  recentWatchHistory: RecentWatchHistoryItem[];
} {
  const memoryEnabled = params.memoryEnabled !== false;
  const memorySnippet =
    memoryEnabled && params.memoryMarkdown
      ? sanitizeCompanionMemoryMarkdown(params.memoryMarkdown, 900)
      : '';
  const recentWatchHistory = getRecentWatchHistoryForPrompt(
    params.recentHistory ?? [],
    params.currentVideoKey,
    5
  );
  return { memorySnippet, recentWatchHistory };
}

export function formatCompanionMemoryForExport(markdown: string): string {
  const cleaned = sanitizeCompanionMemoryMarkdown(markdown, MAX_COMPANION_MEMORY_CHARS);
  if (cleaned) return `${cleaned}\n`;
  return `${REQUIRED_MEMORY_SECTIONS.map((s) => `${s}\n- 暂无记录`).join('\n\n')}\n`;
}

export async function loadCompanionMemory(): Promise<string> {
  try {
    const raw = await chrome.storage.local.get(COMPANION_MEMORY_STORAGE_KEY);
    const val = raw[COMPANION_MEMORY_STORAGE_KEY];
    return typeof val === 'string' ? sanitizeCompanionMemoryMarkdown(val) : '';
  } catch {
    return '';
  }
}

export async function saveCompanionMemory(markdown: string): Promise<string> {
  const cleaned = sanitizeCompanionMemoryMarkdown(markdown, MAX_COMPANION_MEMORY_CHARS);
  await chrome.storage.local.set({ [COMPANION_MEMORY_STORAGE_KEY]: cleaned });
  return cleaned;
}

export async function clearCompanionMemory(): Promise<void> {
  await chrome.storage.local.remove(COMPANION_MEMORY_STORAGE_KEY);
}
