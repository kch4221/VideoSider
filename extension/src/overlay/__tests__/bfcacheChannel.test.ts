import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectTabChannel } from '../api';
import type { TabChannelClientMessage, TabChannelServerEvent } from '../../shared/messages';
import { BackgroundTaskManager } from '../../background/taskManager';
import type { ProviderProfile, VideoInfo } from '../../shared/types';

interface FakePort {
  name: string;
  posted: TabChannelClientMessage[];
  disconnected: boolean;
  onMessage: { addListener: (cb: (msg: TabChannelServerEvent) => void) => void };
  onDisconnect: { addListener: (cb: () => void) => void };
  disconnect: () => void;
  postMessage: (msg: TabChannelClientMessage) => void;
  emitMessage: (ev: TabChannelServerEvent) => void;
  triggerRemoteDisconnect: () => void;
}

function createFakePort(name: string): FakePort {
  const messageListeners: Array<(msg: TabChannelServerEvent) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const port: FakePort = {
    name,
    posted: [],
    disconnected: false,
    onMessage: {
      addListener: (cb) => {
        messageListeners.push(cb);
      },
    },
    onDisconnect: {
      addListener: (cb) => {
        disconnectListeners.push(cb);
      },
    },
    disconnect: () => {
      port.disconnected = true;
    },
    postMessage: (msg) => {
      if (port.disconnected) {
        throw new Error('Attempting to use a disconnected port object');
      }
      port.posted.push(msg);
    },
    emitMessage: (ev) => {
      for (const fn of messageListeners) fn(ev);
    },
    triggerRemoteDisconnect: () => {
      port.disconnected = true;
      for (const fn of disconnectListeners) fn();
    },
  };
  return port;
}

class FakeEventTarget {
  private listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (typeof listener !== 'function') return;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (typeof listener !== 'function') return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Event): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

describe('bfcache Port Lifecycle & chrome.runtime.lastError Consumption', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    vi.useRealTimers();
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('cleanly disconnects port on pagehide, avoids reconnect loops while in bfcache, and reconnects + syncs on persisted pageshow', () => {
    vi.useFakeTimers();

    const createdPorts: FakePort[] = [];
    let lastErrorReadCount = 0;

    const mockRuntime = {
      id: 'ext_test_123',
      get lastError() {
        lastErrorReadCount += 1;
        return {
          message:
            'The page keeping the extension port is moved into back/forward cache, so the message channel is closed.',
        };
      },
      connect: vi.fn(({ name }: { name: string }) => {
        const p = createFakePort(name);
        createdPorts.push(p);
        return p;
      }),
    };
    (globalThis as { chrome?: unknown }).chrome = { runtime: mockRuntime };

    const target = new FakeEventTarget();
    const receivedEvents: TabChannelServerEvent[] = [];

    const handle = connectTabChannel(
      'bilibili:BV1BfcacheTest',
      (ev) => receivedEvents.push(ev),
      { eventTarget: target as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'> }
    );

    expect(createdPorts).toHaveLength(1);
    expect(createdPorts[0].posted).toEqual([{ type: 'ATTACH', videoKey: 'bilibili:BV1BfcacheTest' }]);
    expect(target.listenerCount('pagehide')).toBe(1);
    expect(target.listenerCount('pageshow')).toBe(1);

    // 1. Page enters bfcache -> pagehide cleanly disconnects port BEFORE Chrome forces teardown
    target.dispatch('pagehide', { type: 'pagehide', persisted: true } as unknown as Event);
    expect(createdPorts[0].disconnected).toBe(true);

    // Even if time passes while frozen/suspended, NO background reconnect timer fires
    vi.advanceTimersByTime(15_000);
    expect(createdPorts).toHaveLength(1);

    // 2. User hits Back/Forward -> pageshow(persisted=true) immediately reconnects and re-attaches!
    target.dispatch('pageshow', { type: 'pageshow', persisted: true } as unknown as Event);
    expect(createdPorts).toHaveLength(2);
    expect(createdPorts[1].posted).toEqual([{ type: 'ATTACH', videoKey: 'bilibili:BV1BfcacheTest' }]);

    // 3. If Chrome/SW ever disconnects unexpectedly, onDisconnect MUST read chrome.runtime.lastError
    //    so Chrome never reports "Unchecked runtime.lastError"
    expect(lastErrorReadCount).toBe(0);
    createdPorts[1].triggerRemoteDisconnect();
    expect(lastErrorReadCount).toBe(1);

    // Clean disposal removes pagehide/pageshow listeners
    handle.dispose();
    expect(target.listenerCount('pagehide')).toBe(0);
    expect(target.listenerCount('pageshow')).toBe(0);
  });

  it('keeps BackgroundTaskManager LLM & STT jobs running uninterrupted across bfcache pagehide -> pageshow reconnect', async () => {
    const video: VideoInfo = {
      platform: 'bilibili',
      videoId: 'BV1BfcacheJob',
      rawId: 'BV1BfcacheJob',
      bvid: 'BV1BfcacheJob',
      page: 1,
      title: '测试视频',
      author: 'UP主',
      url: 'https://www.bilibili.com/video/BV1BfcacheJob',
    };
    const provider: ProviderProfile = {
      id: 'p1',
      name: 'Test',
      type: 'magpie',
      baseUrl: 'http://127.0.0.1:3425',
      apiKey: '',
      model: 'gpt-4o-mini',
    };

    let emitDelta!: (chunk: string) => void;
    let finishStream!: () => void;
    let aborted = false;

    const manager = new BackgroundTaskManager({
      streamLlm: async (_p, _m, callbacks, signal) => {
        signal?.addEventListener('abort', () => {
          aborted = true;
        });
        emitDelta = callbacks.onDelta;
        await new Promise<void>((resolve) => {
          finishStream = () => {
            callbacks.onDone();
            resolve();
          };
        });
      },
      startCompanionTranscribe: vi.fn(),
      pollCompanionJob: vi.fn(),
    });

    const events1: TabChannelServerEvent[] = [];
    const emitter1 = (ev: TabChannelServerEvent) => events1.push(ev);
    manager.attachSubscriber(42, 'bilibili:BV1BfcacheJob', emitter1);

    manager.startLlmJob({
      tabId: 42,
      requestId: 'req_bf_1',
      video,
      provider,
      messages: [{ role: 'user', content: '总结' }],
      assistantMessageId: 'a_bf_1',
    });

    emitDelta('前半段总结...');
    // Simulate bfcache pagehide disconnecting the port
    manager.detachSubscriber(42, 'bilibili:BV1BfcacheJob', emitter1);
    expect(aborted).toBe(false);

    // Chunks keep streaming while page is in bfcache!
    emitDelta('后半段总结完成。');
    finishStream();
    await Promise.resolve();

    // User returns via Back button (pageshow persisted) -> fresh port attaches and immediately gets full result!
    const events2: TabChannelServerEvent[] = [];
    const sync = manager.attachSubscriber(42, 'bilibili:BV1BfcacheJob', (ev) => events2.push(ev));
    expect(sync.llmJob?.status).toBe('completed');
    expect(sync.llmJob?.accumulatedText).toBe('前半段总结...后半段总结完成。');
    expect(events2[0]?.type).toBe('STATE_SYNC');
  });
});
