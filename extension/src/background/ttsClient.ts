import type { TtsProvider } from '../shared/live2dSettings';

export const VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL =
  'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional';
export const VOLCENGINE_DEFAULT_TTS_RESOURCE_ID = 'seed-tts-2.0';
export const VOLCENGINE_DEFAULT_TTS_VOICE = 'zh_female_xiaohe_uranus_bigtts';

export const OPENAI_DEFAULT_TTS_BASE_URL = 'https://api.openai.com/v1';
export const OPENAI_DEFAULT_TTS_MODEL = 'tts-1';
export const OPENAI_DEFAULT_TTS_VOICE = 'alloy';

export const TTS_DEFAULT_TIMEOUT_MS = 30_000;
export const TTS_MAX_TEXT_LENGTH = 600;
export const TTS_CACHE_NAME = 'videosider-tts-v1';
export const TTS_CACHE_ORIGIN = 'https://videosider-tts.cache';
export const TTS_CACHE_MAX_ENTRIES = 100;

export type TtsAudioFormat = 'mp3' | 'wav';

export class TtsClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TtsClientError';
  }
}

export interface TtsSynthesizeParams {
  text: string;
  provider: TtsProvider;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  voice?: string;
  speed?: number;
  format?: TtsAudioFormat;
}

export interface TtsSynthesizeResult {
  audioBytes: Uint8Array;
  audioBase64: string;
  contentType: string;
  cacheStatus: 'hit' | 'miss';
}

export interface TtsClientOptions {
  fetchImpl?: typeof fetch;
  cache?: TtsAudioCache;
  timeoutMs?: number;
}

export interface TtsCacheEntry {
  bytes: Uint8Array;
  contentType: string;
}

export function mediaTypeForFormat(audioFormat: TtsAudioFormat): string {
  return audioFormat === 'wav' ? 'audio/wav' : 'audio/mpeg';
}

export function resolveVolcengineTtsUrl(baseUrl?: string | null): string {
  const clean = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (
    (clean.startsWith('http://') || clean.startsWith('https://')) &&
    clean.toLowerCase().includes('openspeech.bytedance.com') &&
    clean.includes('/tts/')
  ) {
    return clean;
  }
  return VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL;
}

export function resolveVolcengineTtsResourceId(model?: string | null): string {
  const m = (model ?? '').trim();
  const lower = m.toLowerCase();
  if (lower.startsWith('seed-tts') || lower.startsWith('volc.')) {
    return m;
  }
  return VOLCENGINE_DEFAULT_TTS_RESOURCE_ID;
}

export function speedToVolcengineSpeechRate(speed: number): number {
  const safe = Number.isFinite(speed) ? speed : 1.0;
  const clamped = Math.max(0.5, Math.min(2.0, safe));
  const rate = Math.round((clamped - 1.0) * 100);
  const bounded = Math.max(-50, Math.min(100, rate));
  return bounded === 0 ? 0 : bounded;
}

