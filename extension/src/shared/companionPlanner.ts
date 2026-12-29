import {
  buildDanmakuHistogram,
  isDanmakuTooSparseForCompanion,
  isGenericFillerDanmaku,
  sanitizeDanmakuQuote,
  sanitizeVideoDescription,
  selectPeakWindowsFromHistogram,
  selectSubtitleCompanionWindows,
  type DanmakuHighlight,
  type DanmakuHistogram,
  type DanmakuItem,
  type HotCommentItem,
  type TranscriptHighlightWindow,
} from './danmaku';
import {
  isNekoExpression,
  resolveCompanionScheduleBudget,
  type CompanionDensity,
  type CompanionPersona,
  type NekoExpression,
} from './live2dSettings';
import { formatTimestamp } from './timestamps';
import type { LlmMessage, Platform, TranscriptSegment, VideoInfo } from './types';
import type { RecentWatchHistoryItem } from './watchHistory';

export interface CompanionCue {
  id: string;
  triggerSec: number;
  text: string;
  expression: NekoExpression;
  /** Optional punchline expression switched to mid-way through playback */
  secondaryExpression?: NekoExpression;
  basis: string;
  /** True for the dedicated end-of-video wrap-up cue */
  isOutro?: boolean;
}

export const COMPANION_LIVELY_EXPRESSIONS: readonly NekoExpression[] = [
  'surprised',
  'winkR',
  'cat',
  'happy',
  'puff',
  'shy',
  'sleepy',
] as const;

const COMPLEMENTARY_EXPRESSION_MAP: Record<NekoExpression, NekoExpression> = {
  surprised: 'happy',
  puff: 'cat',
  shy: 'winkR',
  sleepy: 'surprised',
  winkR: 'happy',
  cat: 'winkR',
  happy: 'cat',
  default: 'happy',
};

export function getComplementaryExpression(primary: NekoExpression): NekoExpression {
  return COMPLEMENTARY_EXPRESSION_MAP[primary] ?? 'happy';
}

export const BANNED_DANMAKU_META_TERMS: readonly string[] = [
  '大家都在刷',
  '大家都在发',
  '弹幕',
  '满屏',
  '爆屏',
  '刷屏',
  '全在刷',
  '都在刷',
  '都在发',
  '网友',
  '评论区',
  '有人说',
  '热评',
  '观众',
  '高赞',
  '简介里说',
  '简介说',
  '简介里',
  '视频简介',
  '记忆文件',
  '根据我的记忆',
  '根据记忆',
  '历史记录',
  '观看历史',
  '字幕里说',
  '字幕说',
  '根据字幕',
  '字幕显示',
  '字幕写',
  '看字幕',
  '字幕里',
  '字幕中',
  '按字幕',
  '从字幕看',
  '字幕提到',
  '台词里说',
] as const;

/** Extra bare meta words forbidden only in subtitle-context companion remarks (kept separate from system cues). */
export const BANNED_SUBTITLE_ONLY_META_TERMS: readonly string[] = [
  '字幕',
  '台词里',
  '转录',
] as const;

