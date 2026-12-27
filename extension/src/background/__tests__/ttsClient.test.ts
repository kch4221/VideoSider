import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildOpenAiTtsUrl,
  buildTtsCacheKey,
  buildTtsCacheUrl,
  decodeBase64ToUint8Array,
  parseVolcengineNdjsonAudio,
  resolveVolcengineTtsResourceId,
  resolveVolcengineTtsUrl,
  speedToVolcengineSpeechRate,
  synthesizeCloudTts,
  synthesizeOpenAiTts,
  synthesizeVolcengineTts,
  TTS_CACHE_NAME,
  TTS_CACHE_ORIGIN,
  TtsAudioCache,
  TtsClientError,
  uint8ArrayToBase64,
  VOLCENGINE_DEFAULT_TTS_VOICE,
  VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL,
} from '../ttsClient';

function toBytes(str: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(str);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

function fromBytes(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function createMockCacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const openedNames: string[] = [];

  const getStore = (name: string) => {
    let store = stores.get(name);
    if (!store) {
      store = new Map<string, Response>();
      stores.set(name, store);
    }
    return store;
  };

  const cacheStorage = {
    open: vi.fn(async (name: string): Promise<Cache> => {
      openedNames.push(name);
      const store = getStore(name);
      return {
        match: async (req: RequestInfo | URL) => {
          const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
          const found = store.get(key);
          return found ? found.clone() : undefined;
        },
        put: async (req: RequestInfo | URL, resp: Response) => {
          const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
          store.set(key, resp.clone());
        },
        keys: async () => {
          return Array.from(store.keys()).map((u) => new Request(u));
        },
        delete: async (req: RequestInfo | URL) => {
          const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
          return store.delete(key);
        },
      } as unknown as Cache;
    }),
    delete: vi.fn(async (name: string) => stores.delete(name)),
    has: vi.fn(async (name: string) => stores.has(name)),
    keys: vi.fn(async () => Array.from(stores.keys())),
    match: vi.fn(async () => undefined),
  } as unknown as CacheStorage;

  return { cacheStorage, stores, openedNames };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Doubao TTS 2.0 protocol helpers (parity with companion/tts.py)', () => {
  it('resolves Volcengine TTS URL, resource ID, and speech_rate identically to tts.py', () => {
    expect(resolveVolcengineTtsUrl(undefined)).toBe(VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL);
    expect(resolveVolcengineTtsUrl('https://ark.cn-beijing.volces.com/api/plan/v3')).toBe(
      VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL
    );
    expect(
      resolveVolcengineTtsUrl('https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional/')
    ).toBe('https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional');

    expect(resolveVolcengineTtsResourceId('doubao-seed-tts-2.0')).toBe('seed-tts-2.0');
    expect(resolveVolcengineTtsResourceId('seed-tts-2.0')).toBe('seed-tts-2.0');
    expect(resolveVolcengineTtsResourceId('volc.service_type.10029')).toBe(
      'volc.service_type.10029'
    );

    expect(speedToVolcengineSpeechRate(1.0)).toBe(0);
    expect(speedToVolcengineSpeechRate(1.15)).toBe(15);
    expect(speedToVolcengineSpeechRate(0.5)).toBe(-50);
    expect(speedToVolcengineSpeechRate(2.5)).toBe(100);
  });

  it('builds OpenAI-compatible /audio/speech URLs across variants', () => {
    expect(buildOpenAiTtsUrl(undefined)).toBe('https://api.openai.com/v1/audio/speech');
    expect(buildOpenAiTtsUrl('https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/audio/speech'
    );
    expect(buildOpenAiTtsUrl('https://proxy.example.com')).toBe(
      'https://proxy.example.com/v1/audio/speech'
    );
    expect(buildOpenAiTtsUrl('https://proxy.example.com/custom/audio/speech')).toBe(
      'https://proxy.example.com/custom/audio/speech'
    );
    expect(buildOpenAiTtsUrl('https://ark.cn-beijing.volces.com/api/plan/v3/')).toBe(
      'https://ark.cn-beijing.volces.com/api/plan/v3/audio/speech'
    );
  });

  it('concatenates multi-chunk NDJSON base64 audio and surfaces upstream error codes clearly', () => {
    const chunk1 = uint8ArrayToBase64(toBytes('ID3-chunk-one-'));
    const chunk2 = uint8ArrayToBase64(toBytes('chunk-two-'));
    const chunk3 = uint8ArrayToBase64(toBytes('chunk-three'));

    const ndjson = [
      '',
      JSON.stringify({ code: 0, message: '', data: chunk1 }),
      'not-json-heartbeat',
      JSON.stringify({ code: 0, message: '', data: chunk2 }),
      JSON.stringify({ code: 0, message: '', data: chunk3 }),
      JSON.stringify({ code: 20000000, message: 'OK', data: null }),
    ].join('\n');

    const audio = parseVolcengineNdjsonAudio(ndjson);
    expect(fromBytes(audio)).toBe('ID3-chunk-one-chunk-two-chunk-three');

    const errPayload = JSON.stringify({ code: 55000000, message: 'resource mismatch' });
    expect(() => parseVolcengineNdjsonAudio(errPayload)).toThrow(TtsClientError);
    expect(() => parseVolcengineNdjsonAudio(errPayload)).toThrow(/55000000.*resource mismatch/);
  });
});

describe('Direct Cloud TTS HTTP synthesis', () => {
  it('sends exact Doubao TTS 2.0 request payload & headers and decodes multi-chunk MP3', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      const body = [
        JSON.stringify({ code: 0, message: '', data: uint8ArrayToBase64(toBytes('ID3volc-A')) }),
        JSON.stringify({ code: 0, message: '', data: uint8ArrayToBase64(toBytes('+volc-B')) }),
        JSON.stringify({ code: 20000000, message: 'OK' }),
      ].join('\n');
      return new Response(body, { status: 200 });
    });

    const audio = await synthesizeVolcengineTts(
      {
        text: '  前方高能喵！  ',
        apiKey: 'test-ark-placeholder',
        model: 'doubao-seed-tts-2.0',
        voice: undefined,
        speed: 1.1,
      },
      { fetchImpl: fakeFetch }
    );

    expect(fromBytes(audio)).toBe('ID3volc-A+volc-B');
    expect(capturedUrl).toBe(VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL);
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Api-Key': 'test-ark-placeholder',
      'X-Api-Resource-Id': 'seed-tts-2.0',
    });
    expect(JSON.parse(String(capturedInit?.body))).toEqual({
      user: { uid: 'videosider' },
      req_params: {
        text: '前方高能喵！',
        speaker: VOLCENGINE_DEFAULT_TTS_VOICE,
        audio_params: {
          format: 'mp3',
          sample_rate: 24000,
          speech_rate: 10,
        },
      },
    });
  });

  it('surfaces clear Chinese errors for missing API key, 401/403 auth errors, and 5xx errors', async () => {
    await expect(
      synthesizeVolcengineTts({ text: 'hello', apiKey: '   ' })
    ).rejects.toThrow(/需要填写 API Key/);

    const authFailFetch: typeof fetch = vi.fn(
      async () => new Response('invalid api key', { status: 401, statusText: 'Unauthorized' })
    );
    await expect(
      synthesizeVolcengineTts(
        { text: '测试', apiKey: 'bad-key' },
        { fetchImpl: authFailFetch }
      )
    ).rejects.toThrow(/认证失败 \(HTTP 401\)/);

    const serverFailFetch: typeof fetch = vi.fn(
      async () => new Response('upstream overloaded', { status: 503 })
    );
    await expect(
      synthesizeVolcengineTts(
        { text: '测试', apiKey: 'ok-key' },
        { fetchImpl: serverFailFetch }
      )
    ).rejects.toThrow(/服务异常 \(HTTP 503\)/);
  });

  it('synthesizes OpenAI-compatible /audio/speech binary audio cleanly', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const rawMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x7f, 0xaa]);

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(rawMp3.buffer, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    });

    const audio = await synthesizeOpenAiTts(
      {
        text: 'Hello companion',
        apiKey: 'sk-test-placeholder',
        baseUrl: 'https://api.openai.com/v1',
        model: 'tts-1',
        voice: 'nova',
        speed: 1.05,
      },
      { fetchImpl: fakeFetch }
    );

    expect(Array.from(audio)).toEqual(Array.from(rawMp3));
    expect(capturedUrl).toBe('https://api.openai.com/v1/audio/speech');
    expect(capturedInit?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-test-placeholder',
    });
    expect(JSON.parse(String(capturedInit?.body))).toEqual({
      model: 'tts-1',
      input: 'Hello companion',
      voice: 'nova',
      response_format: 'mp3',
      speed: 1.05,
    });
  });
});

