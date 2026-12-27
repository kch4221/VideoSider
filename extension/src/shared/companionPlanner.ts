import type { DanmakuHighlight, HotCommentItem, TranscriptHighlightWindow } from './danmaku';
import {
  COMPANION_PERSONA_CONFIGS,
  isNekoExpression,
  type CompanionPersona,
  type NekoExpression,
} from './live2dSettings';
import { formatTimestamp } from './timestamps';
import type { LlmMessage, Platform, VideoInfo } from './types';

export interface CompanionCue {
  id: string;
  triggerSec: number;
  text: string;
  expression: NekoExpression;
  basis: string;
}

const PERSONA_SYSTEM_STYLE: Record<CompanionPersona, string> = {
  playful_catgirl:
    '你是坐在屏幕旁边陪看视频的俏皮吐槽猫娘搭子。说话像熟人朋友边看边碎碎念，机灵可爱、偶尔轻带一个“喵”或“诶”，绝不油腻尴尬，优先吐槽弹幕高能和反转梗。',
  gentle_energetic:
    '你是温柔元气的陪看小伙伴。说话温暖轻快、善于共鸣和发现小亮点，给人轻松治愈的陪伴感，不要夸张喊叫。',
  high_freq_danmaku:
    '你是紧跟弹幕氛围的高能冲浪搭子。接梗飞快、节奏明快、很有代入感，像实时和大家一起刷弹幕吐槽。',
};

const EXPRESSION_SYNONYMS: Array<[RegExp, NekoExpression]> = [
  [/excited|joy|laugh|smile|cheer|glad|开心|高兴|大笑|元气/, 'happy'],
  [/shock|wow|amazed|omg|surprise|震惊|惊讶|离谱|哇/, 'surprised'],
  [/angry|pout|tsundere|grumpy|annoyed|鼓腮|生气|气鼓鼓|傲娇|哼/, 'puff'],
  [/blush|embarrassed|bashful|害羞|脸红|不好意思/, 'shy'],
  [/playful|smug|wink|tease|狡黠|得意|眨眼|坏笑/, 'winkR'],
  [/tired|bored|sleep|yawn|困|无聊|犯困|哈欠/, 'sleepy'],
  [/cute|neko|cat|smirk|猫|卖萌|吐槽|俏皮/, 'cat'],
];