const QUOTED_PHRASE_RE = /[“"「『]([^”"」』]{2,22})[”"」』]/g;
const EMOJI_RE = /\p{Extended_Pictographic}/gu;

export function containsBannedDanmakuMeta(text: string): boolean {
  for (const term of BANNED_DANMAKU_META_TERMS) {
    if (text.includes(term)) return true;
  }
  return false;
}

export function containsBannedSubtitleMeta(text: string): boolean {
  if (containsBannedDanmakuMeta(text)) return true;
  for (const term of BANNED_SUBTITLE_ONLY_META_TERMS) {
    if (text.includes(term)) return true;
  }
  return false;
}

const PERSONA_SYSTEM_STYLE: Record<CompanionPersona, string> = {
  playful_catgirl:
    '你就是坐在屏幕前一起看视频的俏皮猫娘本人。你不是旁白、不是主持人、不是总结者，你就是正在发实时短句吐槽的观众之一！说话像脱口而出的第一人称反应，短促、机灵、带梗，偶尔轻带一声“喵”或“诶”。',
  gentle_energetic:
    '你就是坐在屏幕前一起看视频的温柔元气小伙伴本人。用第一人称说出真情实感的实时短句反应，温暖轻快、自然共鸣，不要旁观总结或夸张喊叫。',
  high_freq_danmaku:
    '你就是坐在屏幕前一起嗨的高能冲浪搭子本人。用第一人称直接接梗吐槽、反应飞快、短促带感，像画面一动就脱口而出的神短句。',
};

const EXPRESSION_SYNONYMS: Array<[RegExp, NekoExpression]> = [
  [/excited|joy|laugh|smile|cheer|glad|happy|开心|高兴|大笑|元气/, 'happy'],
  [/shock|wow|amazed|omg|surprise|震惊|惊讶|离谱|哇/, 'surprised'],
  [/playful|smug|wink|teas(?:e|ing)|狡黠|得意|眨眼|坏笑|调侃/, 'winkR'],
  [/amus(?:ed|ing)|funny|hilarious|cute|neko|cat|smirk|猫|卖萌|吐槽|俏皮|好笑|乐/, 'cat'],
  [/thinking|curious|ponder|wonder|hmm|思考|好奇|疑惑|琢磨/, 'shy'],
  [/angry|pout|tsundere|grumpy|annoyed|鼓腮|生气|气鼓鼓|傲娇|哼/, 'puff'],
  [/blush|embarrassed|bashful|害羞|脸红|不好意思/, 'shy'],
  [/tired|bored|sleep|yawn|困|无聊|犯困|哈欠/, 'sleepy'],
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

export function enforceExpressionDiversity<
  T extends { expression: NekoExpression; secondaryExpression?: NekoExpression },
>(cues: T[]): T[] {
  if (cues.length === 0) return cues;
  const usage = new Map<NekoExpression, number>();
  for (const expr of COMPANION_LIVELY_EXPRESSIONS) {
    usage.set(expr, 0);
  }

  let prevExpr: NekoExpression | null = null;
  return cues.map((cue, idx) => {
    const nextOriginal = idx + 1 < cues.length ? cues[idx + 1].expression : null;
    let chosen: NekoExpression = cue.expression;

    if (chosen === 'default' || chosen === prevExpr) {
      const candidates = COMPANION_LIVELY_EXPRESSIONS.filter((e) => e !== prevExpr);
      candidates.sort((a, b) => {
        const nextPenaltyA = nextOriginal && a === nextOriginal ? 1 : 0;
        const nextPenaltyB = nextOriginal && b === nextOriginal ? 1 : 0;
        if (nextPenaltyA !== nextPenaltyB) return nextPenaltyA - nextPenaltyB;
        return (usage.get(a) ?? 0) - (usage.get(b) ?? 0);
      });
      chosen = candidates[0] ?? 'cat';
    }

    usage.set(chosen, (usage.get(chosen) ?? 0) + 1);
    prevExpr = chosen;

    if (cue.secondaryExpression !== undefined) {
      const sec =
        cue.secondaryExpression === 'default' || cue.secondaryExpression === chosen
          ? getComplementaryExpression(chosen)
          : cue.secondaryExpression;
      return { ...cue, expression: chosen, secondaryExpression: sec };
    }
    return { ...cue, expression: chosen };
  });
}

export function buildCompanionCueCacheKey(
  platform: Platform,
  videoKey: string,
  persona: CompanionPersona,
  density: CompanionDensity = 'dense'
): string {
  return `${platform}::v4::${videoKey}::${persona}::${density}`;
}

export function computeOutroTriggerSec(durationSec?: number, lastMidTriggerSec?: number): number {
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
    const offset = durationSec <= 20 ? 1.0 : 1.5;
    return Math.max(0, Number((durationSec - offset).toFixed(2)));
  }
  return Math.max(30, Math.round((lastMidTriggerSec ?? 15) + 15));
}

export interface BuildCompanionScriptParams {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration' | 'description'>;
  persona: CompanionPersona;
  density?: CompanionDensity;
  description?: string;
  danmakuHighlights: DanmakuHighlight[];
  hotComments: HotCommentItem[];
  transcriptHighlights: TranscriptHighlightWindow[];
  companionMemory?: string;
  recentWatchHistory?: RecentWatchHistoryItem[];
  durationSec?: number;
  singleAdHocAtSec?: number;
}

function getHighlightVerbatimLines(h: DanmakuHighlight): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: string) => {
    const clean = sanitizeDanmakuQuote(raw ?? '');
    if (clean.length < 2 || clean.length > 26) return;
    if (containsBannedDanmakuMeta(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  if (Array.isArray(h.topLines)) {
    for (const line of h.topLines) push(line);
  }
  for (const p of h.topPhrases) {
    if (!isGenericFillerDanmaku(p.text)) push(p.text);
  }
  for (const s of h.samples) {
    if (!isGenericFillerDanmaku(s)) push(s);
  }
  for (const p of h.topPhrases) push(p.text);
  for (const s of h.samples) push(s);

  return out.slice(0, 5);
}

export function pickBestDanmakuQuote(h: DanmakuHighlight): string | null {
  const lines = getHighlightVerbatimLines(h);
  if (lines.length === 0) return null;
  const substantive = lines.find((line) => !isGenericFillerDanmaku(line));
  return substantive ?? lines[0];
}

function trimToViewerLength(input: string, maxLen = 22): string {
  const text = input.trim();
  if (text.length <= maxLen) return text;
  const cutWindow = text.slice(0, maxLen);
  const lastPunct = Math.max(
    cutWindow.lastIndexOf('！'),
    cutWindow.lastIndexOf('？'),
    cutWindow.lastIndexOf('。'),
    cutWindow.lastIndexOf('，'),
    cutWindow.lastIndexOf('!'),
    cutWindow.lastIndexOf('?')
  );
  if (lastPunct >= 6) {
    return cutWindow.slice(0, lastPunct + 1).trim();
  }
  return cutWindow.trim();
}

const CLEAN_DIRECT_REACTIONS = [
  '这波操作太秀了！',
  '好家伙直接看呆了！',
  '笑到我根本停不下来！',
  '这段氛围太绝啦！',
  '哇哦信息量好足！',
];

function buildViewerVoiceLine(
  quote: string,
  index: number,
  persona: CompanionPersona = 'playful_catgirl'
): string {
  const cleanQuote = quote
    .replace(/[“”"「」『』]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanQuote || containsBannedDanmakuMeta(cleanQuote)) {
    const fallback = CLEAN_DIRECT_REACTIONS[index % CLEAN_DIRECT_REACTIONS.length];
    return persona === 'playful_catgirl' && fallback.length <= 20
      ? `${fallback.slice(0, -1)}喵！`
      : fallback;
  }

  const shortQuote = cleanQuote.length > 14 ? cleanQuote.slice(0, 14) : cleanQuote;
  const suffix = persona === 'playful_catgirl' ? '喵！' : '！';
  const core = shortQuote.replace(/[！!？?。.,，]+$/g, '');
  const templates = [
    `${core}${suffix}`,
    `哇，${core}！`,
    `笑死，${core}！`,
    `诶！${core}${suffix}`,
    `${core}，太绝了！`,
  ];
  return trimToViewerLength(templates[index % templates.length]);
}

const OUTRO_FALLBACK_LINES_BY_PERSONA: Record<CompanionPersona, readonly string[]> = {
  playful_catgirl: [
    '看完啦，这期后劲真足，好想再刷一遍喵！',
    '哇哦圆满看完啦，信息量满满好满足喵！',
    '不知不觉就看完了，这期节奏真带感喵！',
  ],
  gentle_energetic: [
    '看完心里暖暖的，这期收获真的挺不错呀！',
    '不知不觉就到片尾啦，感觉看得特别舒服呀！',
    '这期收尾好有余韵呀，值得好好回味一下！',
  ],
  high_freq_danmaku: [
    '神作看完！这期从头爽到尾太值啦！',
    '哇塞不知不觉刷完啦，全程无尿点！',
    '这波结尾收得太稳了，看得真过瘾！',
  ],
};

function buildSafeOutroFallbackLine(
  title: string,
  persona: CompanionPersona,
  index = 0
): string {
  const pool =
    OUTRO_FALLBACK_LINES_BY_PERSONA[persona] ?? OUTRO_FALLBACK_LINES_BY_PERSONA.playful_catgirl;
  const cleanTitle = (title || '')
    .replace(/[“”"「」『』《》]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const shortTitle = cleanTitle.slice(0, 6);
  if (shortTitle.length >= 2 && !containsBannedSubtitleMeta(shortTitle) && index === 0) {
    const tail = persona === 'playful_catgirl' ? '喵！' : '呀！';
    const candidate = trimToViewerLength(`看完《${shortTitle}》啦，真有意思${tail}`, 26);
    if (candidate.length >= 8 && !containsBannedSubtitleMeta(candidate)) {
      return candidate;
    }
  }
  return pool[Math.abs(index) % pool.length];
}

/**
 * Ensures every spoken line is a concise first-person direct reaction
 * (4–22 chars mid-video, 8–26 chars for outro) with zero banned meta-commentary words.
 */
export function sanitizeSpokenViewerLine(
  raw: string,
  options?: {
    fallbackQuote?: string | null;
    persona?: CompanionPersona;
    index?: number;
    isSubtitleContext?: boolean;
    maxLen?: number;
    minLen?: number;
    isOutro?: boolean;
    videoTitle?: string;
  }
): string {
  const persona = options?.persona ?? 'playful_catgirl';
  const index = options?.index ?? 0;
  const isSubtitleContext = Boolean(options?.isSubtitleContext);
  const isOutro = Boolean(options?.isOutro);
  const maxLen = Math.max(8, options?.maxLen ?? (isOutro ? 26 : 22));
  const minLen = Math.max(2, Math.min(maxLen, options?.minLen ?? (isOutro ? 8 : 4)));
  const hasMeta = (s: string) =>
    isSubtitleContext ? containsBannedSubtitleMeta(s) : containsBannedDanmakuMeta(s);

  let text = (raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]+/g, '')
    .replace(/[（(][^）)]{0,12}[）)]/g, '')
    .replace(/[\[【][^\]】]{0,12}[\]】]/g, '')
    .replace(EMOJI_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (hasMeta(text)) {
    // Prefer extracting an inner quoted phrase if clean (mid-video only)
    if (!isOutro) {
      QUOTED_PHRASE_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = QUOTED_PHRASE_RE.exec(text)) !== null) {
        const inner = (m[1] || '').trim();
        if (inner.length >= 2 && !hasMeta(inner)) {
          return trimToViewerLength(buildViewerVoiceLine(inner, index, persona), maxLen);
        }
      }
    }

    // Drop meta clauses and scrub any remaining banned tokens
    const clauses = text
      .split(/[，,。！!？?；;——-]+/)
      .map((c) => c.trim())
      .filter((c) => c.length > 0 && !hasMeta(c));

    if (clauses.length > 0) {
      text = clauses.join('，').replace(/[“”"「」『』]+/g, '').trim();
    } else {
      for (const term of BANNED_DANMAKU_META_TERMS) {
        text = text.split(term).join('');
      }
      if (isSubtitleContext) {
        for (const term of BANNED_SUBTITLE_ONLY_META_TERMS) {
          text = text.split(term).join('');
        }
      }
      text = text.replace(/^[，,。、：\s]+|[，,。、：\s]+$/g, '').trim();
    }
  }

  text = text.replace(/[“”"「」『』]+/g, '').trim();
  text = trimToViewerLength(text, maxLen);

  if (text.length < minLen || hasMeta(text)) {
    if (isOutro) {
      return buildSafeOutroFallbackLine(options?.videoTitle ?? '', persona, index);
    }
    const safeFallback =
      options?.fallbackQuote &&
      options.fallbackQuote.trim().length >= 2 &&
      !hasMeta(options.fallbackQuote)
        ? options.fallbackQuote
        : '';
    return trimToViewerLength(buildViewerVoiceLine(safeFallback, index, persona), maxLen);
  }
  return text;
}

export function buildFallbackOutroCue(params: {
  video: Pick<VideoInfo, 'title' | 'platform' | 'author' | 'description'>;
  persona: CompanionPersona;
  durationSec?: number;
  lastMidTriggerSec?: number;
  prevExpression?: NekoExpression;
  isSubtitleContext?: boolean;
}): CompanionCue {
  const triggerSec = computeOutroTriggerSec(params.durationSec, params.lastMidTriggerSec);
  const candidates: NekoExpression[] = ['happy', 'cat', 'winkR', 'shy', 'surprised'];
  const expression =
    candidates.find((e) => e !== params.prevExpression) ?? 'happy';
  const secondaryExpression = getComplementaryExpression(expression);
  const rawLine = buildSafeOutroFallbackLine(params.video.title, params.persona, 0);
  const text = sanitizeSpokenViewerLine(rawLine, {
    persona: params.persona,
    isOutro: true,
    isSubtitleContext: params.isSubtitleContext,
    videoTitle: params.video.title,
    minLen: 8,
    maxLen: 26,
  });
  return {
    id: 'outro_0',
    triggerSec,
    text,
    expression,
    secondaryExpression,
    basis: '看完全片',
    isOutro: true,
  };
}

export function ensureOutroCue(
  cues: CompanionCue[],
  params: {
    video: Pick<VideoInfo, 'title' | 'platform' | 'author' | 'description'>;
    persona: CompanionPersona;
    durationSec?: number;
    isSubtitleContext?: boolean;
  }
): CompanionCue[] {
  const midCues = cues.filter((c) => !c.isOutro);
  const lastMidTriggerSec =
    midCues.length > 0 ? midCues[midCues.length - 1].triggerSec : undefined;
  const outroTriggerSec = computeOutroTriggerSec(params.durationSec, lastMidTriggerSec);
  const existingOutros = cues.filter((c) => c.isOutro);

  let outroCue: CompanionCue;
  if (existingOutros.length > 0) {
    const picked = existingOutros[existingOutros.length - 1];
    const text = sanitizeSpokenViewerLine(picked.text, {
      persona: params.persona,
      isOutro: true,
      isSubtitleContext: params.isSubtitleContext,
      videoTitle: params.video.title,
      minLen: 8,
      maxLen: 26,
    });
    const expression = picked.expression === 'default' ? 'happy' : picked.expression;
    const secondaryExpression =
      picked.secondaryExpression &&
      picked.secondaryExpression !== 'default' &&
      picked.secondaryExpression !== expression
        ? picked.secondaryExpression
        : getComplementaryExpression(expression);
    outroCue = {
      ...picked,
      id: picked.id || 'outro_0',
      triggerSec: outroTriggerSec,
      text,
      expression,
      secondaryExpression,
      basis: sanitizeBasisLabel(picked.basis || '看完全片', params.isSubtitleContext) || '看完全片',
      isOutro: true,
    };
  } else {
    const prevExpr = midCues.length > 0 ? midCues[midCues.length - 1].expression : undefined;
    outroCue = buildFallbackOutroCue({
      video: params.video,
      persona: params.persona,
      durationSec: params.durationSec,
      lastMidTriggerSec,
      prevExpression: prevExpr,
      isSubtitleContext: params.isSubtitleContext,
    });
  }

  return enforceExpressionDiversity([...midCues, outroCue]);
}

function appendEnrichedContextLines(
  lines: string[],
  params: {
    description?: string;
    hotComments?: HotCommentItem[];
    companionMemory?: string;
    recentWatchHistory?: RecentWatchHistoryItem[];
    isSubtitleContext?: boolean;
  }
): void {
  const hasMeta = (s: string) =>
    params.isSubtitleContext ? containsBannedSubtitleMeta(s) : containsBannedDanmakuMeta(s);

  const desc = sanitizeVideoDescription(params.description, 480);
  if (desc) {
    lines.push('\n【视频简介（仅供理解背景，严禁提及来源或说“简介里说”）】');
    lines.push(desc);
  }

  if (params.hotComments && params.hotComments.length > 0) {
    const filtered = params.hotComments
      .slice(0, 10)
      .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0 && !hasMeta(c.text));
    if (filtered.length > 0) {
      lines.push('\n【高赞内容灵感（仅供理解梗与角度，严禁提及来源词如“评论区/高赞/热评/网友”）】');
      for (const c of filtered) {
        const likePart = c.likes > 0 ? `[赞${c.likes}] ` : '';
        lines.push(`- ${likePart}${c.text}`);
      }
    }
  }

  const mem = (params.companionMemory ?? '').trim();
  const recent = (params.recentWatchHistory ?? []).slice(0, 5);
  if (mem || recent.length > 0) {
    lines.push(
      '\n【长期偏好与近期观看背景（仅供微妙自然地贴合口味，最多自然呼应 1～2 处，严禁出现“根据记忆/记忆文件/看你历史记录”等机械表达）】'
    );
    if (mem) {
      lines.push(mem.slice(0, 900));
    }
    if (recent.length > 0) {
      lines.push('近期观看过：');
      for (const item of recent) {
        const authorPart = item.author ? ` - ${item.author}` : '';
        lines.push(`- 《${item.title}》${authorPart}`);
      }
    }
  }
}

function sanitizeBasisLabel(raw: string, isSubtitleContext = false): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const hasMeta = isSubtitleContext
    ? containsBannedSubtitleMeta(clean)
    : containsBannedDanmakuMeta(clean);
  if (!clean || hasMeta) return isSubtitleContext ? '内容亮点' : '高能瞬间';
  return clean.slice(0, 8);
}

export function buildCompanionScriptMessages(params: BuildCompanionScriptParams): LlmMessage[] {
  const density: CompanionDensity = params.density ?? 'dense';
  const effDuration = params.durationSec ?? params.video.duration;
  const budget = resolveCompanionScheduleBudget({
    density,
    persona: params.persona,
    durationSec: effDuration,
  });
  const styleDesc = PERSONA_SYSTEM_STYLE[params.persona] ?? PERSONA_SYSTEM_STYLE.playful_catgirl;
  const isAdHoc =
    typeof params.singleAdHocAtSec === 'number' && Number.isFinite(params.singleAdHocAtSec);
  const hasDanmaku = params.danmakuHighlights.length > 0;

  const outroSec = computeOutroTriggerSec(effDuration);
  const rules: string[] = [
    styleDesc,
    '你的任务是根据视频信息、简介、高能峰值时间窗与灵感线索，一次性生成适合语音朗读(TTS)的第一人称实时反应短句 JSON 数组。',
    '严格要求：',
    '1. 只输出合法的 JSON 数组，不要任何解释、前后缀或 Markdown 代码块。',
    '2. 每项格式为：{"triggerSec": 数字秒数, "text": "第一人称短句", "expression": "主表情", "secondaryExpression": "后半句切换表情", "basis": "2-4字标签"}（结尾收尾台词额外带 "isOutro": true）。',
    '3. expression 与 secondaryExpression 只能从以下生动表情中挑选：happy, surprised, winkR, cat, puff, shy, sleepy（尽量不要用 default）。相邻两条台词的 expression 绝对不能重复，secondaryExpression 需与 expression 不同。',
    '4. 【像实时短句一样直接脱口而出】每条普通台词 text 严格控制在 4～22 个中文字之间；结尾收尾台词（isOutro: true）控制在 8～26 个中文字之间；禁止使用 emoji、Markdown 符号、括号动作描写（如“(笑)”、“[捂脸]”）。',
    '5. 【绝对禁词——零容忍】你不是旁白也不是总结者，严禁提及任何来源或评价其他观看者！台词中绝对禁止出现以下任何词语：弹幕、满屏、爆屏、刷屏、大家都在刷、大家都在发、全在刷、都在刷、都在发、网友、评论区、高赞、有人说、热评、观众、简介里说、视频简介、字幕里说、根据记忆、记忆文件、历史记录。不要用引号转述别人说的话，直接由你本人说出！',
    '6. basis 用 2～4 个字简短标记来源（如“高能瞬间”、“名场面”、“剧情亮点”、“即时互动”、“看完全片”）。',
    isAdHoc
      ? '7. 本次只需生成 1 条立刻播放的第一人称即时反应，triggerSec 使用给定当前时间点。'
      : `7. 生成 ${budget.targetCues} 条左右中段反应（不超过 ${budget.maxCues} 条），优先落在给定高能峰值窗口的起始时间点（leading edge），相邻两条 triggerSec 至少间隔 ${budget.minGapSec} 秒（极端高能峰值可放宽到 ${budget.extremeSpikeMinGapSec} 秒）。`,
  ];

  if (hasDanmaku) {
    rules.push(
      '8. 【直接化身本人声线】请自然吸收下方高能时间窗里的爆梗与情绪，用你自己的第一人称语气直接喊出来、接住梗或吐槽画面本身（例如：`前方高能预警！`、`这也太离谱了吧喵！`、`笑到我头都掉了！`、`这波操作真的秀翻了！`）。绝对不要写“大家都在刷xxx”或“xxx这句太真实了”！'
    );
  }
  if (!isAdHoc) {
    rules.push(
      `9. 【必含片尾收尾感言】除中段反应外，必须在 JSON 数组最后额外追加 1 条结尾收尾台词：{"triggerSec": ${outroSec}, "text": "8-26字刚一起看完整个视频的真实余韵/收获/吐槽", "expression": "生动表情", "secondaryExpression": "切换表情", "basis": "看完全片", "isOutro": true}。要有刚陪用户看完最后一秒的真情实感，严禁任何元评价禁词。`
    );
  }

  const lines: string[] = [
    `平台：${params.video.platform === 'bilibili' ? 'Bilibili' : 'YouTube'}`,
    `标题：${params.video.title}`,
  ];
  if (params.video.author) lines.push(`作者：${params.video.author}`);
  if (effDuration && effDuration > 0) {
    lines.push(`总时长：${formatTimestamp(effDuration)}（约 ${Math.round(effDuration)} 秒）`);
  }

  if (isAdHoc) {
    lines.push(
      `当前播放时间点：${formatTimestamp(params.singleAdHocAtSec!)}（${Math.round(params.singleAdHocAtSec!)} 秒），请围绕这个时刻立刻来一句 4～22 字的第一人称短句反应！`
    );
  }

  if (params.danmakuHighlights.length > 0) {
    lines.push('\n【高能峰值时间窗（请按起始秒数直接以第一人称发声）】');
    for (const h of params.danmakuHighlights) {
      const leadSec = h.leadingEdgeSec ?? h.timeSec;
      const verbatim = getHighlightVerbatimLines(h);
      const verbatimPart =
        verbatim.length > 0
          ? `高频短句参考：${verbatim.map((q) => `“${q}”`).join(' / ')}`
          : '';
      const consensusPart = h.topPhrases
        .filter((p) => !containsBannedDanmakuMeta(p.text))
        .map((p) => `“${p.text}”×${p.count}`)
        .join('、');
      const details = [verbatimPart, consensusPart ? `集中词：${consensusPart}` : '']
        .filter(Boolean)
        .join(' · ');
      const spikeLabel = (h.spikeRatio ?? 1).toFixed(1);
      lines.push(
        `- 起始 ${formatTimestamp(leadSec)} (${leadSec}s, 窗 ${h.bucketStartSec}-${h.bucketEndSec}s) · 热度 ${h.count}条 / 峰值比 ${spikeLabel}x / 密度分 ${h.score.toFixed(1)}${details ? ` · ${details}` : ''}`
      );
    }
  }

  appendEnrichedContextLines(lines, {
    description: params.description ?? params.video.description,
    hotComments: params.hotComments,
    companionMemory: params.companionMemory,
    recentWatchHistory: params.recentWatchHistory,
    isSubtitleContext: false,
  });

  if (params.transcriptHighlights.length > 0) {
    lines.push('\n【内容亮点片段】');
    for (const w of params.transcriptHighlights) {
      lines.push(`- ${formatTimestamp(w.timeSec)} (${w.timeSec}s)：${w.snippet}`);
    }
  }

  if (
    params.danmakuHighlights.length === 0 &&
    params.hotComments.length === 0 &&
    params.transcriptHighlights.length === 0
  ) {
    lines.push('\n（暂无峰值参考，请基于视频标题、简介与作者写自然有趣的第一人称开场与片尾反应。）');
  }

  return [
    { role: 'system', content: rules.join('\n') },
    { role: 'user', content: lines.join('\n') },
  ];
}

export interface BuildSubtitleCompanionScriptParams {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration' | 'description'>;
  persona: CompanionPersona;
  density?: CompanionDensity;
  description?: string;
  subtitleWindows: TranscriptHighlightWindow[];
  hotComments?: HotCommentItem[];
  companionMemory?: string;
  recentWatchHistory?: RecentWatchHistoryItem[];
  durationSec?: number;
}

/**
 * Dedicated LLM prompt for time-anchored first-person companion remarks derived
 * from timestamped subtitles when danmaku are empty/sparse or on YouTube videos.
 */
export function buildSubtitleCompanionScriptMessages(
  params: BuildSubtitleCompanionScriptParams
): LlmMessage[] {
  const density: CompanionDensity = params.density ?? 'dense';
  const effDuration = params.durationSec ?? params.video.duration;
  const outroSec = computeOutroTriggerSec(effDuration);
  const budget = resolveCompanionScheduleBudget({
    density,
    persona: params.persona,
    durationSec: effDuration,
  });
  const styleDesc = PERSONA_SYSTEM_STYLE[params.persona] ?? PERSONA_SYSTEM_STYLE.playful_catgirl;

  const rules: string[] = [
    styleDesc,
    '你正在和用户一起看视频，请根据下面按时间窗切分好的带时间戳台词上下文、简介与灵感线索，提前规划适合语音朗读(TTS)的简短第一人称实时陪看吐槽与反应，直接输出 JSON 数组。',
    '严格要求：',
    '1. 只输出合法的 JSON 数组，不要任何解释、前后缀或 Markdown 代码块。',
    '2. 每项格式为：{"timeSec": 数字秒数, "text": "第一人称短句吐槽/反应", "emotion": "excited|surprised|amused|thinking|happy|teasing", "secondaryExpression": "后半句切换表情", "basis": "2-4字标签"}（结尾收尾台词额外带 "isOutro": true）。',
    '3. emotion 必须从 excited, surprised, amused, thinking, happy, teasing 中选择并富于变化，相邻两条绝不能重复；secondaryExpression 可用 happy, surprised, winkR, cat, puff, shy, sleepy 且与主情绪不同。',
    '4. 【精准卡点】timeSec 必须落在对应台词说完的瞬间或起句后 1～2 秒（紧贴每个候选时间窗给出的推荐触发秒数），确保像刚听到对方那句话就脱口而出反应。若提供了开场时间窗，请务必包含一条 <= 45 秒的开场反应。',
    '5. 每条普通 text 必须是生动自然的中文第一人称短句，严格控制在 4～22 个字之间；结尾收尾台词（isOutro: true）控制在 8～26 个字之间；严禁 emoji、Markdown 符号或括号动作描写（如“(笑)”）。',
    '6. 【绝对禁词——零容忍】严禁提及任何元信息或来源词！台词中绝对禁止出现：弹幕、字幕、字幕里说、根据字幕、字幕显示、网友、评论区、高赞、有人说、热评、观众、简介里说、视频简介、满屏、刷屏、爆屏、大家都在刷、大家都在发、都在刷、都在发、台词里、转录、根据记忆、记忆文件、历史记录。直接对内容本身发出反应！',
    `7. 生成 ${budget.targetCues} 条左右中段反应（不超过 ${budget.maxCues} 条），相邻两条 timeSec 至少间隔 ${budget.minGapSec} 秒。`,
    '8. basis 用 2～4 个字简短标记时刻类型（如“金句吐槽”、“反转瞬间”、“大胆发言”、“扎心共鸣”、“重点来了”、“看完全片”）。',
    `9. 【必含片尾收尾感言】除中段反应外，必须在 JSON 数组最后额外追加 1 条结尾收尾台词：{"timeSec": ${outroSec}, "text": "8-26字刚一起看完整个视频的真实余韵/收获/吐槽", "emotion": "happy", "secondaryExpression": "cat", "basis": "看完全片", "isOutro": true}。要有刚陪用户看完最后一秒的真情实感，严禁任何元评价禁词。`,
  ];

  const lines: string[] = [
    `平台：${params.video.platform === 'bilibili' ? 'Bilibili' : 'YouTube'}`,
    `标题：${params.video.title}`,
  ];
  if (params.video.author) lines.push(`作者：${params.video.author}`);
  if (effDuration && effDuration > 0) {
    lines.push(`总时长：${formatTimestamp(effDuration)}（约 ${Math.round(effDuration)} 秒）`);
  }
  lines.push('\n【候选时间窗与带时间戳内容（请按推荐秒数卡点接话，禁止提及来源）】');
  params.subtitleWindows.forEach((w, i) => {
    const startSec = w.startSec ?? w.timeSec;
    const endSec = w.endSec ?? w.timeSec;
    const reactionSec = w.reactionSec ?? w.timeSec;
    lines.push(
      `窗 ${i + 1} · 范围 ${formatTimestamp(startSec)}-${formatTimestamp(endSec)} · 推荐触发 ${formatTimestamp(reactionSec)} (${reactionSec}s)`
    );
    if (w.timestampedLines && w.timestampedLines.length > 0) {
      for (const tl of w.timestampedLines) {
        lines.push(`  ${tl}`);
      }
    } else {
      lines.push(`  [${formatTimestamp(startSec)}] ${w.snippet}`);
    }
  });

  appendEnrichedContextLines(lines, {
    description: params.description ?? params.video.description,
    hotComments: params.hotComments,
    companionMemory: params.companionMemory,
    recentWatchHistory: params.recentWatchHistory,
    isSubtitleContext: true,
  });

  return [
    { role: 'system', content: rules.join('\n') },
    { role: 'user', content: lines.join('\n') },
  ];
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
  extremeSpikeMinGapSec?: number;
  maxCues: number;
  persona?: CompanionPersona;
  referenceHighlights?: DanmakuHighlight[];
  idPrefix?: string;
  isSubtitleContext?: boolean;
  videoTitle?: string;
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
    typeof options.durationSec === 'number' &&
    Number.isFinite(options.durationSec) &&
    options.durationSec > 0
      ? options.durationSec
      : undefined;
  const minGapSec = Math.max(0, options.minGapSec);
  const maxCues = Math.max(1, options.maxCues);
  const idPrefix = options.idPrefix || 'cue';
  const persona: CompanionPersona = options.persona ?? 'playful_catgirl';
  const refHighlights = options.referenceHighlights ?? [];
  const isSubtitleContext = Boolean(options.isSubtitleContext);

  const nearestHighlight = (sec: number): DanmakuHighlight | null => {
    let best: DanmakuHighlight | null = null;
    let bestDist = Infinity;
    for (const h of refHighlights) {
      const lead = h.leadingEdgeSec ?? h.timeSec;
      const d = Math.abs(lead - sec);
      if (d < bestDist) {
        bestDist = d;
        best = h;
      }
    }
    return best;
  };

  interface RawCue {
    triggerSec: number;
    text: string;
    expression: NekoExpression;
    secondaryExpression?: NekoExpression;
    basis: string;
    isOutro?: boolean;
  }

  const normalizedMid: RawCue[] = [];
  let parsedOutro: RawCue | null = null;
  let parseIdx = 0;
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const isOutro = Boolean(obj.isOutro);
    const rawVal = obj.triggerSec ?? obj.timeSec;
    const rawTime = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (!isOutro && !Number.isFinite(rawTime)) continue;

    const rawLine = typeof obj.text === 'string' ? obj.text : '';
    const preLen = rawLine.trim().length;
    if (preLen < 4) continue;

    if (isOutro) {
      const text = sanitizeSpokenViewerLine(rawLine, {
        persona,
        index: parseIdx++,
        isSubtitleContext,
        isOutro: true,
        minLen: 8,
        maxLen: 26,
        videoTitle: options.videoTitle,
      });
      if (text.length < 8) continue;

      const expression = mapToValidExpression(obj.expression ?? obj.emotion);
      const hasSecondary =
        obj.secondaryExpression !== undefined &&
        obj.secondaryExpression !== null &&
        String(obj.secondaryExpression).trim() !== '';
      const secondaryExpression = hasSecondary
        ? mapToValidExpression(obj.secondaryExpression)
        : undefined;
      const basisRaw = typeof obj.basis === 'string' ? obj.basis : '';
      const basis = sanitizeBasisLabel(basisRaw || '看完全片', isSubtitleContext) || '看完全片';
      parsedOutro = {
        triggerSec: computeOutroTriggerSec(durationSec),
        text,
        expression,
        ...(secondaryExpression ? { secondaryExpression } : {}),
        basis,
        isOutro: true,
      };
      continue;
    }

    let triggerSec = Math.max(0, Math.round(rawTime));
    if (durationSec !== undefined) {
      const outroFloor = computeOutroTriggerSec(durationSec);
      const upper = Math.max(4, Math.min(Math.round(durationSec) - 3, Math.floor(outroFloor - 1)));
      if (durationSec > 8) {
        triggerSec = Math.max(4, Math.min(upper, triggerSec));
      } else {
        triggerSec = Math.max(0, Math.min(Math.max(0, Math.floor(outroFloor - 1)), triggerSec));
      }
    }

    const near = nearestHighlight(triggerSec);
    const fallbackQuote = near ? pickBestDanmakuQuote(near) : null;
    const text = sanitizeSpokenViewerLine(rawLine, {
      fallbackQuote,
      persona,
      index: parseIdx++,
      isSubtitleContext,
    });
    if (text.length < 4) continue;

    const expression = mapToValidExpression(obj.expression ?? obj.emotion);
    const hasSecondary =
      obj.secondaryExpression !== undefined &&
      obj.secondaryExpression !== null &&
      String(obj.secondaryExpression).trim() !== '';
    const secondaryExpression = hasSecondary
      ? mapToValidExpression(obj.secondaryExpression)
      : undefined;
    const basisRaw = typeof obj.basis === 'string' ? obj.basis : '';
    const basis = sanitizeBasisLabel(basisRaw, isSubtitleContext);

    normalizedMid.push({
      triggerSec,
      text,
      expression,
      ...(secondaryExpression ? { secondaryExpression } : {}),
      basis,
    });
  }

  normalizedMid.sort((a, b) => a.triggerSec - b.triggerSec);

  const isNearExtremeSpike = (sec: number) =>
    refHighlights.some(
      (h) =>
        Math.abs((h.leadingEdgeSec ?? h.timeSec) - sec) <= 12 &&
        (h.spikeRatio ?? 1) >= 2.8 &&
        h.count >= 8
    );

  const kept: CompanionCue[] = [];
  for (const item of normalizedMid) {
    if (kept.length >= maxCues) break;
    if (kept.length > 0) {
      const prev = kept[kept.length - 1];
      const reqGap =
        options.extremeSpikeMinGapSec !== undefined &&
        options.extremeSpikeMinGapSec < minGapSec &&
        (isNearExtremeSpike(item.triggerSec) || isNearExtremeSpike(prev.triggerSec))
          ? Math.max(0, options.extremeSpikeMinGapSec)
          : minGapSec;
      if (item.triggerSec - prev.triggerSec < reqGap) {
        continue;
      }
    }
    kept.push({
      id: `${idPrefix}_${kept.length}`,
      ...item,
    });
  }

  if (parsedOutro) {
    const lastMidSec = kept.length > 0 ? kept[kept.length - 1].triggerSec : undefined;
    kept.push({
      id: `${idPrefix}_outro`,
      ...parsedOutro,
      triggerSec: computeOutroTriggerSec(durationSec, lastMidSec),
      isOutro: true,
    });
  }

  return enforceExpressionDiversity(kept);
}

function buildSubtitleFallbackLine(
  w: TranscriptHighlightWindow,
  index: number,
  persona: CompanionPersona
): { text: string; basis: string } {
  const tail = persona === 'playful_catgirl' ? '喵！' : '呀！';
  const s = w.snippet;
  const rxSec = w.reactionSec ?? w.timeSec;
  if (index === 0 && rxSec <= 45) {
    return { text: `开头这波切入真带感${tail}`, basis: '开场反应' };
  }
  if (/反转|竟然|居然|没想到|原来|离谱|离大谱|翻车/.test(s)) {
    return { text: '哇哦，这个转折太出人意料啦！', basis: '反转瞬间' };
  }
  if (/哈哈|笑死|好笑|吐槽|尴尬/.test(s)) {
    return { text: `噗，这句太有画面感了${tail}`, basis: '金句吐槽' };
  }
  if (/[?？]|为什么|怎么会|难道/.test(s)) {
    return { text: '诶？这个问题还真值得琢磨！', basis: '好奇追问' };
  }
  if (/\d+|暴涨|暴跌|绝对|肯定|一定/.test(s)) {
    return { text: `哇，这判断也太大胆了吧${tail}`, basis: '大胆发言' };
  }
  if (/关键|核心|千万|记住|重点/.test(s)) {
    return { text: '敲黑板，这句得记小本本上！', basis: '重点来了' };
  }
  const rotating = [
    { text: '讲得太实在了，一下就听懂了！', basis: '扎心共鸣' },
    { text: `哦豁，这段信息量好足${tail}`, basis: '内容亮点' },
    { text: '听得我频频点头，有点东西！', basis: '金句吐槽' },
    { text: `这思路蛮有意思，继续看${tail}`, basis: '内容亮点' },
  ];
  return rotating[index % rotating.length];
}

export function buildFallbackCompanionCues(params: {
  video: Pick<VideoInfo, 'title' | 'platform'> & { author?: string; description?: string };
  persona: CompanionPersona;
  density?: CompanionDensity;
  durationSec?: number;
  danmakuHighlights: DanmakuHighlight[];
  transcriptHighlights: TranscriptHighlightWindow[];
  singleAdHocAtSec?: number;
}): CompanionCue[] {
  const budget = resolveCompanionScheduleBudget({
    density: params.density ?? 'dense',
    persona: params.persona,
    durationSec: params.durationSec,
  });
  const suffix = params.persona === 'playful_catgirl' ? '喵！' : '呀！';
  const outroVideo = {
    platform: params.video.platform,
    title: params.video.title,
    author: params.video.author ?? '',
    description: params.video.description,
  };

  if (typeof params.singleAdHocAtSec === 'number') {
    const t = Math.max(0, Math.round(params.singleAdHocAtSec));
    if (params.danmakuHighlights.length > 0) {
      const nearest = [...params.danmakuHighlights].sort(
        (a, b) =>
          Math.abs((a.leadingEdgeSec ?? a.timeSec) - t) -
          Math.abs((b.leadingEdgeSec ?? b.timeSec) - t)
      )[0];
      const quote = nearest ? pickBestDanmakuQuote(nearest) : null;
      if (quote) {
        const expr: NekoExpression =
          params.persona === 'gentle_energetic' ? 'happy' : 'surprised';
        return [
          {
            id: `adhoc_${t}`,
            triggerSec: t,
            text: sanitizeSpokenViewerLine(buildViewerVoiceLine(quote, t, params.persona), {
              fallbackQuote: quote,
              persona: params.persona,
              index: t,
            }),
            expression: expr,
            secondaryExpression: getComplementaryExpression(expr),
            basis: '高能瞬间',
          },
        ];
      }
    }
    const expr: NekoExpression = params.persona === 'gentle_energetic' ? 'happy' : 'winkR';
    return [
      {
        id: `adhoc_${t}`,
        triggerSec: t,
        text: sanitizeSpokenViewerLine(`这段信息量好足，正盯着看呢${suffix}`, {
          persona: params.persona,
          index: t,
        }),
        expression: expr,
        secondaryExpression: getComplementaryExpression(expr),
        basis: '即时互动',
      },
    ];
  }

  const cues: CompanionCue[] = [];
  if (params.danmakuHighlights.length > 0) {
    const palette: NekoExpression[] = ['surprised', 'winkR', 'cat', 'puff', 'happy', 'shy'];
    for (const h of params.danmakuHighlights.slice(0, budget.maxCues)) {
      const idx = cues.length;
      const quote = pickBestDanmakuQuote(h);
      const expr = palette[idx % palette.length];
      const rawLine = quote
        ? buildViewerVoiceLine(quote, idx, params.persona)
        : buildViewerVoiceLine('', idx, params.persona);
      cues.push({
        id: `fb_${idx}`,
        triggerSec: h.leadingEdgeSec ?? h.timeSec,
        text: sanitizeSpokenViewerLine(rawLine, {
          fallbackQuote: quote,
          persona: params.persona,
          index: idx,
        }),
        expression: expr,
        secondaryExpression: getComplementaryExpression(expr),
        basis: quote ? '名场面' : '高能瞬间',
      });
    }
    return ensureOutroCue(cues, {
      video: outroVideo,
      persona: params.persona,
      durationSec: params.durationSec,
      isSubtitleContext: false,
    });
  }

  if (params.transcriptHighlights.length > 0) {
    const palette: NekoExpression[] = ['cat', 'winkR', 'surprised', 'happy', 'shy', 'puff'];
    for (const w of params.transcriptHighlights.slice(0, budget.maxCues)) {
      const idx = cues.length;
      const expr = palette[idx % palette.length];
      const line = buildSubtitleFallbackLine(w, idx, params.persona);
      cues.push({
        id: `fb_sub_${idx}`,
        triggerSec: w.reactionSec ?? w.timeSec,
        text: sanitizeSpokenViewerLine(line.text, {
          persona: params.persona,
          index: idx,
          isSubtitleContext: true,
        }),
        expression: expr,
        secondaryExpression: getComplementaryExpression(expr),
        basis: line.basis,
      });
    }
    return ensureOutroCue(cues, {
      video: outroVideo,
      persona: params.persona,
      durationSec: params.durationSec,
      isSubtitleContext: true,
    });
  }

  const shortTitle = params.video.title.slice(0, 8);
  return ensureOutroCue(
    [
      {
        id: 'fb_0',
        triggerSec: Math.min(8, Math.max(1, Math.floor(computeOutroTriggerSec(params.durationSec) - 2))),
        text: sanitizeSpokenViewerLine(`来看《${shortTitle}》啦，高能喊我${suffix}`, {
          persona: params.persona,
        }),
        expression: 'happy',
        secondaryExpression: 'cat',
        basis: '开场陪看',
      },
    ],
    {
      video: outroVideo,
      persona: params.persona,
      durationSec: params.durationSec,
      isSubtitleContext: false,
    }
  );
}

export type CompanionCueSource = 'danmaku' | 'subtitle' | 'title_fallback';

export interface CompanionCuePlanResult {
  cues: CompanionCue[];
  source: CompanionCueSource;
  histogram: DanmakuHistogram;
  usedSubtitleFallback: boolean;
}

export async function planSubtitleCompanionCues(params: {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration' | 'description'>;
  persona: CompanionPersona;
  density: CompanionDensity;
  segments: TranscriptSegment[];
  hotComments?: HotCommentItem[];
  companionMemory?: string;
  recentWatchHistory?: RecentWatchHistoryItem[];
  generateCues?: (subtitleWindows: TranscriptHighlightWindow[]) => Promise<CompanionCue[] | null>;
  durationSec?: number;
}): Promise<CompanionCue[]> {
  const effDuration = params.durationSec ?? params.video.duration;
  const budget = resolveCompanionScheduleBudget({
    density: params.density,
    persona: params.persona,
    durationSec: effDuration,
  });
  const subtitleWindows = selectSubtitleCompanionWindows(params.segments, {
    durationSec: effDuration,
    targetCount: budget.targetCues,
    minGapSec: budget.minGapSec,
  });
  if (subtitleWindows.length === 0) return [];

  let cues: CompanionCue[] = [];
  if (params.generateCues) {
    try {
      const generated = await params.generateCues(subtitleWindows);
      if (Array.isArray(generated) && generated.length > 0) {
        cues = generated;
      }
    } catch {
      cues = [];
    }
  }
  if (cues.length === 0) {
    cues = buildFallbackCompanionCues({
      video: params.video,
      persona: params.persona,
      density: params.density,
      durationSec: effDuration,
      danmakuHighlights: [],
      transcriptHighlights: subtitleWindows,
    });
  }
  return ensureOutroCue(cues, {
    video: params.video,
    persona: params.persona,
    durationSec: effDuration,
    isSubtitleContext: true,
  });
}

export async function planCompanionCues(params: {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration' | 'description'>;
  persona: CompanionPersona;
  density: CompanionDensity;
  danmakuItems: DanmakuItem[];
  hotComments: HotCommentItem[];
  companionMemory?: string;
  recentWatchHistory?: RecentWatchHistoryItem[];
  resolveTranscriptSegments: () => Promise<TranscriptSegment[]>;
  generateDanmakuCues?: (highlights: DanmakuHighlight[]) => Promise<CompanionCue[] | null>;
  generateSubtitleCues?: (windows: TranscriptHighlightWindow[]) => Promise<CompanionCue[] | null>;
  durationSec?: number;
}): Promise<CompanionCuePlanResult> {
  const effDuration = params.durationSec ?? params.video.duration;
  const budget = resolveCompanionScheduleBudget({
    density: params.density,
    persona: params.persona,
    durationSec: effDuration,
  });
  const histogram = buildDanmakuHistogram(params.danmakuItems, { durationSec: effDuration });
  const dmHighlights = selectPeakWindowsFromHistogram(histogram, {
    targetCount: budget.targetCues,
    minGapSec: budget.minGapSec,
    extremeSpikeMinGapSec: budget.extremeSpikeMinGapSec,
  });
  const isSparse =
    params.video.platform === 'youtube' ||
    isDanmakuTooSparseForCompanion({ histogram, highlights: dmHighlights, budget });

  if (!isSparse) {
    let cues: CompanionCue[] = [];
    if (params.generateDanmakuCues) {
      try {
        const generated = await params.generateDanmakuCues(dmHighlights);
        if (Array.isArray(generated) && generated.length > 0) {
          cues = generated;
        }
      } catch {
        cues = [];
      }
    }
    if (cues.length === 0) {
      cues = buildFallbackCompanionCues({
        video: params.video,
        persona: params.persona,
        density: params.density,
        durationSec: effDuration,
        danmakuHighlights: dmHighlights,
        transcriptHighlights: [],
      });
    }
    return {
      cues: ensureOutroCue(cues, {
        video: params.video,
        persona: params.persona,
        durationSec: effDuration,
        isSubtitleContext: false,
      }),
      source: 'danmaku',
      histogram,
      usedSubtitleFallback: false,
    };
  }

  let segments: TranscriptSegment[] = [];
  try {
    segments = await params.resolveTranscriptSegments();
  } catch {
    segments = [];
  }

  if (segments.length > 0) {
    const subCues = await planSubtitleCompanionCues({
      video: params.video,
      persona: params.persona,
      density: params.density,
      segments,
      hotComments: params.hotComments,
      companionMemory: params.companionMemory,
      recentWatchHistory: params.recentWatchHistory,
      generateCues: params.generateSubtitleCues,
      durationSec: effDuration,
    });
    if (subCues.length > 0) {
      return {
        cues: ensureOutroCue(subCues, {
          video: params.video,
          persona: params.persona,
          durationSec: effDuration,
          isSubtitleContext: true,
        }),
        source: 'subtitle',
        histogram,
        usedSubtitleFallback: true,
      };
    }
  }

  const fallbackCues = buildFallbackCompanionCues({
    video: params.video,
    persona: params.persona,
    density: params.density,
    durationSec: effDuration,
    danmakuHighlights: dmHighlights,
    transcriptHighlights: [],
  });
  return {
    cues: ensureOutroCue(fallbackCues, {
      video: params.video,
      persona: params.persona,
      durationSec: effDuration,
      isSubtitleContext: false,
    }),
    source: 'title_fallback',
    histogram,
    usedSubtitleFallback: true,
  };
}
