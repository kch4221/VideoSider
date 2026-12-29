import {
  buildDanmakuHistogram,
  isDanmakuTooSparseForCompanion,
  isGenericFillerDanmaku,
  sanitizeDanmakuQuote,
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

export interface CompanionCue {
  id: string;
  triggerSec: number;
  text: string;
  expression: NekoExpression;
  /** Optional punchline expression switched to mid-way through playback */
  secondaryExpression?: NekoExpression;
  basis: string;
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
  return `${platform}::v3::${videoKey}::${persona}::${density}`;
}

export interface BuildCompanionScriptParams {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration'>;
  persona: CompanionPersona;
  density?: CompanionDensity;
  danmakuHighlights: DanmakuHighlight[];
  hotComments: HotCommentItem[];
  transcriptHighlights: TranscriptHighlightWindow[];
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

/**
 * Ensures every spoken line is a concise (4–22 Chinese char) first-person direct
 * reaction with zero banned danmaku/audience/subtitle meta-commentary words.
 */
export function sanitizeSpokenViewerLine(
  raw: string,
  options?: {
    fallbackQuote?: string | null;
    persona?: CompanionPersona;
    index?: number;
    isSubtitleContext?: boolean;
  }
): string {
  const persona = options?.persona ?? 'playful_catgirl';
  const index = options?.index ?? 0;
  const isSubtitleContext = Boolean(options?.isSubtitleContext);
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
    // Prefer extracting an inner quoted phrase if clean
    QUOTED_PHRASE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = QUOTED_PHRASE_RE.exec(text)) !== null) {
      const inner = (m[1] || '').trim();
      if (inner.length >= 2 && !hasMeta(inner)) {
        return buildViewerVoiceLine(inner, index, persona);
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
  text = trimToViewerLength(text);

  if (text.length < 4 || hasMeta(text)) {
    const safeFallback =
      options?.fallbackQuote &&
      options.fallbackQuote.trim().length >= 2 &&
      !hasMeta(options.fallbackQuote)
        ? options.fallbackQuote
        : '';
    return buildViewerVoiceLine(safeFallback, index, persona);
  }
  return text;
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

  const rules: string[] = [
    styleDesc,
    '你的任务是根据视频信息、高能峰值时间窗与同步短句灵感，一次性生成适合语音朗读(TTS)的第一人称实时反应短句 JSON 数组。',
    '严格要求：',
    '1. 只输出合法的 JSON 数组，不要任何解释、前后缀或 Markdown 代码块。',
    '2. 每项格式为：{"triggerSec": 数字秒数, "text": "第一人称短句", "expression": "主表情", "secondaryExpression": "后半句切换表情", "basis": "2-4字标签"}',
    '3. expression 与 secondaryExpression 只能从以下生动表情中挑选：happy, surprised, winkR, cat, puff, shy, sleepy（尽量不要用 default）。相邻两条台词的 expression 绝对不能重复，secondaryExpression 需与 expression 不同。',
    '4. 【像实时短句一样直接脱口而出】每条 text 必须是短促、有梗、自然口语化的第一人称直接反应，长度严格控制在 4～22 个中文字之间；禁止使用 emoji、Markdown 符号、括号动作描写（如“(笑)”、“[捂脸]”）。',
    '5. 【绝对禁词——零容忍】你不是旁白也不是总结者，严禁提及或评价其他观看者！台词中绝对禁止出现以下任何词语：弹幕、满屏、爆屏、刷屏、大家都在刷、大家都在发、全在刷、都在刷、都在发、网友、评论区、有人说、热评、观众。不要用引号转述别人说的话，直接由你本人说出！',
    '6. basis 用 2～4 个字简短标记来源（如“高能瞬间”、“名场面”、“剧情亮点”、“即时互动”）。',
    isAdHoc
      ? '7. 本次只需生成 1 条立刻播放的第一人称即时反应，triggerSec 使用给定当前时间点。'
      : `7. 生成 ${budget.targetCues} 条左右（不超过 ${budget.maxCues} 条），优先落在给定高能峰值窗口的起始时间点（leading edge），相邻两条 triggerSec 至少间隔 ${budget.minGapSec} 秒（极端高能峰值可放宽到 ${budget.extremeSpikeMinGapSec} 秒）。`,
  ];

  if (hasDanmaku) {
    rules.push(
      '8. 【直接化身本人声线】请自然吸收下方高能时间窗里的爆梗与情绪，用你自己的第一人称语气直接喊出来、接住梗或吐槽画面本身（例如：`前方高能预警！`、`这也太离谱了吧喵！`、`笑到我头都掉了！`、`这波操作真的秀翻了！`）。绝对不要写“大家都在刷xxx”或“xxx这句太真实了”！'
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

  if (params.hotComments.length > 0) {
    lines.push('\n【内容亮点线索（仅供内部理解，禁止提及来源）】');
    for (const c of params.hotComments.slice(0, 6)) {
      if (!containsBannedDanmakuMeta(c.text)) {
        lines.push(`- ${c.text}`);
      }
    }
  }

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
    lines.push('\n（暂无峰值参考，请基于视频标题和作者写自然有趣的第一人称开场反应。）');
  }

  return [
    { role: 'system', content: rules.join('\n') },
    { role: 'user', content: lines.join('\n') },
  ];
}

export interface BuildSubtitleCompanionScriptParams {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration'>;
  persona: CompanionPersona;
  density?: CompanionDensity;
  subtitleWindows: TranscriptHighlightWindow[];
  hotComments?: HotCommentItem[];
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
  const budget = resolveCompanionScheduleBudget({
    density,
    persona: params.persona,
    durationSec: effDuration,
  });
  const styleDesc = PERSONA_SYSTEM_STYLE[params.persona] ?? PERSONA_SYSTEM_STYLE.playful_catgirl;

  const rules: string[] = [
    styleDesc,
    '你正在和用户一起看视频，请根据下面按时间窗切分好的带时间戳台词上下文，提前规划适合语音朗读(TTS)的简短第一人称实时陪看吐槽与反应，直接输出 JSON 数组。',
    '严格要求：',
    '1. 只输出合法的 JSON 数组，不要任何解释、前后缀或 Markdown 代码块。',
    '2. 每项格式为：{"timeSec": 数字秒数, "text": "第一人称短句吐槽/反应", "emotion": "excited|surprised|amused|thinking|happy|teasing", "secondaryExpression": "后半句切换表情", "basis": "2-4字标签"}',
    '3. emotion 必须从 excited, surprised, amused, thinking, happy, teasing 中选择并富于变化，相邻两条绝不能重复；secondaryExpression 可用 happy, surprised, winkR, cat, puff, shy, sleepy 且与主情绪不同。',
    '4. 【精准卡点】timeSec 必须落在对应台词说完的瞬间或起句后 1～2 秒（紧贴每个候选时间窗给出的推荐触发秒数），确保像刚听到对方那句话就脱口而出反应。若提供了开场时间窗，请务必包含一条 <= 45 秒的开场反应。',
    '5. 每条 text 必须是生动自然的中文第一人称短句，长度严格控制在 4～22 个字之间；严禁 emoji、Markdown 符号或括号动作描写（如“(笑)”）。',
    '6. 【绝对禁词——零容忍】严禁提及任何元信息或来源词！台词中绝对禁止出现：弹幕、字幕、字幕里说、根据字幕、字幕显示、网友、评论区、有人说、热评、观众、满屏、刷屏、爆屏、大家都在刷、大家都在发、都在刷、都在发、台词里、转录。直接对内容本身发出反应！',
    `7. 生成 ${budget.targetCues} 条左右（不超过 ${budget.maxCues} 条），相邻两条 timeSec 至少间隔 ${budget.minGapSec} 秒。`,
    '8. basis 用 2～4 个字简短标记时刻类型（如“金句吐槽”、“反转瞬间”、“大胆发言”、“扎心共鸣”、“重点来了”）。',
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
  if (params.hotComments && params.hotComments.length > 0) {
    lines.push('\n【内容亮点线索（仅供内部理解，禁止提及来源）】');
    for (const c of params.hotComments.slice(0, 4)) {
      if (!containsBannedSubtitleMeta(c.text)) {
        lines.push(`- ${c.text}`);
      }
    }
  }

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
  }

  const normalized: RawCue[] = [];
  let parseIdx = 0;
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawVal = obj.triggerSec ?? obj.timeSec;
    const rawTime = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (!Number.isFinite(rawTime)) continue;

    const rawLine = typeof obj.text === 'string' ? obj.text : '';
    const preLen = rawLine.trim().length;
    if (preLen < 4) continue;

    let triggerSec = Math.max(0, Math.round(rawTime));
    if (durationSec !== undefined) {
      const upper = Math.max(8, Math.round(durationSec) - 3);
      triggerSec = Math.max(4, Math.min(upper, triggerSec));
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

    normalized.push({
      triggerSec,
      text,
      expression,
      ...(secondaryExpression ? { secondaryExpression } : {}),
      basis,
    });
  }

  normalized.sort((a, b) => a.triggerSec - b.triggerSec);

  const isNearExtremeSpike = (sec: number) =>
    refHighlights.some(
      (h) =>
        Math.abs((h.leadingEdgeSec ?? h.timeSec) - sec) <= 12 &&
        (h.spikeRatio ?? 1) >= 2.8 &&
        h.count >= 8
    );

  const kept: CompanionCue[] = [];
  for (const item of normalized) {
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
  video: Pick<VideoInfo, 'title' | 'platform'>;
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
    return enforceExpressionDiversity(cues);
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
    return enforceExpressionDiversity(cues);
  }

  const shortTitle = params.video.title.slice(0, 8);
  return [
    {
      id: 'fb_0',
      triggerSec: 8,
      text: sanitizeSpokenViewerLine(`来看《${shortTitle}》啦，高能喊我${suffix}`, {
        persona: params.persona,
      }),
      expression: 'happy',
      secondaryExpression: 'cat',
      basis: '开场陪看',
    },
  ];
}

export type CompanionCueSource = 'danmaku' | 'subtitle' | 'title_fallback';

export interface CompanionCuePlanResult {
  cues: CompanionCue[];
  source: CompanionCueSource;
  histogram: DanmakuHistogram;
  usedSubtitleFallback: boolean;
}

export async function planSubtitleCompanionCues(params: {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration'>;
  persona: CompanionPersona;
  density: CompanionDensity;
  segments: TranscriptSegment[];
  hotComments?: HotCommentItem[];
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
  return cues;
}

export async function planCompanionCues(params: {
  video: Pick<VideoInfo, 'platform' | 'title' | 'author' | 'duration'>;
  persona: CompanionPersona;
  density: CompanionDensity;
  danmakuItems: DanmakuItem[];
  hotComments: HotCommentItem[];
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
      cues,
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
      generateCues: params.generateSubtitleCues,
      durationSec: effDuration,
    });
    if (subCues.length > 0) {
      return {
        cues: subCues,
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
    cues: fallbackCues,
    source: 'title_fallback',
    histogram,
    usedSubtitleFallback: true,
  };
}
