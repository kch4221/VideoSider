import type { ChatImageAttachment, LlmMessage, ProviderProfile } from './types';

export interface SseParseResult {
  delta?: string;
  done?: boolean;
  error?: string;
}

export interface ParsedBase64Image {
  mimeType: string;
  data: string;
}

/**
 * Parse a `data:image/...;base64,...` data URL into its MIME type and raw base64 payload.
 */
export function parseBase64DataUrl(dataUrl: string): ParsedBase64Image | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  const mimeType = match[1].trim() || 'image/jpeg';
  const data = match[2].replace(/\s+/g, '');
  if (!data) return null;
  return { mimeType, data };
}

function getValidImages(images?: ChatImageAttachment[]): ChatImageAttachment[] {
  if (!Array.isArray(images) || images.length === 0) return [];
  return images.filter((img) => Boolean(img && typeof img.dataUrl === 'string' && img.dataUrl.startsWith('data:image/')));
}

export type OpenAIMessagePayload = {
  role: 'system' | 'user' | 'assistant';
  content:
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
};

export function formatOpenAIMessages(messages: LlmMessage[]): OpenAIMessagePayload[] {
  return messages.map((m) => {
    const imgs = m.role === 'user' ? getValidImages(m.images) : [];
    if (imgs.length === 0) {
      return { role: m.role, content: m.content };
    }
    return {
      role: m.role,
      content: [
        { type: 'text', text: m.content },
        ...imgs.map((img) => ({
          type: 'image_url' as const,
          image_url: { url: img.dataUrl },
        })),
      ],
    };
  });
}

export type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      source: {
        type: 'base64';
        media_type: string;
        data: string;
      };
    };

export function formatAnthropicPayloadMessages(messages: LlmMessage[]): {
  system: string | undefined;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicContentBlock[] }>;
} {
  const systemParts: string[] = [];
  const chatMessages: Array<{
    role: 'user' | 'assistant';
    content: string | AnthropicContentBlock[];
  }> = [];

  for (const m of messages) {
    if (m.role === 'system') {
      systemParts.push(m.content);
      continue;
    }
    const imgs = m.role === 'user' ? getValidImages(m.images) : [];
    const parsedImages = imgs
      .map((img) => parseBase64DataUrl(img.dataUrl))
      .filter((item): item is ParsedBase64Image => item !== null);

    if (parsedImages.length === 0) {
      chatMessages.push({ role: m.role, content: m.content });
    } else {
      chatMessages.push({
        role: m.role,
        content: [
          ...parsedImages.map((img) => ({
            type: 'image' as const,
            source: {
              type: 'base64' as const,
              media_type: img.mimeType,
              data: img.data,
            },
          })),
          { type: 'text' as const, text: m.content },
        ],
      });
    }
  }

  return {
    system: systemParts.join('\n\n') || undefined,
    messages: chatMessages,
  };
}

export type GeminiPartPayload =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export function formatGeminiContents(messages: LlmMessage[]): {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: 'user' | 'model'; parts: GeminiPartPayload[] }>;
} {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPartPayload[] }> = [];

  for (const m of messages) {
    if (m.role === 'system') {
      systemParts.push(m.content);
      continue;
    }
    const imgs = m.role === 'user' ? getValidImages(m.images) : [];
    const parsedImages = imgs
      .map((img) => parseBase64DataUrl(img.dataUrl))
      .filter((item): item is ParsedBase64Image => item !== null);

    const parts: GeminiPartPayload[] = [
      ...parsedImages.map((img) => ({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      })),
      { text: m.content },
    ];

    contents.push({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts,
    });
  }

  return {
    ...(systemParts.length > 0
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } }
      : {}),
    contents,
  };
}

/**
 * Detect whether an LLM API error indicates that the selected model does not support
 * image/vision/multimodal inputs (e.g. text-only DeepSeek / OpenAI-compat / Gemini / Anthropic models).
 */
