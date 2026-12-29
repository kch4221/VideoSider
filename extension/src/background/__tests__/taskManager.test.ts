import { describe, expect, it, vi } from 'vitest';
import type { StreamCallbacks } from '../../shared/llm';
import type { TabChannelServerEvent } from '../../shared/messages';
import type {
  ChatMessage,
  CompanionJobResponse,
  ProviderProfile,
  SttSettings,
  TranscriptData,
  VideoInfo,
} from '../../shared/types';
import { BackgroundTaskManager } from '../taskManager';

const VIDEO_A: VideoInfo = {
  platform: 'bilibili',
  videoId: 'BV1TestVideoA',
  rawId: 'BV1TestVideoA',
  bvid: 'BV1TestVideoA',
  page: 1,
  title: '测试视频 A',
  author: '测试 UP 主',
  url: 'https://www.bilibili.com/video/BV1TestVideoA',
};

const VIDEO_B: VideoInfo = {
  platform: 'youtube',
  videoId: 'dQw4w9WgXcQ',
  rawId: 'dQw4w9WgXcQ',
  title: 'Test Video B',
  author: 'Channel B',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
};

const PROVIDER: ProviderProfile = {
  id: 'magpie-local',
  name: 'Magpie',
  type: 'magpie',
  baseUrl: 'http://127.0.0.1:3425',
  apiKey: '',
  model: 'deepseek/deepseek-chat',
};