export function mapToValidExpression(raw: unknown): NekoExpression {
  if (isNekoExpression(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (isNekoExpression(trimmed)) return trimmed;
    const lower = trimmed.toLowerCase();
    for (const [pattern, expr] of EXPRESSION_SYNONYMS) {
      if (pattern.test(lower)) return expr;
    }
  }
  return 'cat';
}

export function buildCompanionCueCacheKey(
  platform: Platform,
  videoKey: string,
  persona: CompanionPersona
): string {
  return `${platform}::${videoKey}::${persona}`;
}

export interface BuildCompanionScriptParams {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration'>;
  persona: CompanionPersona;
  danmakuHighlights: DanmakuHighlight[];
  hotComments: HotCommentItem[];
  transcriptHighlights: TranscriptHighlightWindow[];
  durationSec?: number;
  singleAdHocAtSec?: number;
}

export function buildCompanionScriptMessages(params: BuildCompanionScriptParams): LlmMessage[] {
  const personaCfg = COMPANION_PERSONA_CONFIGS[params.persona] ?? COMPANION_PERSONA_CONFIGS.playful_catgirl;
  const styleDesc = PERSONA_SYSTEM_STYLE[params.persona] ?? PERSONA_SYSTEM_STYLE.playful_catgirl;
  const durationSec = params.durationSec ?? params.video.duration;
  const isAdHoc = typeof params.singleAdHocAtSec === 'number' && Number.isFinite(params.singleAdHocAtSec);

  const systemPrompt = [
    styleDesc,
    '你的任务是根据提供的视频信息、弹幕高能时刻、热门评论或字幕亮点，一次性生成适合语音朗读(TTS)的陪看吐槽台词 JSON 数组。',
    '严格要求：',
    '1. 只输出合法的 JSON 数组，不要任何解释、前后缀或 Markdown 代码块。',
    '2. 每项格式为：{"triggerSec": 数字秒数, "text": "中文口语台词", "expression": "表情", "basis": "来源短标签"}',
    '3. expression 只能是以下 8 个值之一：default, happy, shy, cat, surprised, sleepy, winkR, puff',
    '4. text 必须是自然口语化的中文短句，长度严格控制在 12～36 字之间；禁止使用 emoji、Markdown 符号、括号动作描写（如“(笑)”、“[捂脸]”）。',
    '5. basis 用 2～6 个字简短说明依据（如“弹幕高能”、“热评共鸣”、“字幕亮点”、“剧情接梗”）。',
    isAdHoc
      ? '6. 本次只需生成 1 条立刻播放的即时反应吐槽，triggerSec 使用给定当前时间点。'
      : `6. 生成 ${personaCfg.targetCues} 条左右（不超过 ${personaCfg.maxCues} 条），相邻两条 triggerSec 至少间隔 ${personaCfg.minGapSec} 秒。`,
  ].join('\n');

  const lines: string[] = [
    `平台：${params.video.platform === 'bilibili' ? 'Bilibili' : 'YouTube'}`,
    `标题：${params.video.title}`,
  ];
  if (params.video.author) lines.push(`作者：${params.video.author}`);
  if (durationSec && durationSec > 0) {
    lines.push(`总时长：${formatTimestamp(durationSec)}（约 ${Math.round(durationSec)} 秒）`);
  }

  if (isAdHoc) {
    lines.push(`当前播放时间点：${formatTimestamp(params.singleAdHocAtSec!)}（${Math.round(params.singleAdHocAtSec!)} 秒），请围绕这个时刻或视频主题立刻来一句有趣的反应！`);
  }

  if (params.danmakuHighlights.length > 0) {
    lines.push('\n【B站高能弹幕时刻】');
    for (const h of params.danmakuHighlights) {
      const consensus = h.topPhrases.length > 0
        ? `高频刷屏：${h.topPhrases.map((p) => `“${p.text}”×${p.count}`).join('、')}`
        : `样本：${h.samples.slice(0, 3).join(' / ')}`;
      lines.push(`- ${formatTimestamp(h.timeSec)} (${h.timeSec}s) · ${h.count}条有效弹幕 · ${consensus}`);
    }
  }

  if (params.hotComments.length > 0) {
    lines.push('\n【高赞热评】');
    for (const c of params.hotComments.slice(0, 6)) {
      lines.push(`- [${c.likes}赞] ${c.text}`);
    }
  }

  if (params.transcriptHighlights.length > 0) {
    lines.push('\n【字幕亮点片段】');
    for (const w of params.transcriptHighlights) {
      lines.push(`- ${formatTimestamp(w.timeSec)} (${w.timeSec}s)：${w.snippet}`);
    }
  }

  if (
    params.danmakuHighlights.length === 0 &&
    params.hotComments.length === 0 &&
    params.transcriptHighlights.length === 0
  ) {
    lines.push('\n（暂无弹幕和字幕，请基于视频标题和作者写自然有趣的开场陪看吐槽。）');
  }

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: lines.join('\n') },
  ];
}

function cleanCueSpokenText(raw: string): string {
  let text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]+/g, '')
    // Strip stage directions like (笑), （捂脸）, [叹气], 【喵】
    .replace(/[（(][^）)]{0,12}[）)]/g, '')
    .replace(/[\[【][^\]】]{0,12}[\]】]/g, '')
    // Strip emoji/pictographs so TTS never reads awkward emoji names
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > 42) {
    const cutWindow = text.slice(0, 40);
    const lastPunct = Math.max(
      cutWindow.lastIndexOf('。'),
      cutWindow.lastIndexOf('！'),
      cutWindow.lastIndexOf('？'),
      cutWindow.lastIndexOf('，'),
      cutWindow.lastIndexOf('!')
    );
    if (lastPunct >= 14) {
      text = cutWindow.slice(0, lastPunct + 1).trim();
    } else {
      text = `${cutWindow.slice(0, 36).trim()}…`;
    }
  }
  return text;
}

function extractJsonArrayText(rawText: string): string | null {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : withoutThink;
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  return candidate.slice(start, end + 1);
}

export interface ParseCompanionScriptOptions {
  durationSec?: number;
  minGapSec: number;
  maxCues: number;
  idPrefix?: string;
}

