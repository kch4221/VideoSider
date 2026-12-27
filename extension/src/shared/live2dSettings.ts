import type { SttSettings } from './types';

export type NekoExpression =
  | 'default'
  | 'happy'
  | 'shy'
  | 'cat'
  | 'surprised'
  | 'sleepy'
  | 'winkR'
  | 'puff';

export const NEKO_EXPRESSIONS: readonly NekoExpression[] = [
  'default',
  'happy',
  'shy',
  'cat',
  'surprised',
  'sleepy',
  'winkR',
  'puff',
] as const;

export function isNekoExpression(value: unknown): value is NekoExpression {
  return typeof value === 'string' && (NEKO_EXPRESSIONS as readonly string[]).includes(value);
}

export type CompanionPersona = 'playful_catgirl' | 'gentle_energetic' | 'high_freq_danmaku';
export type CompanionAudioBehavior = 'ducking' | 'mix' | 'pause';
export type CompanionSize = 'sm' | 'md' | 'lg';
export type TtsProvider = 'volcengine' | 'openai';

export interface CompanionPosition {
  x: number;
  y: number;
}

export interface Live2DCompanionSettings {
  enabled: boolean;
  muted: boolean;
  size: CompanionSize;
  position: CompanionPosition | null;
  persona: CompanionPersona;
  audioBehavior: CompanionAudioBehavior;
  volume: number; // 0.1..1.0
  ttsProvider: TtsProvider;
  ttsReuseSttArkKey: boolean;
  ttsApiKey: string;
  ttsBaseUrl: string;
  ttsModel: string;
  ttsVoice: string;
  ttsSpeed: number; // 0.5..2.0 (UI slider 0.8..1.3)
}

export interface DoubaoVoiceOption {
  id: string;
  label: string;
  tag: string;
}

export const DEFAULT_DOUBAO_TTS_VOICE = 'zh_female_xiaohe_uranus_bigtts';
export const DEFAULT_DOUBAO_TTS_MODEL = 'doubao-seed-tts-2.0';
export const DEFAULT_OPENAI_TTS_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_TTS_MODEL = 'tts-1';
export const DEFAULT_OPENAI_TTS_VOICE = 'nova';

export const DOUBAO_VERIFIED_VOICES: readonly DoubaoVoiceOption[] = [
  {
    id: 'zh_female_xiaohe_uranus_bigtts',
    label: '小何 2.0',
    tag: '默认 · 灵动自然女声',
  },
  {
    id: 'zh_female_vv_uranus_bigtts',
    label: 'Vivi 2.0',
    tag: '元气少女',
  },
  {
    id: 'zh_female_sajiaoxuemei_uranus_bigtts',
    label: '撒娇学妹 2.0',
    tag: '俏皮可爱',
  },
  {
    id: 'zh_female_tianmeixiaoyuan_uranus_bigtts',
    label: '甜美小源 2.0',
    tag: '温柔甜美',
  },
  {
    id: 'zh_female_shuangkuaisisi_uranus_bigtts',
    label: '爽快思思 2.0',
    tag: '清脆利落',
  },
  {
    id: 'zh_female_cancan_uranus_bigtts',
    label: '知性灿灿 2.0',
    tag: '知性御姐',
  },
  {
    id: 'zh_male_taocheng_uranus_bigtts',
    label: '小天 2.0',
    tag: '阳光少年',
  },
  {
    id: 'zh_male_m191_uranus_bigtts',
    label: '云舟 2.0',
    tag: '沉稳男声',
  },
] as const;

export const OPENAI_TTS_VOICES: readonly string[] = [
  'alloy',
  'nova',
  'shimmer',
  'echo',
  'onyx',
  'fable',
] as const;

export interface CompanionPersonaConfig {
  id: CompanionPersona;
  label: string;
  shortLabel: string;
  description: string;
  targetCues: number;
  maxCues: number;
  minGapSec: number;
}

