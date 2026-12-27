import {
  isGenericFillerDanmaku,
  sanitizeDanmakuQuote,
  type DanmakuHighlight,
  type HotCommentItem,
  type TranscriptHighlightWindow,
} from './danmaku';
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

const PERSONA_SYSTEM_STYLE: Record<CompanionPersona, string> = {
  playful_catgirl:
    '你是坐在屏幕旁边陪看视频的俏皮吐槽猫娘搭子。说话像熟人朋友边看边碎碎念，机灵可爱、偶尔轻带一个“喵”或“诶”，绝不油腻尴尬，优先直接拿弹幕原话吐槽高能和反转梗。',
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

/**
 * Ensures consecutive cues never repeat the same primary expression, replaces
 * bland `default` expressions with lively ones, distributes across expressive
 * presets, and keeps any `secondaryExpression` distinct from the primary.
 */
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
      // Prefer least-used lively expression that also avoids colliding with next cue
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

function getHighlightVerbatimLines(h: DanmakuHighlight): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: string) => {
    const clean = sanitizeDanmakuQuote(raw ?? '');
    if (clean.length < 2 || clean.length > 30) return;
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

export function buildCompanionScriptMessages(params: BuildCompanionScriptParams): LlmMessage[] {
  const personaCfg = COMPANION_PERSONA_CONFIGS[params.persona] ?? COMPANION_PERSONA_CONFIGS.playful_catgirl;
  const styleDesc = PERSONA_SYSTEM_STYLE[params.persona] ?? PERSONA_SYSTEM_STYLE.playful_catgirl;
  const durationSec = params.durationSec ?? params.video.duration;
  const isAdHoc = typeof params.singleAdHocAtSec === 'number' && Number.isFinite(params.singleAdHocAtSec);
  const hasDanmaku = params.danmakuHighlights.length > 0;
  const isBilibiliWithDanmaku = params.video.platform === 'bilibili' && hasDanmaku;

  const rules: string[] = [
    styleDesc,
    '你的任务是根据提供的视频信息、弹幕高能时刻、热门评论或字幕亮点，一次性生成适合语音朗读(TTS)的陪看吐槽台词 JSON 数组。',
    '严格要求：',
    '1. 只输出合法的 JSON 数组，不要任何解释、前后缀或 Markdown 代码块。',
    '2. 每项格式为：{"triggerSec": 数字秒数, "text": "中文口语台词", "expression": "主表情", "secondaryExpression": "后半句切换表情", "basis": "来源短标签"}',
    '3. expression 与 secondaryExpression 只能从以下生动表情中挑选：happy, surprised, winkR, cat, puff, shy, sleepy（尽量不要用 default）。相邻两条台词的 expression 绝对不能重复，且积极轮换不同表情；secondaryExpression 需与 expression 不同，用来在说话后半段切换反应。',
    '4. text 必须是简短、有梗、自然口语化的中文短句，长度严格控制在 10～28 字之间；禁止使用 emoji、Markdown 符号、括号动作描写（如“(笑)”、“[捂脸]”）。',
    '5. basis 用 2～6 个字简短说明依据（如“弹幕原话”、“弹幕高能”、“热评共鸣”、“字幕亮点”）。',
    isAdHoc
      ? '6. 本次只需生成 1 条立刻播放的即时反应吐槽，triggerSec 使用给定当前时间点。'
      : `6. 生成 ${personaCfg.targetCues} 条左右（不超过 ${personaCfg.maxCues} 条），相邻两条 triggerSec 至少间隔 ${personaCfg.minGapSec} 秒。`,
  ];

  if (isBilibiliWithDanmaku || hasDanmaku) {
    rules.push(
      '7. 【B站弹幕原话直接吐槽——最重要】每条对应弹幕高能时刻的台词，必须尽量直接使用或原样引用下面给出的弹幕原话作为核心笑点！你可以直接念出最精彩的弹幕原话，或者只在原话前后加 2～6 个字的猫娘/搭子接话（例如：`哈哈哈哈“前面高能预警”！我也坐直了！`、`弹幕全在刷“太真实了”，笑死我了！`），严禁把有趣的弹幕原话改写或概括成平淡无聊的套话！'
    );
  }

  const systemPrompt = rules.join('\n');

  const lines: string[] = [
    `平台：${params.video.platform === 'bilibili' ? 'Bilibili' : 'YouTube'}`,
    `标题：${params.video.title}`,
  ];
  if (params.video.author) lines.push(`作者：${params.video.author}`);
  if (durationSec && durationSec > 0) {
    lines.push(`总时长：${formatTimestamp(durationSec)}（约 ${Math.round(durationSec)} 秒）`);
  }

  if (isAdHoc) {
    lines.push(
      `当前播放时间点：${formatTimestamp(params.singleAdHocAtSec!)}（${Math.round(params.singleAdHocAtSec!)} 秒），请围绕这个时刻的弹幕原话或视频内容立刻来一句简短有趣的反应！`
    );
  }

  if (params.danmakuHighlights.length > 0) {
    lines.push('\n【B站高能弹幕时刻（请优先直接引用原话吐槽）】');
    for (const h of params.danmakuHighlights) {
      const verbatimLines = getHighlightVerbatimLines(h);
      const verbatimPart =
        verbatimLines.length > 0
          ? `弹幕原话：${verbatimLines.map((q) => `“${q}”`).join(' / ')}`
          : '';
      const consensusPart =
        h.topPhrases.length > 0
          ? `高频刷屏：${h.topPhrases.map((p) => `“${p.text}”×${p.count}`).join('、')}`
          : '';
      const details = [verbatimPart, consensusPart].filter(Boolean).join(' · ');
      lines.push(`- ${formatTimestamp(h.timeSec)} (${h.timeSec}s) · ${h.count}条有效弹幕 · ${details}`);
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

  if (text.length > 36) {
    const cutWindow = text.slice(0, 34);
    const lastPunct = Math.max(
      cutWindow.lastIndexOf('。'),
      cutWindow.lastIndexOf('！'),
      cutWindow.lastIndexOf('？'),
      cutWindow.lastIndexOf('，'),
      cutWindow.lastIndexOf('!')
    );
    if (lastPunct >= 12) {
      text = cutWindow.slice(0, lastPunct + 1).trim();
    } else {
      text = `${cutWindow.slice(0, 30).trim()}…`;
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
    secondaryExpression?: NekoExpression;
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
    const hasSecondary = obj.secondaryExpression !== undefined && obj.secondaryExpression !== null && String(obj.secondaryExpression).trim() !== '';
    const secondaryExpression = hasSecondary ? mapToValidExpression(obj.secondaryExpression) : undefined;
    const basisRaw = typeof obj.basis === 'string' ? obj.basis.replace(/\s+/g, ' ').trim() : '';
    const basis = basisRaw ? basisRaw.slice(0, 12) : '陪看吐槽';

    normalized.push({
      triggerSec,
      text,
      expression,
      ...(secondaryExpression ? { secondaryExpression } : {}),
      basis,
    });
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

  return enforceExpressionDiversity(kept);
}

function buildDirectDanmakuRoastLine(
  quote: string,
  index: number,
  persona: CompanionPersona
): string {
  const shortQuote = quote.length > 16 ? quote.slice(0, 16) : quote;
  const suffix = persona === 'playful_catgirl' ? '喵！' : '呀！';
  const templates = [
    `哈哈哈哈“${shortQuote}”！太真实了${suffix}`,
    `弹幕全在刷“${shortQuote}”，笑死我了！`,
    `诶！“${shortQuote}”！我也坐直了${suffix}`,
    `“${shortQuote}”——弹幕替我把话说完啦！`,
    `哇塞，“${shortQuote}”，这段绝了${suffix}`,
  ];
  return templates[index % templates.length];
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
    if (params.danmakuHighlights.length > 0) {
      const nearest = [...params.danmakuHighlights].sort(
        (a, b) => Math.abs(a.timeSec - t) - Math.abs(b.timeSec - t)
      )[0];
      const quote = nearest ? pickBestDanmakuQuote(nearest) : null;
      if (quote) {
        const expr: NekoExpression =
          params.persona === 'gentle_energetic' ? 'happy' : 'surprised';
        return [
          {
            id: `adhoc_${t}`,
            triggerSec: t,
            text: buildDirectDanmakuRoastLine(quote, t, params.persona),
            expression: expr,
            secondaryExpression: getComplementaryExpression(expr),
            basis: '弹幕原话',
          },
        ];
      }
    }
    const expr: NekoExpression = params.persona === 'gentle_energetic' ? 'happy' : 'winkR';
    return [
      {
        id: `adhoc_${t}`,
        triggerSec: t,
        text: `这一段信息量好足，我正盯着画面陪你看呢${suffix}`,
        expression: expr,
        secondaryExpression: getComplementaryExpression(expr),
        basis: '即时互动',
      },
    ];
  }

  const cues: CompanionCue[] = [];
  if (params.danmakuHighlights.length > 0) {
    const fallbackPalette: NekoExpression[] = [
      'surprised',
      'winkR',
      'cat',
      'puff',
      'happy',
      'shy',
    ];
    for (const h of params.danmakuHighlights.slice(0, personaCfg.maxCues)) {
      const idx = cues.length;
      const quote = pickBestDanmakuQuote(h);
      const expr = fallbackPalette[idx % fallbackPalette.length];
      const text = quote
        ? buildDirectDanmakuRoastLine(quote, idx, params.persona)
        : `这里弹幕突然爆屏啦，气氛瞬间拉满${suffix}`;
      cues.push({
        id: `fb_${idx}`,
        triggerSec: h.timeSec,
        text,
        expression: expr,
        secondaryExpression: getComplementaryExpression(expr),
        basis: quote ? '弹幕原话' : '弹幕高能',
      });
    }
    return enforceExpressionDiversity(cues);
  }

  if (params.transcriptHighlights.length > 0) {
    const palette: NekoExpression[] = ['cat', 'winkR', 'surprised', 'happy'];
    for (const w of params.transcriptHighlights.slice(0, Math.min(4, personaCfg.maxCues))) {
      const idx = cues.length;
      const expr = palette[idx % palette.length];
      cues.push({
        id: `fb_${idx}`,
        triggerSec: w.timeSec,
        text: `划重点啦，这一段讲的干货还挺有意思${suffix}`,
        expression: expr,
        secondaryExpression: getComplementaryExpression(expr),
        basis: '字幕亮点',
      });
    }
    return enforceExpressionDiversity(cues);
  }

  const shortTitle = params.video.title.slice(0, 14);
  return [
    {
      id: 'fb_0',
      triggerSec: 8,
      text: `来陪你看《${shortTitle}》啦，高能时刻叫我${suffix}`,
      expression: 'happy',
      secondaryExpression: 'cat',
      basis: '开场陪看',
    },
  ];
}