const STT_SETTINGS: SttSettings = {
  companionUrl: 'http://127.0.0.1:18425',
  engine: 'cloud',
  localModel: 'mlx-community/whisper-large-v3-turbo',
  language: 'zh',
  cookiesBrowser: '',
  cloudBaseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
  cloudApiKey: 'test-key',
  cloudModel: 'doubao-seed-asr-2.0',
};

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('BackgroundTaskManager — Tab-Switch & Port-Disconnect Resilience', () => {
  it('never aborts an active LLM stream when a port disconnects, buffers chunks, and delivers full output on re-attach', async () => {
    let capturedCallbacks: StreamCallbacks | null = null;
    let capturedSignal: AbortSignal | undefined;
    const streamFinished = createDeferred<void>();
    const persistedMessages: ChatMessage[] = [];
    const activeCountHistory: number[] = [];

    const manager = new BackgroundTaskManager({
      streamLlm: async (_provider, _messages, callbacks, signal) => {
        capturedCallbacks = callbacks;
        capturedSignal = signal;
        await streamFinished.promise;
      },
      startCompanionTranscribe: vi.fn(),
      pollCompanionJob: vi.fn(),
      persistAssistantMessage: async (_video, msg) => {
        persistedMessages.push(msg);
      },
      onActiveCountChange: (c) => activeCountHistory.push(c),
    });

    const eventsBeforeDisconnect: TabChannelServerEvent[] = [];
    const port1Emitter = (ev: TabChannelServerEvent) => eventsBeforeDisconnect.push(ev);
    manager.attachSubscriber(101, 'bilibili:BV1TestVideoA', port1Emitter);

    manager.startLlmJob({
      tabId: 101,
      requestId: 'req_1',
      video: VIDEO_A,
      provider: PROVIDER,
      messages: [{ role: 'user', content: '总结这个视频' }],
      assistantMessageId: 'a_1',
    });

    expect(activeCountHistory).toEqual([1]);
    expect(capturedCallbacks).not.toBeNull();

    // Emit first chunk while connected
    capturedCallbacks!.onDelta('第一段总结 ');
    expect(capturedSignal?.aborted).toBe(false);

    // Simulate user switching tabs / port disconnecting
    manager.detachSubscriber(101, 'bilibili:BV1TestVideoA', port1Emitter);

    // Stream MUST NOT be aborted!
    expect(capturedSignal?.aborted).toBe(false);

    // More chunks arrive while tab is in background / port disconnected
    capturedCallbacks!.onDelta('[00:35] 核心要点 ');
    capturedCallbacks!.onDelta('第二段总结');

    // User switches back to Tab 101 and re-attaches a fresh port
    const eventsAfterReconnect: TabChannelServerEvent[] = [];
    const port2Emitter = (ev: TabChannelServerEvent) => eventsAfterReconnect.push(ev);
    const syncState = manager.attachSubscriber(101, 'bilibili:BV1TestVideoA', port2Emitter);

    // Re-attach IMMEDIATELY receives all buffered partial text
    expect(syncState.llmJob?.status).toBe('running');
    expect(syncState.llmJob?.accumulatedText).toBe('第一段总结 [00:35] 核心要点 第二段总结');
    expect(eventsAfterReconnect[0]?.type).toBe('STATE_SYNC');

    // Subsequent chunks continue streaming live to the reconnected port
    capturedCallbacks!.onDelta('。完结');
    capturedCallbacks!.onDone();
    streamFinished.resolve();
    await Promise.resolve();

    const finalState = manager.getTabJobState(101, 'bilibili:BV1TestVideoA');
    expect(finalState.llmJob?.status).toBe('completed');
    expect(finalState.llmJob?.accumulatedText).toBe('第一段总结 [00:35] 核心要点 第二段总结。完结');
    expect(persistedMessages).toHaveLength(1);
    expect(persistedMessages[0].id).toBe('a_1');
    expect(persistedMessages[0].content).toBe('第一段总结 [00:35] 核心要点 第二段总结。完结');
    expect(activeCountHistory).toEqual([1, 0]);
  });

  it('runs STT polling in background across port disconnects and automatically launches pending LLM follow-up upon completion', async () => {
    const pollGate1 = createDeferred<void>();
    const pollGate2 = createDeferred<void>();
    const persistedTranscripts: TranscriptData[] = [];
    const llmStarted = createDeferred<void>();
    let capturedLlmPrompt = '';

    let pollCall = 0;
    const manager = new BackgroundTaskManager({
      streamLlm: async (_provider, messages, callbacks) => {
        capturedLlmPrompt = messages.map((m) => m.content).join('\n');
        llmStarted.resolve();
        callbacks.onDelta('## 一句话总结\n[00:05] 这是通过后台 STT 自动续跑生成的总结。');
        callbacks.onDone();
      },
      startCompanionTranscribe: async (): Promise<CompanionJobResponse> => ({
        job_id: 'job_stt_99',
        status: 'downloading',
        progress: 20,
        message: '正在下载音频 (20%)…',
        engine: 'cloud',
        elapsed_sec: 2,
      }),
      pollCompanionJob: async (): Promise<CompanionJobResponse> => {
        pollCall += 1;
        if (pollCall === 1) {
          await pollGate1.promise;
          return {
            job_id: 'job_stt_99',
            status: 'transcribing',
            progress: 65,
            message: '云端并行转写中：已完成 2/3 段（4 并发）…',
            chunk_current: 2,
            chunk_total: 3,
            concurrency: 4,
            engine: 'cloud',
            elapsed_sec: 14,
          };
        }
        await pollGate2.promise;
        return {
          job_id: 'job_stt_99',
          status: 'completed',
          progress: 100,
          message: '转写完成',
          engine: 'cloud',
          elapsed_sec: 22,
          result: {
            segments: [
              { start: 0, end: 5, text: '大家好，今天讲一下 React 性能优化。' },
              { start: 5, end: 12, text: '核心是减少不必要的重渲染。' },
            ],
            language: 'zh',
            engine: 'cloud',
            source_label: '云端 STT（火山方舟）',
          },
        };
      },
      persistTranscript: async (_video, transcript) => {
        persistedTranscripts.push(transcript);
      },
      sleep: async () => {},
    });

    const emitter1 = vi.fn();
    manager.attachSubscriber(202, 'bilibili:BV1TestVideoA', emitter1);

    manager.startSttJob({
      tabId: 202,
      video: VIDEO_A,
      stt: STT_SETTINGS,
      progressMessageId: 'stt_prog_1',
      autoFollowUp: {
        provider: PROVIDER,
        video: VIDEO_A,
        pendingAction: {
          action: 'summarize_video',
          displayText: '总结这个视频',
          promptText: '请总结这个视频',
        },
        historyBefore: [],
        assistantMessageId: 'a_followup_1',
      },
    });

    // User switches away to another tab while STT is downloading
    manager.detachSubscriber(202, 'bilibili:BV1TestVideoA', emitter1);

    // Advance poll 1 (transcribing chunk 2/3) while detached
    pollGate1.resolve();
    await new Promise((r) => setTimeout(r, 10));

    const midState = manager.getTabJobState(202, 'bilibili:BV1TestVideoA');
    expect(midState.sttJob?.status).toBe('transcribing');
    expect(midState.sttJob?.progress).toBe(65);
    expect(midState.sttJob?.chunkCurrent).toBe(2);
    expect(midState.sttJob?.chunkTotal).toBe(3);
    expect(midState.sttJob?.concurrency).toBe(4);

    // Advance poll 2 -> STT completes AND autoFollowUp LLM runs in background!
    pollGate2.resolve();
    await llmStarted.promise;
    await new Promise((r) => setTimeout(r, 10));

    expect(persistedTranscripts).toHaveLength(1);
    expect(persistedTranscripts[0].segments).toHaveLength(2);
    expect(capturedLlmPrompt).toContain('React 性能优化');

    // User switches back to Tab 202: BOTH completed STT and completed LLM summary are immediately available!
    const reattachedEvents: TabChannelServerEvent[] = [];
    const sync = manager.attachSubscriber(202, 'bilibili:BV1TestVideoA', (ev) =>
      reattachedEvents.push(ev)
    );
    expect(sync.sttJob?.status).toBe('completed');
    expect(sync.sttJob?.transcript?.segments).toHaveLength(2);
    expect(sync.llmJob?.status).toBe('completed');
    expect(sync.llmJob?.assistantMessageId).toBe('a_followup_1');
    expect(sync.llmJob?.accumulatedText).toContain('[00:05] 这是通过后台 STT 自动续跑生成的总结。');
  });

  it('does NOT cancel jobs on same-video navigation or unrelated tab changes, but DOES cancel when THAT tab navigates to a different video or user clicks Stop', async () => {
    let signalTab1: AbortSignal | undefined;
    let signalTab2: AbortSignal | undefined;
    const hold1 = createDeferred<void>();
    const hold2 = createDeferred<void>();

    const manager = new BackgroundTaskManager({
      streamLlm: async (_provider, _messages, _callbacks, signal) => {
        if (!signalTab1) {
          signalTab1 = signal;
          await hold1.promise;
        } else {
          signalTab2 = signal;
          await hold2.promise;
        }
      },
      startCompanionTranscribe: vi.fn(),
      pollCompanionJob: vi.fn(),
    });

    manager.startLlmJob({
      tabId: 1,
      requestId: 'req_tab1',
      video: VIDEO_A,
      provider: PROVIDER,
      messages: [{ role: 'user', content: 'A' }],
      assistantMessageId: 'a_tab1',
    });

    manager.startLlmJob({
      tabId: 2,
      requestId: 'req_tab2',
      video: VIDEO_B,
      provider: PROVIDER,
      messages: [{ role: 'user', content: 'B' }],
      assistantMessageId: 'a_tab2',
    });

    // Same videoKey event on Tab 1 (e.g., ?t=120 query change): MUST NOT abort Tab 1 or Tab 2
    manager.handleTabVideoChanged(1, 'bilibili:BV1TestVideoA');
    expect(signalTab1?.aborted).toBe(false);
    expect(signalTab2?.aborted).toBe(false);

    // Tab 1 navigates to a genuinely different video: cancels Tab 1 ONLY, Tab 2 untouched!
    manager.handleTabVideoChanged(1, 'bilibili:BV1DifferentVideo');
    expect(signalTab1?.aborted).toBe(true);
    expect(signalTab2?.aborted).toBe(false);

    // Explicit user stop on Tab 2 cancels Tab 2
    const cancelled = manager.cancelLlmJob(2, 'youtube:dQw4w9WgXcQ', 'req_tab2');
    expect(cancelled).toBe(true);
    expect(signalTab2?.aborted).toBe(true);
    expect(manager.getActiveJobCount()).toBe(0);

    hold1.resolve();
    hold2.resolve();
  });

  it('clears settled jobs on user chat clear without re-inserting cleared state on later sync', async () => {
    const manager = new BackgroundTaskManager({
      streamLlm: async (_p, _m, callbacks) => {
        callbacks.onDelta('完成回复');
        callbacks.onDone();
      },
      startCompanionTranscribe: vi.fn(),
      pollCompanionJob: vi.fn(),
    });

    manager.startLlmJob({
      tabId: 7,
      requestId: 'req_clear',
      video: VIDEO_A,
      provider: PROVIDER,
      messages: [{ role: 'user', content: 'Hi' }],
      assistantMessageId: 'a_clear',
    });
    await Promise.resolve();

    expect(manager.getTabJobState(7, 'bilibili:BV1TestVideoA').llmJob?.status).toBe('completed');
    manager.clearSettledJobs(7, 'bilibili:BV1TestVideoA');
    expect(manager.getTabJobState(7, 'bilibili:BV1TestVideoA').llmJob).toBeNull();
  });

  it('tracks resolving stage as active and propagates STT cancellation to Companion backend', async () => {
    const pollGate = createDeferred<void>();
    const cancelledJobs: Array<{ url: string; jobId: string }> = [];

    const manager = new BackgroundTaskManager({
      streamLlm: vi.fn(),
      startCompanionTranscribe: async (): Promise<CompanionJobResponse> => ({
        job_id: 'job_yt_resolve_1',
        status: 'resolving',
        progress: 6,
        message: '正在解析视频地址…',
        engine: 'cloud',
        elapsed_sec: 1,
      }),
      pollCompanionJob: async () => {
        await pollGate.promise;
        return {
          job_id: 'job_yt_resolve_1',
          status: 'downloading',
          progress: 20,
          message: '正在下载音频 (42% · 5.4/12.8 MB · 8.2 MB/s)…',
          engine: 'cloud',
          elapsed_sec: 3,
        };
      },
      cancelCompanionJob: async (url, jobId) => {
        cancelledJobs.push({ url, jobId });
      },
      sleep: async () => {},
    });

    manager.startSttJob({
      tabId: 88,
      video: VIDEO_B,
      stt: STT_SETTINGS,
    });

    await new Promise((r) => setTimeout(r, 10));
    const active = manager.getTabJobState(88, 'youtube:dQw4w9WgXcQ');
    expect(active.sttJob?.status).toBe('resolving');
    expect(active.sttJob?.message).toBe('正在解析视频地址…');
    expect(manager.getActiveJobCount()).toBe(1);

    const cancelled = manager.cancelSttJob(88, 'youtube:dQw4w9WgXcQ');
    expect(cancelled).toBe(true);
    expect(manager.getTabJobState(88, 'youtube:dQw4w9WgXcQ').sttJob?.status).toBe('cancelled');
    expect(manager.getActiveJobCount()).toBe(0);
    expect(cancelledJobs).toEqual([
      { url: STT_SETTINGS.companionUrl, jobId: 'job_yt_resolve_1' },
    ]);

    pollGate.resolve();
  });

  it('passes force=true when replacing incomplete AI subtitles via STT and auto-resumes pending summary with the full STT transcript', async () => {
    let receivedForceFlag: boolean | null = null;
    let llmTranscriptPrompt = '';
    const llmDone = createDeferred<void>();

    const manager = new BackgroundTaskManager({
      streamLlm: async (_provider, messages, callbacks) => {
        llmTranscriptPrompt = messages.map((m) => m.content).join('\n');
        callbacks.onDelta('基于完整 STT 字幕的总结：[01:30] 发布会重点升级。');
        callbacks.onDone();
        llmDone.resolve();
      },
      startCompanionTranscribe: async (_video, _stt, force): Promise<CompanionJobResponse> => {
        receivedForceFlag = force;
        return {
          job_id: 'job_stt_force_1',
          status: 'completed',
          progress: 100,
          message: '转写完成',
          engine: 'cloud',
          elapsed_sec: 8,
          result: {
            segments: [
              { start: 0, end: 15, text: '欢迎来到今天的发布会现场。' },
              { start: 90, end: 120, text: '本次新品在续航和影像系统上带来重点升级。' },
            ],
            language: 'zh',
            engine: 'cloud',
            source_label: '云端 STT（火山方舟）',
          },
        };
      },
      pollCompanionJob: vi.fn(),
      sleep: async () => {},
    });

    manager.startSttJob({
      tabId: 303,
      video: VIDEO_A,
      stt: STT_SETTINGS,
      force: true,
      progressMessageId: 'stt_prog_force',
      autoFollowUp: {
        provider: PROVIDER,
        video: VIDEO_A,
        pendingAction: {
          action: 'summarize_video',
          displayText: '总结这个视频',
          promptText: '请总结这个视频',
        },
        historyBefore: [],
        assistantMessageId: 'a_force_summary',
      },
    });

    await llmDone.promise;
    await new Promise((r) => setTimeout(r, 10));

    expect(receivedForceFlag).toBe(true);
    expect(llmTranscriptPrompt).toContain('本次新品在续航和影像系统上带来重点升级');
    const state = manager.getTabJobState(303, 'bilibili:BV1TestVideoA');
    expect(state.sttJob?.status).toBe('completed');
    expect(state.sttJob?.transcript?.source).toBe('cloud-stt');
    expect(state.llmJob?.status).toBe('completed');
    expect(state.llmJob?.accumulatedText).toContain('[01:30] 发布会重点升级');
  });

  it('transparently retries as text-only when a non-vision model rejects a silent auto-pause frame, but surfaces errors for manual camera snaps', async () => {
    const seenMessages: Array<Array<{ role: string; content: string; images?: unknown[] }>> = [];
    let attempt = 0;

    const managerAuto = new BackgroundTaskManager({
      streamLlm: async (_provider, messages, callbacks) => {
        attempt += 1;
        seenMessages.push(messages);
        if (attempt === 1) {
          callbacks.onError('This model does not support image inputs.');
          return;
        }
        callbacks.onDelta('纯文本静默重试成功');
        callbacks.onDone();
      },
      startCompanionTranscribe: vi.fn(),
      pollCompanionJob: vi.fn(),
    });

    managerAuto.startLlmJob({
      tabId: 501,
      requestId: 'req_auto_vision',
      video: VIDEO_A,
      provider: PROVIDER,
      assistantMessageId: 'a_auto_vision',
      messages: [
        { role: 'system', content: '提示\n6. 用户同时附带了当前视频画面截图，请结合说明。' },
        {
          role: 'user',
          content: '解释刚才这段，并结合我附带的当前画面截图说明。',
          images: [
            {
              dataUrl: 'data:image/jpeg;base64,/9j/AUTO==',
              source: 'auto_pause',
              isAutoCaptured: true,
            },
          ],
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 15));
    const autoState = managerAuto.getTabJobState(501, 'bilibili:BV1TestVideoA');
    expect(attempt).toBe(2);
    expect(seenMessages[1][1].images).toBeUndefined();
    expect(seenMessages[1][0].content).not.toContain('附带了当前视频画面截图');
    expect(autoState.llmJob?.status).toBe('completed');
    expect(autoState.llmJob?.accumulatedText).toBe('纯文本静默重试成功');

    // Manual camera snap MUST NOT silently swallow vision error
    let manualAttempts = 0;
    const managerManual = new BackgroundTaskManager({
      streamLlm: async (_provider, _messages, callbacks) => {
        manualAttempts += 1;
        callbacks.onError('This model does not support image inputs.');
      },
      startCompanionTranscribe: vi.fn(),
      pollCompanionJob: vi.fn(),
    });

    managerManual.startLlmJob({
      tabId: 502,
      requestId: 'req_manual_vision',
      video: VIDEO_A,
      provider: PROVIDER,
      assistantMessageId: 'a_manual_vision',
      messages: [
        {
          role: 'user',
          content: '看看这张手动截图',
          images: [
            {
              dataUrl: 'data:image/jpeg;base64,/9j/MANUAL==',
              source: 'manual',
              isAutoCaptured: false,
            },
          ],
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 15));
    const manualState = managerManual.getTabJobState(502, 'bilibili:BV1TestVideoA');
    expect(manualAttempts).toBe(1);
    expect(manualState.llmJob?.status).toBe('error');
    expect(manualState.llmJob?.error).toContain('does not support image inputs');
  });
});