describe('Bounded Cache API audio cache (zero chrome.storage.local usage)', () => {
  it('hashes parameters with SHA-256, serves Cache API hits without extra fetch, and evicts oldest entries', async () => {
    const { cacheStorage, stores, openedNames } = createMockCacheStorage();
    const cache = new TtsAudioCache({ cacheStorage, maxEntries: 2 });

    const storageLocalSet = vi.fn();
    vi.stubGlobal('chrome', {
      storage: { local: { set: storageLocalSet, get: vi.fn() } },
    });

    const hash = await buildTtsCacheKey({
      provider: 'volcengine',
      baseUrl: VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL,
      model: 'seed-tts-2.0',
      voice: VOLCENGINE_DEFAULT_TTS_VOICE,
      speed: 1.0,
      format: 'mp3',
      text: '第一句缓存测试',
    });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(buildTtsCacheUrl(hash, 'mp3')).toBe(`${TTS_CACHE_ORIGIN}/${hash}.mp3`);

    let fetchCalls = 0;
    const fakeFetch: typeof fetch = vi.fn(async (_url, init) => {
      fetchCalls += 1;
      const body = JSON.parse(String(init?.body)) as { req_params: { text: string } };
      const b64 = uint8ArrayToBase64(toBytes(`ID3-${body.req_params.text}`));
      return new Response(
        `${JSON.stringify({ code: 0, data: b64 })}\n${JSON.stringify({ code: 20000000 })}`,
        { status: 200 }
      );
    });

    // Clip 1: miss -> populates Cache API
    const r1 = await synthesizeCloudTts(
      {
        text: '第一句缓存测试',
        provider: 'volcengine',
        apiKey: 'key-1',
        model: 'doubao-seed-tts-2.0',
        speed: 1.0,
      },
      { fetchImpl: fakeFetch, cache }
    );
    expect(r1.cacheStatus).toBe('miss');
    expect(fromBytes(r1.audioBytes)).toBe('ID3-第一句缓存测试');
    expect(fetchCalls).toBe(1);
    expect(openedNames).toContain(TTS_CACHE_NAME);

    // Same clip with explicit default speaker & resource ID -> Cache API hit!
    const r1Hit = await synthesizeCloudTts(
      {
        text: '第一句缓存测试',
        provider: 'volcengine',
        apiKey: 'key-1',
        model: 'seed-tts-2.0',
        voice: VOLCENGINE_DEFAULT_TTS_VOICE,
        speed: 1.0,
      },
      { fetchImpl: fakeFetch, cache }
    );
    expect(r1Hit.cacheStatus).toBe('hit');
    expect(r1Hit.audioBase64).toBe(r1.audioBase64);
    expect(fromBytes(decodeBase64ToUint8Array(r1Hit.audioBase64))).toBe('ID3-第一句缓存测试');
    expect(fetchCalls).toBe(1);

    // Clip 2 & Clip 3 -> triggers oldest-entry eviction (maxEntries = 2)
    await synthesizeCloudTts(
      { text: '第二句', provider: 'volcengine', apiKey: 'key-1' },
      { fetchImpl: fakeFetch, cache }
    );
    await synthesizeCloudTts(
      { text: '第三句', provider: 'volcengine', apiKey: 'key-1' },
      { fetchImpl: fakeFetch, cache }
    );
    expect(fetchCalls).toBe(3);

    const backingStore = stores.get(TTS_CACHE_NAME)!;
    expect(backingStore.size).toBe(2);
    // Clip 1 was oldest -> evicted
    expect(backingStore.has(`${TTS_CACHE_ORIGIN}/${hash}.mp3`)).toBe(false);

    // Clip 2 and Clip 3 still hit cache
    const r2Hit = await synthesizeCloudTts(
      { text: '第二句', provider: 'volcengine', apiKey: 'key-1' },
      { fetchImpl: fakeFetch, cache }
    );
    expect(r2Hit.cacheStatus).toBe('hit');
    expect(fetchCalls).toBe(3);

    // Zero chrome.storage.local usage!
    expect(storageLocalSet).not.toHaveBeenCalled();
  });

  it('falls back gracefully to bounded in-memory Map when Cache API is unavailable', async () => {
    const cache = new TtsAudioCache({ cacheStorage: null, maxEntries: 2 });

    await cache.set('https://videosider-tts.cache/a.mp3', toBytes('AAA'), 'audio/mpeg');
    await cache.set('https://videosider-tts.cache/b.mp3', toBytes('BBB'), 'audio/mpeg');
    await cache.set('https://videosider-tts.cache/c.mp3', toBytes('CCC'), 'audio/mpeg');

    expect(await cache.get('https://videosider-tts.cache/a.mp3')).toBeNull();
    const b = await cache.get('https://videosider-tts.cache/b.mp3');
    const c = await cache.get('https://videosider-tts.cache/c.mp3');
    expect(b ? fromBytes(b.bytes) : null).toBe('BBB');
    expect(c ? fromBytes(c.bytes) : null).toBe('CCC');
  });
});

