import { describe, expect, it, vi } from 'vitest';
import {
  buildOpenAIEndpoint,
  DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
  formatAnthropicPayloadMessages,
  formatGeminiContents,
  formatOpenAIMessages,
  isVisionUnsupportedError,
  isVolcengineArkEndpoint,
  parseAnthropicSseEvent,
  parseGeminiSseLine,
  parseOpenAISseLine,
  streamChatCompletion,
} from '../llm';
import type { LlmMessage, ProviderProfile } from '../types';

function makeSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('SSE parsers', () => {
  it('parses OpenAI / Magpie SSE lines', () => {
    expect(parseOpenAISseLine('data: {"choices":[{"delta":{"content":"你好"}}]}')).toEqual({
      delta: '你好',
    });
    expect(parseOpenAISseLine('data: [DONE]')).toEqual({ done: true });
    expect(parseOpenAISseLine(': keep-alive')).toBeNull();
    expect(parseOpenAISseLine('data: {"error":{"message":"rate limit"}}')).toEqual({
      error: 'rate limit',
    });
  });

  it('parses Anthropic SSE events', () => {
    expect(
      parseAnthropicSseEvent(
        'content_block_delta',
        '{"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude 回复"}}'
      )
    ).toEqual({ delta: 'Claude 回复' });
    expect(parseAnthropicSseEvent('message_stop', '{"type":"message_stop"}')).toEqual({
      done: true,
    });
    expect(
      parseAnthropicSseEvent('error', '{"type":"error","error":{"message":"overloaded"}}')
    ).toEqual({ error: 'overloaded' });
  });

  it('parses Gemini SSE lines', () => {
    expect(
      parseGeminiSseLine(
        'data: {"candidates":[{"content":{"parts":[{"text":"Gemini "},{"text":"输出"}]}}]}'
      )
    ).toEqual({ delta: 'Gemini 输出' });
  });
});