export const COMPANION_PERSONA_CONFIGS: Record<CompanionPersona, CompanionPersonaConfig> = {
  playful_catgirl: {
    id: 'playful_catgirl',
    label: '俏皮吐槽猫娘 · 适中',
    shortLabel: '俏皮猫娘',
    description: '每 90-120s 最多一句，优先吐槽高能弹幕与热评',
    targetCues: 5,
    maxCues: 6,
    minGapSec: 90,
  },
  gentle_energetic: {
    id: 'gentle_energetic',
    label: '温柔元气陪看 · 偏低',
    shortLabel: '温柔陪看',
    description: '温柔陪伴与暖心共鸣，节奏舒缓不打扰',
    targetCues: 4,
    maxCues: 5,
    minGapSec: 120,
  },
  high_freq_danmaku: {
    id: 'high_freq_danmaku',
    label: '高频弹幕搭子 · 热闹',
    shortLabel: '弹幕搭子',
    description: '紧跟弹幕密度接梗互动，氛围拉满',
    targetCues: 8,
    maxCues: 10,
    minGapSec: 45,
  },
};

export const COMPANION_SIZE_DIMENSIONS: Record<
  CompanionSize,
  { width: number; height: number; label: string }
> = {
  sm: { width: 168, height: 192, label: '小' },
  md: { width: 216, height: 246, label: '中' },
  lg: { width: 272, height: 310, label: '大' },
};

export const COMPANION_SIZE_ORDER: readonly CompanionSize[] = ['sm', 'md', 'lg'] as const;

export function getNextCompanionSize(size: CompanionSize): CompanionSize {
  const idx = COMPANION_SIZE_ORDER.indexOf(size);
  return COMPANION_SIZE_ORDER[(idx + 1) % COMPANION_SIZE_ORDER.length];
}

export const DEFAULT_LIVE2D_COMPANION_SETTINGS: Live2DCompanionSettings = {
  enabled: false,
  muted: false,
  size: 'md',
  position: null,
  persona: 'playful_catgirl',
  audioBehavior: 'ducking',
  volume: 0.9,
  ttsProvider: 'volcengine',
  ttsReuseSttArkKey: true,
  ttsApiKey: '',
  ttsBaseUrl: '',
  ttsModel: DEFAULT_DOUBAO_TTS_MODEL,
  ttsVoice: DEFAULT_DOUBAO_TTS_VOICE,
  ttsSpeed: 1.0,
};

function isCompanionPersona(val: unknown): val is CompanionPersona {
  return val === 'playful_catgirl' || val === 'gentle_energetic' || val === 'high_freq_danmaku';
}

function isCompanionAudioBehavior(val: unknown): val is CompanionAudioBehavior {
  return val === 'ducking' || val === 'mix' || val === 'pause';
}

function isCompanionSize(val: unknown): val is CompanionSize {
  return val === 'sm' || val === 'md' || val === 'lg';
}

function isTtsProvider(val: unknown): val is TtsProvider {
  return val === 'volcengine' || val === 'openai';
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

export function normalizeLive2DCompanionSettings(
  raw?: Partial<Live2DCompanionSettings> | null
): Live2DCompanionSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_LIVE2D_COMPANION_SETTINGS };
  }

  let position: CompanionPosition | null = null;
  if (
    raw.position &&
    typeof raw.position === 'object' &&
    typeof raw.position.x === 'number' &&
    typeof raw.position.y === 'number' &&
    Number.isFinite(raw.position.x) &&
    Number.isFinite(raw.position.y)
  ) {
    position = {
      x: Math.round(raw.position.x),
      y: Math.round(raw.position.y),
    };
  }

  const ttsProvider: TtsProvider = isTtsProvider(raw.ttsProvider)
    ? raw.ttsProvider
    : DEFAULT_LIVE2D_COMPANION_SETTINGS.ttsProvider;

  const defaultModel =
    ttsProvider === 'openai' ? DEFAULT_OPENAI_TTS_MODEL : DEFAULT_DOUBAO_TTS_MODEL;
  const defaultVoice =
    ttsProvider === 'openai' ? DEFAULT_OPENAI_TTS_VOICE : DEFAULT_DOUBAO_TTS_VOICE;

  const rawModel = typeof raw.ttsModel === 'string' ? raw.ttsModel.trim() : '';
  const rawVoice = typeof raw.ttsVoice === 'string' ? raw.ttsVoice.trim() : '';

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_LIVE2D_COMPANION_SETTINGS.enabled,
    muted: typeof raw.muted === 'boolean' ? raw.muted : DEFAULT_LIVE2D_COMPANION_SETTINGS.muted,
    size: isCompanionSize(raw.size) ? raw.size : DEFAULT_LIVE2D_COMPANION_SETTINGS.size,
    position,
    persona: isCompanionPersona(raw.persona)
      ? raw.persona
      : DEFAULT_LIVE2D_COMPANION_SETTINGS.persona,
    audioBehavior: isCompanionAudioBehavior(raw.audioBehavior)
      ? raw.audioBehavior
      : DEFAULT_LIVE2D_COMPANION_SETTINGS.audioBehavior,
    volume: clampNum(raw.volume, 0.1, 1.0, DEFAULT_LIVE2D_COMPANION_SETTINGS.volume),
    ttsProvider,
    ttsReuseSttArkKey:
      typeof raw.ttsReuseSttArkKey === 'boolean'
        ? raw.ttsReuseSttArkKey
        : DEFAULT_LIVE2D_COMPANION_SETTINGS.ttsReuseSttArkKey,
    ttsApiKey: typeof raw.ttsApiKey === 'string' ? raw.ttsApiKey : '',
    ttsBaseUrl: typeof raw.ttsBaseUrl === 'string' ? raw.ttsBaseUrl : '',
    ttsModel: rawModel || defaultModel,
    ttsVoice: rawVoice || defaultVoice,
    ttsSpeed: clampNum(raw.ttsSpeed, 0.5, 2.0, DEFAULT_LIVE2D_COMPANION_SETTINGS.ttsSpeed),
  };
}