describe('Background SYNTHESIZE_COMPANION_TTS handler (zero Companion 127.0.0.1:18425 calls)', () => {
  it('executes Volcengine & OpenAI TTS directly in background with Ark key reuse and never calls 127.0.0.1:18425', async () => {
    vi.resetModules();

    type OnMessageListener = (
      msg: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (resp?: unknown) => void
    ) => boolean | void;

    let onMessageListener: OnMessageListener | null = null;
    const storageLocalSet = vi.fn();

    const { cacheStorage } = createMockCacheStorage();
    vi.stubGlobal('caches', cacheStorage);

    vi.stubGlobal('chrome', {
      action: { onClicked: { addListener: vi.fn() } },
      tabs: {
        onUpdated: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() },
        sendMessage: vi.fn(),
        captureVisibleTab: vi.fn(),
      },
      windows: { WINDOW_ID_CURRENT: -2 },
      scripting: { executeScript: vi.fn() },
      storage: {
        local: {
          get: vi.fn(async () => ({
            videosider_settings_v1: {
              stt: {
                companionUrl: 'http://127.0.0.1:18425',
                cloudApiKey: 'reused-ark-key-placeholder',
              },
              live2dCompanion: {
                ttsProvider: 'volcengine',
                ttsReuseSttArkKey: true,
                ttsApiKey: '',
                ttsModel: 'doubao-seed-tts-2.0',
                ttsVoice: 'zh_female_xiaohe_uranus_bigtts',
                ttsSpeed: 1.0,
              },
            },
          })),
          set: storageLocalSet,
        },
      },
      runtime: {
        onMessage: {
          addListener: vi.fn((fn: OnMessageListener) => {
            onMessageListener = fn;
          }),
        },
        onConnect: { addListener: vi.fn() },
        getPlatformInfo: vi.fn(),
        lastError: undefined,
      },
    });

    const fetchedUrls: string[] = [];
    const fetchedHeaders: Array<Record<string, string>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchedUrls.push(url);
        fetchedHeaders.push((init?.headers ?? {}) as Record<string, string>);
        if (url.includes('openspeech.bytedance.com')) {
          const b64 = uint8ArrayToBase64(toBytes('ID3-bg-direct-volc'));
          return new Response(
            `${JSON.stringify({ code: 0, data: b64 })}\n${JSON.stringify({ code: 20000000 })}`,
            { status: 200 }
          );
        }
        if (url.includes('/audio/speech')) {
          return new Response(toBytes('ID3-bg-direct-openai').buffer, {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      })
    );

    await import('../index');
    expect(onMessageListener).not.toBeNull();

    const dispatch = (msg: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const isAsync = onMessageListener!(msg, {}, (resp) => {
          resolve(resp as Record<string, unknown>);
        });
        expect(isAsync).toBe(true);
      });

    // 1. Volcengine TTS with empty apiKey -> reuses settings.stt.cloudApiKey, direct to openspeech
    const volcResp = await dispatch({
      type: 'SYNTHESIZE_COMPANION_TTS',
      companionUrl: 'http://127.0.0.1:18425',
      text: '后台直连豆包语音！',
      provider: 'volcengine',
      apiKey: '',
      model: 'doubao-seed-tts-2.0',
      voice: 'zh_female_xiaohe_uranus_bigtts',
      speed: 1.0,
    });

    expect(volcResp.ok).toBe(true);
    expect(volcResp.contentType).toBe('audio/mpeg');
    expect(volcResp.cacheStatus).toBe('miss');
    expect(fromBytes(decodeBase64ToUint8Array(String(volcResp.audioBase64)))).toBe(
      'ID3-bg-direct-volc'
    );
    expect(fetchedHeaders[0]['X-Api-Key']).toBe('reused-ark-key-placeholder');

    // Second identical call -> cache hit, no extra network request
    const volcHit = await dispatch({
      type: 'SYNTHESIZE_COMPANION_TTS',
      text: '后台直连豆包语音！',
      provider: 'volcengine',
      apiKey: '',
      model: 'doubao-seed-tts-2.0',
      voice: 'zh_female_xiaohe_uranus_bigtts',
      speed: 1.0,
    });
    expect(volcHit.ok).toBe(true);
    expect(volcHit.cacheStatus).toBe('hit');
    expect(fetchedUrls).toHaveLength(1);

    // 2. OpenAI-compatible TTS -> direct to custom HTTPS endpoint
    const openaiResp = await dispatch({
      type: 'SYNTHESIZE_COMPANION_TTS',
      text: 'Direct OpenAI speech',
      provider: 'openai',
      baseUrl: 'https://tts.example.com/v1',
      apiKey: 'sk-custom-placeholder',
      model: 'tts-1',
      voice: 'nova',
      speed: 1.0,
    });
    expect(openaiResp.ok).toBe(true);
    expect(fromBytes(decodeBase64ToUint8Array(String(openaiResp.audioBase64)))).toBe(
      'ID3-bg-direct-openai'
    );

    // Assert ZERO calls to local Companion (127.0.0.1:18425) and ZERO chrome.storage.local writes
    expect(fetchedUrls).toEqual([
      VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL,
      'https://tts.example.com/v1/audio/speech',
    ]);
    expect(fetchedUrls.some((u) => u.includes('18425') || u.includes('127.0.0.1'))).toBe(false);
    expect(storageLocalSet).not.toHaveBeenCalled();
  });
});