export function parseCompanionScriptResponse(
  rawText: string,
  options: ParseCompanionScriptOptions
): CompanionCue[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const jsonText = extractJsonArrayText(rawText);
  if (!jsonText) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const durationSec =
    typeof options.durationSec === 'number' && Number.isFinite(options.durationSec) && options.durationSec > 0
      ? options.durationSec
      : undefined;
  const minGapSec = Math.max(0, options.minGapSec);
  const maxCues = Math.max(1, options.maxCues);
  const idPrefix = options.idPrefix || 'cue';

  interface RawCue {
    triggerSec: number;
    text: string;
    expression: NekoExpression;
    basis: string;
  }

  const normalized: RawCue[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawTime = typeof obj.triggerSec === 'number' ? obj.triggerSec : Number(obj.triggerSec);
    if (!Number.isFinite(rawTime)) continue;

    const rawLine = typeof obj.text === 'string' ? obj.text : '';
    const text = cleanCueSpokenText(rawLine);
    if (text.length < 4) continue;

    let triggerSec = Math.max(0, Math.round(rawTime));
    if (durationSec !== undefined) {
      const upper = Math.max(8, Math.round(durationSec) - 3);
      triggerSec = Math.max(4, Math.min(upper, triggerSec));
    }

    const expression = mapToValidExpression(obj.expression);
    const basisRaw = typeof obj.basis === 'string' ? obj.basis.replace(/\s+/g, ' ').trim() : '';
    const basis = basisRaw ? basisRaw.slice(0, 12) : '陪看吐槽';

    normalized.push({ triggerSec, text, expression, basis });
  }

  normalized.sort((a, b) => a.triggerSec - b.triggerSec);

  const kept: CompanionCue[] = [];
  for (const item of normalized) {
    if (kept.length >= maxCues) break;
    if (kept.length > 0 && item.triggerSec - kept[kept.length - 1].triggerSec < minGapSec) {
      continue;
    }
    kept.push({
      id: `${idPrefix}_${kept.length}`,
      ...item,
    });
  }

  return kept;
}

export function buildFallbackCompanionCues(params: {
  video: Pick<VideoInfo, 'title' | 'platform'>;
  persona: CompanionPersona;
  danmakuHighlights: DanmakuHighlight[];
  transcriptHighlights: TranscriptHighlightWindow[];
  singleAdHocAtSec?: number;
}): CompanionCue[] {
  const personaCfg = COMPANION_PERSONA_CONFIGS[params.persona] ?? COMPANION_PERSONA_CONFIGS.playful_catgirl;
  const suffix = params.persona === 'playful_catgirl' ? '喵！' : '呀！';

  if (typeof params.singleAdHocAtSec === 'number') {
    const t = Math.max(0, Math.round(params.singleAdHocAtSec));
    return [
      {
        id: `adhoc_${t}`,
        triggerSec: t,
        text: `这一段信息量好足，我正认真盯着画面陪你看呢${suffix}`,
        expression: params.persona === 'gentle_energetic' ? 'happy' : 'winkR',
        basis: '即时互动',
      },
    ];
  }

  const cues: CompanionCue[] = [];
  if (params.danmakuHighlights.length > 0) {
    for (const h of params.danmakuHighlights.slice(0, personaCfg.maxCues)) {
      const top = h.topPhrases[0]?.text;
      const text = top
        ? `哇，满屏都在刷“${top.slice(0, 10)}”，这里绝对超有看点${suffix}`
        : `这里弹幕突然爆了好多条，气氛一下子就起来啦${suffix}`;
      cues.push({
        id: `fb_${cues.length}`,
        triggerSec: h.timeSec,
        text,
        expression: top ? 'surprised' : 'happy',
        basis: '弹幕高能',
      });
    }
    return cues;
  }

  if (params.transcriptHighlights.length > 0) {
    for (const w of params.transcriptHighlights.slice(0, Math.min(4, personaCfg.maxCues))) {
      cues.push({
        id: `fb_${cues.length}`,
        triggerSec: w.timeSec,
        text: `划重点啦，这一段讲的内容还挺有意思的${suffix}`,
        expression: 'cat',
        basis: '字幕亮点',
      });
    }
    return cues;
  }

  const shortTitle = params.video.title.slice(0, 14);
  return [
    {
      id: 'fb_0',
      triggerSec: 8,
      text: `来陪你看《${shortTitle}》啦，遇到高能时刻记得叫我${suffix}`,
      expression: 'happy',
      basis: '开场陪看',
    },
  ];
}