export interface EffectiveTtsConfig {
  provider: TtsProvider;
  apiKey: string;
  baseUrl?: string;
  model: string;
  voice: string;
  speed: number;
  reusedSttKey: boolean;
}

export function resolveEffectiveTtsConfig(
  companion: Live2DCompanionSettings,
  stt: Pick<SttSettings, 'cloudApiKey'>
): EffectiveTtsConfig {
  const ownKey = (companion.ttsApiKey || '').trim();
  const sttKey = (stt.cloudApiKey || '').trim();
  const canReuse = companion.ttsReuseSttArkKey && sttKey.length > 0;

  if (companion.ttsProvider === 'openai') {
    const apiKey = ownKey || (canReuse ? sttKey : '');
    return {
      provider: 'openai',
      apiKey,
      baseUrl: (companion.ttsBaseUrl || '').trim() || DEFAULT_OPENAI_TTS_BASE_URL,
      model: (companion.ttsModel || '').trim() || DEFAULT_OPENAI_TTS_MODEL,
      voice: (companion.ttsVoice || '').trim() || DEFAULT_OPENAI_TTS_VOICE,
      speed: clampNum(companion.ttsSpeed, 0.5, 2.0, 1.0),
      reusedSttKey: !ownKey && canReuse,
    };
  }

  const apiKey = ownKey || (canReuse ? sttKey : '');
  const trimmedBase = (companion.ttsBaseUrl || '').trim();
  return {
    provider: 'volcengine',
    apiKey,
    baseUrl: trimmedBase || undefined,
    model: (companion.ttsModel || '').trim() || DEFAULT_DOUBAO_TTS_MODEL,
    voice: (companion.ttsVoice || '').trim() || DEFAULT_DOUBAO_TTS_VOICE,
    speed: clampNum(companion.ttsSpeed, 0.5, 2.0, 1.0),
    reusedSttKey: !ownKey && canReuse,
  };
}

export function getCompanionPositionBounds(
  size: CompanionSize,
  viewport: { width: number; height: number }
): { minX: number; minY: number; maxX: number; maxY: number } {
  const dims = COMPANION_SIZE_DIMENSIONS[size];
  const pad = 8;
  const maxX = Math.max(pad, viewport.width - dims.width - pad);
  const maxY = Math.max(pad, viewport.height - dims.height - pad);
  return { minX: pad, minY: pad, maxX, maxY };
}

export function clampCompanionPosition(
  pos: CompanionPosition,
  size: CompanionSize,
  viewport: { width: number; height: number }
): CompanionPosition {
  const bounds = getCompanionPositionBounds(size, viewport);
  return {
    x: Math.round(Math.max(bounds.minX, Math.min(bounds.maxX, pos.x))),
    y: Math.round(Math.max(bounds.minY, Math.min(bounds.maxY, pos.y))),
  };
}

export function getDefaultCompanionPosition(
  size: CompanionSize,
  viewport: { width: number; height: number }
): CompanionPosition {
  const dims = COMPANION_SIZE_DIMENSIONS[size];
  return clampCompanionPosition(
    {
      x: viewport.width - dims.width - 24,
      y: viewport.height - dims.height - 24,
    },
    size,
    viewport
  );
}