export function buildOpenAiTtsUrl(baseUrl?: string | null): string {
  let clean = (baseUrl ?? OPENAI_DEFAULT_TTS_BASE_URL).trim().replace(/\/+$/, '');
  if (!clean) {
    clean = OPENAI_DEFAULT_TTS_BASE_URL;
  }
  if (clean.endsWith('/audio/speech')) {
    return clean;
  }
  if (
    clean.endsWith('/v1') ||
    clean.includes('/api/v') ||
    clean.includes('/api/plan/v')
  ) {
    return `${clean}/audio/speech`;
  }
  return `${clean}/v1/audio/speech`;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Parse Volcengine OpenSpeech TTS v3 unidirectional NDJSON response into raw audio bytes.
 * Mirrors `parse_volcengine_ndjson_audio` in `companion/src/videosider_companion/tts.py`.
 */
export function parseVolcengineNdjsonAudio(rawText: string): Uint8Array {
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  let errorCode: number | null = null;
  let errorMessage = '';

  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let obj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }
      obj = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const code = obj.code;
    if (typeof code === 'number' && Number.isInteger(code) && code !== 0 && code !== 20000000) {
      errorCode = code;
      errorMessage = String(obj.message ?? obj.error ?? '');
    }

    const b64Data = obj.data;
    if (typeof b64Data === 'string' && b64Data.length > 0) {
      try {
        const decoded = decodeBase64ToUint8Array(b64Data);
        chunks.push(decoded);
        totalLength += decoded.byteLength;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`火山豆包 TTS 返回的音频 Base64 解码失败: ${msg}`);
      }
    }
  }

  if (errorCode !== null && chunks.length === 0) {
    throw new TtsClientError(
      `火山豆包 TTS 合成失败 (code=${errorCode}): ${errorMessage || '请检查 API Key 与音色 ID'}`
    );
  }

  if (totalLength === 0) {
    const detail = errorCode !== null ? ` (code=${errorCode}: ${errorMessage})` : '';
    throw new Error(`火山豆包 TTS 未返回音频数据${detail}`);
  }

  const audio = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return audio;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Deterministic non-crypto fallback only if WebCrypto subtle is absent in an unusual runtime
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < encoded.length; i++) {
    h1 = Math.imul(h1 ^ encoded[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ encoded[i], 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export async function buildTtsCacheKey(params: {
  provider: string;
  baseUrl: string;
  model: string;
  voice: string;
  speed: number;
  format: TtsAudioFormat;
  text: string;
}): Promise<string> {
  const canonical = JSON.stringify({
    baseUrl: params.baseUrl.trim(),
    format: params.format,
    model: params.model.trim(),
    provider: params.provider.trim().toLowerCase(),
    speed: Math.round((Number.isFinite(params.speed) ? params.speed : 1.0) * 100) / 100,
    text: params.text.trim(),
    voice: params.voice.trim(),
  });
  return sha256Hex(canonical);
}

export function buildTtsCacheUrl(hashHex: string, audioFormat: TtsAudioFormat): string {
  const ext = audioFormat === 'wav' ? 'wav' : 'mp3';
  return `${TTS_CACHE_ORIGIN}/${hashHex}.${ext}`;
}

/**
 * Bounded async audio cache backed by Chrome MV3 Service Worker Cache API (`caches.open`),
 * keeping audio completely out of `chrome.storage.local` and off the main thread.
 * Gracefully falls back to a tiny bounded in-memory Map if `caches` is unavailable.
 */
export class TtsAudioCache {
  private readonly cacheName: string;
  private readonly maxEntries: number;
  private readonly cacheStorage: CacheStorage | null;
  private readonly memoryFallback = new Map<string, TtsCacheEntry>();

  constructor(options?: {
    cacheName?: string;
    maxEntries?: number;
    cacheStorage?: CacheStorage | null;
  }) {
    this.cacheName = options?.cacheName ?? TTS_CACHE_NAME;
    this.maxEntries = Math.max(1, options?.maxEntries ?? TTS_CACHE_MAX_ENTRIES);
    this.cacheStorage =
      options?.cacheStorage !== undefined
        ? options.cacheStorage
        : typeof globalThis.caches !== 'undefined'
          ? globalThis.caches
          : null;
  }

  private async openCache(): Promise<Cache | null> {
    if (!this.cacheStorage || typeof this.cacheStorage.open !== 'function') {
      return null;
    }
    try {
      return await this.cacheStorage.open(this.cacheName);
    } catch {
      return null;
    }
  }

  async get(cacheUrl: string): Promise<TtsCacheEntry | null> {
    const cache = await this.openCache();
    if (cache) {
      try {
        const resp = await cache.match(cacheUrl);
        if (!resp) return null;
        const buf = await resp.arrayBuffer();
        if (buf.byteLength === 0) return null;
        return {
          bytes: new Uint8Array(buf),
          contentType: resp.headers.get('content-type') || 'audio/mpeg',
        };
      } catch {
        // Fall through to in-memory fallback
      }
    }

    const memHit = this.memoryFallback.get(cacheUrl);
    if (!memHit || memHit.bytes.byteLength === 0) return null;
    return {
      bytes: new Uint8Array(memHit.bytes),
      contentType: memHit.contentType,
    };
  }

  async set(cacheUrl: string, bytes: Uint8Array, contentType: string): Promise<void> {
    if (bytes.byteLength === 0) return;

    const cache = await this.openCache();
    if (cache) {
      try {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const resp = new Response(copy.buffer, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(copy.byteLength),
            'X-VideoSider-Cached-At': String(Date.now()),
          },
        });
        await cache.put(cacheUrl, resp);
        await this.evictOverflow(cache);
        return;
      } catch {
        // Fall through to in-memory fallback
      }
    }

    if (this.memoryFallback.has(cacheUrl)) {
      this.memoryFallback.delete(cacheUrl);
    }
    this.memoryFallback.set(cacheUrl, {
      bytes: new Uint8Array(bytes),
      contentType,
    });
    while (this.memoryFallback.size > this.maxEntries) {
      const oldestKey = this.memoryFallback.keys().next().value;
      if (oldestKey === undefined) break;
      this.memoryFallback.delete(oldestKey);
    }
  }

  private async evictOverflow(cache: Cache): Promise<void> {
    const keys = await cache.keys();
    if (keys.length <= this.maxEntries) return;
    const excess = keys.slice(0, keys.length - this.maxEntries);
    await Promise.all(excess.map((req) => cache.delete(req)));
  }

  async clear(): Promise<void> {
    this.memoryFallback.clear();
    if (this.cacheStorage && typeof this.cacheStorage.delete === 'function') {
      try {
        await this.cacheStorage.delete(this.cacheName);
      } catch {
        // Ignore
      }
    }
  }
}

export const defaultTtsAudioCache = new TtsAudioCache();

export async function synthesizeVolcengineTts(
  params: {
    text: string;
    apiKey: string;
    baseUrl?: string;
    model?: string;
    voice?: string;
    speed?: number;
    audioFormat?: TtsAudioFormat;
  },
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<Uint8Array> {
  const cleanKey = (params.apiKey ?? '').trim();
  if (!cleanKey) {
    throw new TtsClientError('火山豆包 TTS 需要填写 API Key');
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TTS_DEFAULT_TIMEOUT_MS;
  const audioFormat: TtsAudioFormat = params.audioFormat === 'wav' ? 'wav' : 'mp3';
  const url = resolveVolcengineTtsUrl(params.baseUrl);
  const resourceId = resolveVolcengineTtsResourceId(params.model);
  const speaker = (params.voice ?? '').trim() || VOLCENGINE_DEFAULT_TTS_VOICE;
  const speechRate = speedToVolcengineSpeechRate(params.speed ?? 1.0);

  const payload = {
    user: { uid: 'videosider' },
    req_params: {
      text: params.text.trim(),
      speaker,
      audio_params: {
        format: audioFormat,
        sample_rate: 24000,
        speech_rate: speechRate,
      },
    },
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Key': cleanKey,
    'X-Api-Resource-Id': resourceId,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('火山豆包 TTS 请求超时，请稍后重试');
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`火山豆包 TTS 网络错误: ${msg}`);
  } finally {
    clearTimeout(timer);
  }

  if (resp.status === 401 || resp.status === 403) {
    const detail = (await resp.text().catch(() => '')).trim().slice(0, 260);
    throw new TtsClientError(
      `火山豆包 TTS 认证失败 (HTTP ${resp.status})，请检查 API Key 与权限: ${detail || resp.statusText}`
    );
  }
  if (resp.status === 400 || resp.status === 404) {
    const detail = (await resp.text().catch(() => '')).trim().slice(0, 260);
    throw new TtsClientError(
      `火山豆包 TTS 认证或参数错误 (HTTP ${resp.status}): ${detail || resp.statusText}`
    );
  }
  if (resp.status >= 400) {
    const detail = (await resp.text().catch(() => '')).trim().slice(0, 260);
    throw new Error(
      `火山豆包 TTS 服务异常 (HTTP ${resp.status}): ${detail || resp.statusText}`
    );
  }

  const rawText = await resp.text();
  return parseVolcengineNdjsonAudio(rawText);
}

export async function synthesizeOpenAiTts(
  params: {
    text: string;
    apiKey: string;
    baseUrl?: string;
    model?: string;
    voice?: string;
    speed?: number;
    audioFormat?: TtsAudioFormat;
  },
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<Uint8Array> {
  const cleanKey = (params.apiKey ?? '').trim();
  if (!cleanKey) {
    throw new TtsClientError('OpenAI 兼容 TTS 需要填写 API Key');
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? TTS_DEFAULT_TIMEOUT_MS;
  const audioFormat: TtsAudioFormat = params.audioFormat === 'wav' ? 'wav' : 'mp3';
  const url = buildOpenAiTtsUrl(params.baseUrl);
  const rawSpeed = Number.isFinite(params.speed) ? (params.speed as number) : 1.0;
  const clampedSpeed = Math.max(0.25, Math.min(4.0, rawSpeed));

  const payload = {
    model: (params.model ?? '').trim() || OPENAI_DEFAULT_TTS_MODEL,
    input: params.text.trim(),
    voice: (params.voice ?? '').trim() || OPENAI_DEFAULT_TTS_VOICE,
    response_format: audioFormat,
    speed: clampedSpeed,
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cleanKey}`,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('OpenAI TTS 请求超时，请稍后重试');
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`OpenAI TTS 网络错误: ${msg}`);
  } finally {
    clearTimeout(timer);
  }

  if (resp.status === 401 || resp.status === 403) {
    const detail = (await resp.text().catch(() => '')).trim().slice(0, 260);
    throw new TtsClientError(
      `OpenAI TTS 认证失败 (HTTP ${resp.status})，请检查 API Key: ${detail || resp.statusText}`
    );
  }
  if (resp.status === 400 || resp.status === 404) {
    const detail = (await resp.text().catch(() => '')).trim().slice(0, 260);
    throw new TtsClientError(
      `OpenAI TTS 认证或参数错误 (HTTP ${resp.status}): ${detail || resp.statusText}`
    );
  }
  if (resp.status >= 400) {
    const detail = (await resp.text().catch(() => '')).trim().slice(0, 260);
    throw new Error(
      `OpenAI TTS 服务异常 (HTTP ${resp.status}): ${detail || resp.statusText}`
    );
  }

  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength === 0) {
    throw new Error('OpenAI TTS 未返回音频内容');
  }
  return bytes;
}

export async function synthesizeCloudTts(
  params: TtsSynthesizeParams,
  options?: TtsClientOptions
): Promise<TtsSynthesizeResult> {
  const cleanText = (params.text ?? '').trim();
  if (!cleanText) {
    throw new TtsClientError('TTS 文本不能为空');
  }
  if (cleanText.length > TTS_MAX_TEXT_LENGTH) {
    throw new TtsClientError(`单次 TTS 文本过长（最多 ${TTS_MAX_TEXT_LENGTH} 字）`);
  }

  const cleanKey = (params.apiKey ?? '').trim();
  if (!cleanKey) {
    throw new TtsClientError(
      params.provider === 'openai'
        ? 'OpenAI 兼容 TTS 需要填写 API Key'
        : '火山豆包 TTS 需要填写 API Key'
    );
  }

  const audioFormat: TtsAudioFormat = params.format === 'wav' ? 'wav' : 'mp3';
  const contentType = mediaTypeForFormat(audioFormat);
  const speed = Number.isFinite(params.speed) ? (params.speed as number) : 1.0;

  const isOpenAi = params.provider === 'openai';
  const effBaseUrl = isOpenAi
    ? buildOpenAiTtsUrl(params.baseUrl)
    : resolveVolcengineTtsUrl(params.baseUrl);
  const effModel = isOpenAi
    ? (params.model ?? '').trim() || OPENAI_DEFAULT_TTS_MODEL
    : resolveVolcengineTtsResourceId(params.model);
  const effVoice = isOpenAi
    ? (params.voice ?? '').trim() || OPENAI_DEFAULT_TTS_VOICE
    : (params.voice ?? '').trim() || VOLCENGINE_DEFAULT_TTS_VOICE;

  const cache = options?.cache ?? defaultTtsAudioCache;
  const hash = await buildTtsCacheKey({
    provider: params.provider,
    baseUrl: effBaseUrl,
    model: effModel,
    voice: effVoice,
    speed,
    format: audioFormat,
    text: cleanText,
  });
  const cacheUrl = buildTtsCacheUrl(hash, audioFormat);

  const cached = await cache.get(cacheUrl);
  if (cached) {
    return {
      audioBytes: cached.bytes,
      audioBase64: uint8ArrayToBase64(cached.bytes),
      contentType: cached.contentType || contentType,
      cacheStatus: 'hit',
    };
  }

  const audioBytes = isOpenAi
    ? await synthesizeOpenAiTts(
        {
          text: cleanText,
          apiKey: cleanKey,
          baseUrl: params.baseUrl,
          model: params.model,
          voice: params.voice,
          speed,
          audioFormat,
        },
        options
      )
    : await synthesizeVolcengineTts(
        {
          text: cleanText,
          apiKey: cleanKey,
          baseUrl: params.baseUrl,
          model: params.model,
          voice: params.voice,
          speed,
          audioFormat,
        },
        options
      );

  // Best-effort cache write — never fail playback if storage quota or Cache API rejects
  await cache.set(cacheUrl, audioBytes, contentType).catch(() => {});

  return {
    audioBytes,
    audioBase64: uint8ArrayToBase64(audioBytes),
    contentType,
    cacheStatus: 'miss',
  };
}