export function isVisionUnsupportedError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) return false;
  const msg = errorMessage.toLowerCase();

  const patterns: RegExp[] = [
    /unknown variant [`'"]?image_url[`'"]?/i,
    /image_url.{0,80}(not supported|unsupported|invalid|expected|unknown|cannot|deserialize|not allowed|must be)/i,
    /(not supported|unsupported|invalid|unknown|cannot).{0,60}image_url/i,
    /(does not|doesn't|not)\s+support\s+(image|images|vision|multimodal|media|file)/i,
    /(image|images|vision|multimodal|inline_?data)\s+(input|inputs|content|attachments?)?\s*(is\s+|are\s+)?(not supported|unsupported|not allowed|disabled)/i,
    /unsupported\s+(content|media|input)\s+type.{0,40}image/i,
    /messages\.\d+\.content.{0,80}(expected a string|must be a string|string)/i,
    /cannot\s+(read|process|accept)\s+image/i,
    /only\s+supports?\s+text/i,
    /不支持.{0,6}(图片|图像|视觉|多模态|截图)/,
    /(图片|图像|视觉|多模态).{0,6}不支持/,
  ];

  return patterns.some((re) => re.test(msg));
}

export const VOLCENGINE_ARK_PROVIDER_ID = 'volcengine-ark';
export const DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL =
  'https://ark.cn-beijing.volces.com/api/plan/v3';
export const DEFAULT_VOLCENGINE_ARK_LLM_MODEL = 'ark-code-latest';
export const DEFAULT_VOLCENGINE_ARK_STT_MODEL = 'doubao-seed-asr-2.0';
export const VOLCENGINE_ARK_LLM_PRESET_MODELS: readonly string[] = [
  'ark-code-latest',
  'doubao-seed-2.0-pro',
  'doubao-seed-2.0-mini',
  'deepseek-v4-flash',
] as const;

export function isVolcengineArkEndpoint(url: string | undefined | null): boolean {
  return (url ?? '').trim().toLowerCase().includes('volces.com');
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function buildOpenAIEndpoint(baseUrl: string, path: 'chat/completions' | 'models', isMagpie: boolean): string {
  const clean = normalizeBaseUrl(baseUrl);
  if (isMagpie) {
    const root = clean.endsWith('/v1') ? clean.slice(0, -3) : clean;
    return `${root}/v1/${path}`;
  }
  // If user already supplied /v1 or /v2 or /openai/v1 or custom version segment, append directly
  if (/\/v\d+(?:alpha|beta)?$/i.test(clean)) {
    return `${clean}/${path}`;
  }
  return `${clean}/v1/${path}`;
}

export function parseOpenAISseLine(rawLine: string): SseParseResult | null {
  const line = rawLine.trim();
  if (!line || line.startsWith(':')) return null;
  if (!line.startsWith('data:')) return null;
  const payload = line.slice(5).trim();
  if (!payload) return null;
  if (payload === '[DONE]') {
    return { done: true };
  }
  try {
    const json = JSON.parse(payload) as {
      error?: { message?: string };
      choices?: Array<{
        delta?: { content?: string | null; reasoning_content?: string | null };
        finish_reason?: string | null;
      }>;
    };
    if (json.error?.message) {
      return { error: json.error.message };
    }
    const choice = json.choices?.[0];
    const delta = choice?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      return { delta };
    }
    if (choice?.finish_reason === 'stop' || choice?.finish_reason === 'length') {
      return { done: true };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseAnthropicSseEvent(eventType: string, rawData: string): SseParseResult | null {
  const payload = rawData.trim();
  if (!payload) return null;
  try {
    const json = JSON.parse(payload) as {
      type?: string;
      delta?: { type?: string; text?: string };
      error?: { message?: string };
    };
    const kind = eventType || json.type || '';
    if (kind === 'error' || json.type === 'error') {
      return { error: json.error?.message || 'Anthropic stream error' };
    }
    if (kind === 'content_block_delta' || json.type === 'content_block_delta') {
      if (json.delta?.type === 'text_delta' && typeof json.delta.text === 'string') {
        return { delta: json.delta.text };
      }
    }
    if (kind === 'message_stop' || json.type === 'message_stop') {
      return { done: true };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseGeminiSseLine(rawLine: string): SseParseResult | null {
  const line = rawLine.trim();
  if (!line || !line.startsWith('data:')) return null;
  const payload = line.slice(5).trim();
  if (!payload) return null;
  try {
    const json = JSON.parse(payload) as {
      error?: { message?: string };
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        finishReason?: string;
      }>;
    };
    if (json.error?.message) {
      return { error: json.error.message };
    }
    const parts = json.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const text = parts.map((p) => p.text ?? '').join('');
      if (text.length > 0) {
        return { delta: text };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function readErrorBody(resp: Response): Promise<string> {
  try {
    const text = await resp.text();
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      if (typeof parsed.error === 'string') return parsed.error;
      if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) return parsed.error.message;
      if (parsed.message) return parsed.message;
    } catch {
      // plain text fallback
    }
    return text.slice(0, 300) || `HTTP ${resp.status}`;
  } catch {
    return `HTTP ${resp.status}`;
  }
}

export interface StreamCallbacks {
  onDelta: (text: string) => void;
  onDone: () => void;
  onError: (message: string) => void;
}

export async function streamChatCompletion(
  provider: ProviderProfile,
  messages: LlmMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  if (!provider.model.trim()) {
    callbacks.onError('请先在设置中选择或输入一个模型 ID');
    return;
  }

  try {
    if (provider.type === 'magpie' || provider.type === 'openai-compatible') {
      await streamOpenAICompatible(provider, messages, callbacks, signal);
    } else if (provider.type === 'anthropic') {
      await streamAnthropic(provider, messages, callbacks, signal);
    } else if (provider.type === 'gemini') {
      await streamGemini(provider, messages, callbacks, signal);
    } else {
      callbacks.onError(`不支持的提供商类型: ${provider.type}`);
    }
  } catch (err) {
    if (signal?.aborted) {
      callbacks.onDone();
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    callbacks.onError(msg);
  }
}

async function streamOpenAICompatible(
  provider: ProviderProfile,
  messages: LlmMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const url = buildOpenAIEndpoint(provider.baseUrl, 'chat/completions', provider.type === 'magpie');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: provider.model.trim(),
      messages: formatOpenAIMessages(messages),
      stream: true,
    }),
    signal,
  });

  if (!resp.ok) {
    const errText = await readErrorBody(resp);
    if (provider.type === 'magpie' && (resp.status === 401 || resp.status === 403)) {
      callbacks.onError(
        `Magpie 网关鉴权失败 (${resp.status})：请运行 \`magpie gateway-key add videosider\` 并将密钥填入设置。详情：${errText}`
      );
      return;
    }
    callbacks.onError(`请求失败 (${resp.status}): ${errText}`);
    return;
  }

  if (!resp.body) {
    callbacks.onError('响应流为空');
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const parsed = parseOpenAISseLine(line);
        if (!parsed) continue;
        if (parsed.error) {
          callbacks.onError(parsed.error);
          return;
        }
        if (parsed.delta) {
          callbacks.onDelta(parsed.delta);
        }
        if (parsed.done) {
          finished = true;
          break;
        }
      }
    }

    if (!finished && buffer.trim()) {
      const parsed = parseOpenAISseLine(buffer);
      if (parsed?.delta) callbacks.onDelta(parsed.delta);
      if (parsed?.error) {
        callbacks.onError(parsed.error);
        return;
      }
    }

    callbacks.onDone();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function streamAnthropic(
  provider: ProviderProfile,
  messages: LlmMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const base = normalizeBaseUrl(provider.baseUrl || 'https://api.anthropic.com');
  const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;

  const { system, messages: chatMessages } = formatAnthropicPayloadMessages(messages);

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': provider.apiKey.trim(),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: provider.model.trim(),
      max_tokens: 4096,
      system,
      messages: chatMessages,
      stream: true,
    }),
    signal,
  });

  if (!resp.ok) {
    callbacks.onError(`Anthropic 请求失败 (${resp.status}): ${await readErrorBody(resp)}`);
    return;
  }
  if (!resp.body) {
    callbacks.onError('Anthropic 响应流为空');
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          currentEvent = '';
          continue;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
          continue;
        }
        if (line.startsWith('data:')) {
          const parsed = parseAnthropicSseEvent(currentEvent, line.slice(5));
          if (!parsed) continue;
          if (parsed.error) {
            callbacks.onError(parsed.error);
            return;
          }
          if (parsed.delta) callbacks.onDelta(parsed.delta);
          if (parsed.done) {
            callbacks.onDone();
            return;
          }
        }
      }
    }

    callbacks.onDone();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function streamGemini(
  provider: ProviderProfile,
  messages: LlmMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const base = normalizeBaseUrl(provider.baseUrl || 'https://generativelanguage.googleapis.com');
  const model = provider.model.trim().replace(/^models\//, '');
  const versionPrefix = /\/v\d+(?:alpha|beta)?$/i.test(base) ? base : `${base}/v1beta`;
  const url = `${versionPrefix}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

  const { systemInstruction, contents } = formatGeminiContents(messages);

  const body: Record<string, unknown> = { contents };
  if (systemInstruction) {
    body.systemInstruction = systemInstruction;
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': provider.apiKey.trim(),
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!resp.ok) {
    callbacks.onError(`Gemini 请求失败 (${resp.status}): ${await readErrorBody(resp)}`);
    return;
  }
  if (!resp.body) {
    callbacks.onError('Gemini 响应流为空');
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const parsed = parseGeminiSseLine(line);
        if (!parsed) continue;
        if (parsed.error) {
          callbacks.onError(parsed.error);
          return;
        }
        if (parsed.delta) callbacks.onDelta(parsed.delta);
      }
    }

    if (buffer.trim()) {
      const parsed = parseGeminiSseLine(buffer);
      if (parsed?.delta) callbacks.onDelta(parsed.delta);
    }

    callbacks.onDone();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface FetchModelsResult {
  models: string[];
  latencyMs: number;
  authRequiredHint?: boolean;
}

export async function fetchProviderModels(provider: ProviderProfile): Promise<FetchModelsResult> {
  const startedAt = Date.now();

  if (provider.type === 'magpie' || provider.type === 'openai-compatible') {
    const url = buildOpenAIEndpoint(provider.baseUrl, 'models', provider.type === 'magpie');
    const headers: Record<string, string> = {};
    if (provider.apiKey.trim()) {
      headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
    }
    const resp = await fetch(url, { method: 'GET', headers });
    if (!resp.ok) {
      if (provider.type === 'magpie' && (resp.status === 401 || resp.status === 403)) {
        throw new Error(
          `Magpie 网关需要鉴权密钥 (${resp.status})。请运行 magpie gateway-key add videosider 并在设置中填入密钥。`
        );
      }
      throw new Error(`连接失败 (${resp.status}): ${await readErrorBody(resp)}`);
    }
    const json = (await resp.json()) as { data?: Array<{ id?: string }> };
    const models = (json.data ?? [])
      .map((item) => item.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .sort((a, b) => a.localeCompare(b));

    return { models, latencyMs: Date.now() - startedAt };
  }

  if (provider.type === 'anthropic') {
    const base = normalizeBaseUrl(provider.baseUrl || 'https://api.anthropic.com');
    const url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'x-api-key': provider.apiKey.trim(),
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    });
    if (!resp.ok) {
      throw new Error(`Anthropic 连接失败 (${resp.status}): ${await readErrorBody(resp)}`);
    }
    const json = (await resp.json()) as { data?: Array<{ id?: string }> };
    const models = (json.data ?? [])
      .map((item) => item.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    return { models, latencyMs: Date.now() - startedAt };
  }

  if (provider.type === 'gemini') {
    const base = normalizeBaseUrl(provider.baseUrl || 'https://generativelanguage.googleapis.com');
    const versionPrefix = /\/v\d+(?:alpha|beta)?$/i.test(base) ? base : `${base}/v1beta`;
    const url = `${versionPrefix}/models`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'x-goog-api-key': provider.apiKey.trim(),
      },
    });
    if (!resp.ok) {
      throw new Error(`Gemini 连接失败 (${resp.status}): ${await readErrorBody(resp)}`);
    }
    const json = (await resp.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const models = (json.models ?? [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => (m.name ?? '').replace(/^models\//, ''))
      .filter((id) => id.length > 0)
      .sort((a, b) => a.localeCompare(b));
    return { models, latencyMs: Date.now() - startedAt };
  }

  throw new Error(`不支持的提供商类型: ${provider.type}`);
}