describe('streamChatCompletion', () => {
  it('streams Magpie without Authorization header when apiKey is empty', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      makeSseResponse([
        'data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"第二段"}}]}\n\n',
        'data: [DONE]\n\n',
      ])
    );
    vi.stubGlobal('fetch', fetchSpy);

    const provider: ProviderProfile = {
      id: 'magpie',
      name: 'Magpie',
      type: 'magpie',
      baseUrl: 'http://127.0.0.1:3425',
      apiKey: '',
      model: 'mirabobio/deepseek/deepseek-flash',
    };

    const deltas: string[] = [];
    let doneCalled = false;
    await streamChatCompletion(provider, [{ role: 'user', content: 'hi' }], {
      onDelta: (t) => deltas.push(t),
      onDone: () => {
        doneCalled = true;
      },
      onError: (e) => {
        throw new Error(e);
      },
    });

    expect(deltas.join('')).toBe('第一段第二段');
    expect(doneCalled).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:3425/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('streams Anthropic native endpoint with x-api-key and system prompt', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      makeSseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"总结如下"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ])
    );
    vi.stubGlobal('fetch', fetchSpy);

    const provider: ProviderProfile = {
      id: 'anthropic',
      name: 'Anthropic',
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'test-key',
      model: 'claude-sonnet-4-20250514',
    };

    const deltas: string[] = [];
    await streamChatCompletion(
      provider,
      [
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '总结视频' },
      ],
      {
        onDelta: (t) => deltas.push(t),
        onDone: () => {},
        onError: (e) => {
          throw new Error(e);
        },
      }
    );

    expect(deltas.join('')).toBe('总结如下');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('test-key');
    const body = JSON.parse(init.body as string);
    expect(body.system).toBe('你是助手');
    expect(body.messages).toEqual([{ role: 'user', content: '总结视频' }]);
    vi.unstubAllGlobals();
  });

  it('streams Gemini native endpoint with x-goog-api-key', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      makeSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"要点一"}]}}]}\n\n',
      ])
    );
    vi.stubGlobal('fetch', fetchSpy);

    const provider: ProviderProfile = {
      id: 'gemini',
      name: 'Gemini',
      type: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'gem-key',
      model: 'gemini-2.5-flash',
    };

    const deltas: string[] = [];
    await streamChatCompletion(
      provider,
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
      {
        onDelta: (t) => deltas.push(t),
        onDone: () => {},
        onError: (e) => {
          throw new Error(e);
        },
      }
    );

    expect(deltas.join('')).toBe('要点一');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse'
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('gem-key');
    vi.unstubAllGlobals();
  });

  it('cancels and releases the stream reader on early error without leaking', async () => {
    let cancelCalled = false;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"error":{"message":"upstream boom"}}\n\n'));
        // Deliberately leave stream open to verify reader.cancel() is invoked
      },
      cancel() {
        cancelCalled = true;
      },
    });
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    );
    vi.stubGlobal('fetch', fetchSpy);

    const provider: ProviderProfile = {
      id: 'magpie',
      name: 'Magpie',
      type: 'magpie',
      baseUrl: 'http://127.0.0.1:3425',
      apiKey: '',
      model: 'test-model',
    };

    const errors: string[] = [];
    await streamChatCompletion(provider, [{ role: 'user', content: 'hi' }], {
      onDelta: () => {},
      onDone: () => {},
      onError: (e) => errors.push(e),
    });

    expect(errors).toEqual(['upstream boom']);
    expect(cancelCalled).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('Multimodal payload serialization & vision error detection', () => {
  const SAMPLE_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const MULTIMODAL_MESSAGES: LlmMessage[] = [
    { role: 'system', content: '你是视频助手' },
    { role: 'user', content: '上一句纯文本问题' },
    { role: 'assistant', content: '上一句回答' },
    {
      role: 'user',
      content: '请解释当前画面里的架构图',
      images: [{ dataUrl: SAMPLE_DATA_URL, timestampSec: 125 }],
    },
  ];

  it('formats OpenAI / Magpie multimodal messages with text + image_url parts while keeping text-only turns as plain strings', () => {
    const formatted = formatOpenAIMessages(MULTIMODAL_MESSAGES);
    expect(formatted[0]).toEqual({ role: 'system', content: '你是视频助手' });
    expect(formatted[1]).toEqual({ role: 'user', content: '上一句纯文本问题' });
    expect(formatted[3]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '请解释当前画面里的架构图' },
        { type: 'image_url', image_url: { url: SAMPLE_DATA_URL } },
      ],
    });
  });

  it('formats Anthropic native multimodal messages with base64 image source blocks before text', () => {
    const { system, messages } = formatAnthropicPayloadMessages(MULTIMODAL_MESSAGES);
    expect(system).toBe('你是视频助手');
    expect(messages[0]).toEqual({ role: 'user', content: '上一句纯文本问题' });
    expect(messages[2]).toEqual({
      role: 'user',
      content: [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/jpeg',
            data: '/9j/4AAQSkZJRgABAQAAAQABAAD/',
          },
        },
        { type: 'text', text: '请解释当前画面里的架构图' },
      ],
    });
  });

  it('formats Google Gemini native multimodal contents with inlineData + text parts', () => {
    const { systemInstruction, contents } = formatGeminiContents(MULTIMODAL_MESSAGES);
    expect(systemInstruction).toEqual({ parts: [{ text: '你是视频助手' }] });
    expect(contents[2]).toEqual({
      role: 'user',
      parts: [
        {
          inlineData: {
            mimeType: 'image/jpeg',
            data: '/9j/4AAQSkZJRgABAQAAAQABAAD/',
          },
        },
        { text: '请解释当前画面里的架构图' },
      ],
    });
  });

  it('detects text-only model vision errors across providers without false positives', () => {
    // DeepSeek text-only error
    expect(
      isVisionUnsupportedError(
        '请求失败 (400): Failed to deserialize the JSON body into the target type: messages[1]: unknown variant `image_url`, expected `text`'
      )
    ).toBe(true);
    // OpenAI-compatible vision unsupported
    expect(isVisionUnsupportedError('This model does not support image inputs.')).toBe(true);
    expect(isVisionUnsupportedError('Vision is not supported for deepseek-chat')).toBe(true);
    expect(isVisionUnsupportedError('messages.1.content: expected a string, got array')).toBe(true);
    // Chinese error message
    expect(isVisionUnsupportedError('该模型不支持多模态图片输入')).toBe(true);

    // Non-vision errors MUST NOT trigger false positives
    expect(isVisionUnsupportedError('请求失败 (401): Invalid API key')).toBe(false);
    expect(isVisionUnsupportedError('请求失败 (429): Rate limit exceeded')).toBe(false);
    expect(isVisionUnsupportedError('Failed to fetch')).toBe(false);
    expect(isVisionUnsupportedError(null)).toBe(false);
  });

  it('builds Volcengine Ark /api/plan/v3 OpenAI-compatible chat and models endpoints cleanly', () => {
    expect(isVolcengineArkEndpoint(DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL)).toBe(true);
    expect(isVolcengineArkEndpoint('https://api.openai.com/v1')).toBe(false);
    expect(buildOpenAIEndpoint(DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL, 'chat/completions', false)).toBe(
      'https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions'
    );
    expect(buildOpenAIEndpoint(DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL, 'models', false)).toBe(
      'https://ark.cn-beijing.volces.com/api/plan/v3/models'
    );
  });
});
