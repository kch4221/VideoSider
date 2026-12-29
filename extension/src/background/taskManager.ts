import { isAutoCapturedFrame } from '../shared/frameCapture';
import { buildUnifiedChatMessages, stripImagesFromLlmMessages } from '../shared/prompts';
import type { TabChannelServerEvent } from '../shared/messages';
import {
  getTranscriptSourceLabel,
  getVideoKey,
  type ChatActionKind,
  type ChatMessage,
  type CompanionJobResponse,
  type LlmJobSnapshot,
  type LlmMessage,
  type ProviderProfile,
  type SttAutoFollowUp,
  type SttJobSnapshot,
  type SttSettings,
  type TabJobsState,
  type TranscriptData,
  type VideoInfo,
} from '../shared/types';
import { isVisionUnsupportedError, type StreamCallbacks } from '../shared/llm';

export type PortEmitter = (event: TabChannelServerEvent) => void;

export interface TaskManagerDeps {
  streamLlm: (
    provider: ProviderProfile,
    messages: LlmMessage[],
    callbacks: StreamCallbacks,
    signal?: AbortSignal
  ) => Promise<void>;
  startCompanionTranscribe: (
    video: VideoInfo,
    stt: SttSettings,
    force: boolean,
    signal?: AbortSignal
  ) => Promise<CompanionJobResponse>;
  pollCompanionJob: (
    companionUrl: string,
    jobId: string,
    signal?: AbortSignal
  ) => Promise<CompanionJobResponse>;
  cancelCompanionJob?: (companionUrl: string, jobId: string) => Promise<void>;
  persistTranscript?: (video: VideoInfo, transcript: TranscriptData) => Promise<void>;
  persistAssistantMessage?: (video: VideoInfo, message: ChatMessage) => Promise<void>;
  persistSttProgressMessage?: (video: VideoInfo, message: ChatMessage) => Promise<void>;
  onActiveCountChange?: (activeCount: number) => void;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  settledRetentionMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface InternalLlmJob {
  snapshot: LlmJobSnapshot;
  video: VideoInfo;
  controller: AbortController;
}

interface InternalSttJob {
  snapshot: SttJobSnapshot;
  video: VideoInfo;
  companionUrl: string;
  controller: AbortController;
  autoFollowUp?: SttAutoFollowUp;
}

const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_MAX_POLL_ATTEMPTS = 900;
const DEFAULT_SETTLED_RETENTION_MS = 10 * 60 * 1000;

function makeScopeKey(tabId: number, videoKey: string): string {
  return `${tabId}::${videoKey}`;
}

function isSttStatusActive(status: SttJobSnapshot['status']): boolean {
  return (
    status === 'submitting' ||
    status === 'queued' ||
    status === 'resolving' ||
    status === 'downloading' ||
    status === 'converting' ||
    status === 'transcribing'
  );
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function cloneLlmSnapshot(s: LlmJobSnapshot): LlmJobSnapshot {
  return { ...s };
}

function cloneSttSnapshot(s: SttJobSnapshot): SttJobSnapshot {
  return {
    ...s,
    pendingAction: s.pendingAction ? { ...s.pendingAction } : undefined,
    transcript: s.transcript
      ? {
          ...s.transcript,
          segments: s.transcript.segments,
        }
      : undefined,
  };
}

export class BackgroundTaskManager {
  private readonly llmJobs = new Map<string, InternalLlmJob>();
  private readonly sttJobs = new Map<string, InternalSttJob>();
  private readonly subscribers = new Map<string, Set<PortEmitter>>();
  private readonly deps: TaskManagerDeps;
  private lastReportedActiveCount = 0;

  constructor(deps: TaskManagerDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private pollIntervalMs(): number {
    return this.deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  private maxPollAttempts(): number {
    return this.deps.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  }

  private settledRetentionMs(): number {
    return this.deps.settledRetentionMs ?? DEFAULT_SETTLED_RETENTION_MS;
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms, signal) : defaultSleep(ms, signal);
  }

  public getActiveJobCount(): number {
    let count = 0;
    for (const job of this.llmJobs.values()) {
      if (job.snapshot.status === 'running') count += 1;
    }
    for (const job of this.sttJobs.values()) {
      if (isSttStatusActive(job.snapshot.status)) count += 1;
    }
    return count;
  }

  private notifyActiveCountIfChanged(): void {
    const count = this.getActiveJobCount();
    if (count !== this.lastReportedActiveCount) {
      this.lastReportedActiveCount = count;
      this.deps.onActiveCountChange?.(count);
    }
  }

  private pruneExpiredSettledJobs(): void {
    const cutoff = this.now() - this.settledRetentionMs();
    for (const [key, job] of this.llmJobs.entries()) {
      if (job.snapshot.status !== 'running' && job.snapshot.updatedAt < cutoff) {
        this.llmJobs.delete(key);
      }
    }
    for (const [key, job] of this.sttJobs.entries()) {
      if (!isSttStatusActive(job.snapshot.status) && job.snapshot.updatedAt < cutoff) {
        this.sttJobs.delete(key);
      }
    }
  }

  private emitToScope(tabId: number, videoKey: string, event: TabChannelServerEvent): void {
    const scope = makeScopeKey(tabId, videoKey);
    const subs = this.subscribers.get(scope);
    if (!subs || subs.size === 0) return;

    for (const emitter of Array.from(subs)) {
      try {
        emitter(event);
      } catch {
        // Detach broken port emitter WITHOUT aborting any running job!
        subs.delete(emitter);
      }
    }
    if (subs.size === 0) {
      this.subscribers.delete(scope);
    }
  }

  public attachSubscriber(tabId: number, videoKey: string, emitter: PortEmitter): TabJobsState {
    this.pruneExpiredSettledJobs();
    const scope = makeScopeKey(tabId, videoKey);
    let subs = this.subscribers.get(scope);
    if (!subs) {
      subs = new Set();
      this.subscribers.set(scope, subs);
    }
    subs.add(emitter);

    const state = this.getTabJobState(tabId, videoKey);
    try {
      emitter({ type: 'STATE_SYNC', state });
    } catch {
      subs.delete(emitter);
    }
    return state;
  }

  /**
   * Detaching a subscriber (e.g. tab switch, port disconnect, card minimized)
   * NEVER cancels or interrupts any running LLM stream or STT job.
   */
  public detachSubscriber(tabId: number, videoKey: string, emitter: PortEmitter): void {
    const scope = makeScopeKey(tabId, videoKey);
    const subs = this.subscribers.get(scope);
    if (!subs) return;
    subs.delete(emitter);
    if (subs.size === 0) {
      this.subscribers.delete(scope);
    }
  }

  public getTabJobState(tabId: number, videoKey: string): TabJobsState {
    this.pruneExpiredSettledJobs();
    const scope = makeScopeKey(tabId, videoKey);
    const llm = this.llmJobs.get(scope);
    const stt = this.sttJobs.get(scope);

    // Refresh elapsedSec dynamically for active STT jobs so instant sync on visibilitychange is exact
    if (stt && isSttStatusActive(stt.snapshot.status)) {
      const elapsed = Math.max(0, Math.floor((this.now() - stt.snapshot.startedAt) / 1000));
      if (elapsed > stt.snapshot.elapsedSec) {
        stt.snapshot.elapsedSec = elapsed;
      }
    }

    return {
      videoKey,
      llmJob: llm ? cloneLlmSnapshot(llm.snapshot) : null,
      sttJob: stt ? cloneSttSnapshot(stt.snapshot) : null,
    };
  }

  public startLlmJob(params: {
    tabId: number;
    requestId: string;
    video: VideoInfo;
    provider: ProviderProfile;
    messages: LlmMessage[];
    assistantMessageId: string;
    userMessageId?: string;
    actionKind?: ChatActionKind;
  }): LlmJobSnapshot {
    const videoKey = getVideoKey(params.video);
    const scope = makeScopeKey(params.tabId, videoKey);

    // Cancel any previous running LLM stream on this exact (tabId, videoKey)
    const prev = this.llmJobs.get(scope);
    if (prev && prev.snapshot.status === 'running') {
      prev.controller.abort();
    }

    const controller = new AbortController();
    const startedAt = this.now();
    const hadImages = params.messages.some(
      (m) => m.role === 'user' && Array.isArray(m.images) && m.images.length > 0
    );
    const hasOnlyAutoCapturedImages =
      hadImages &&
      params.messages.every(
        (m) =>
          m.role !== 'user' ||
          !Array.isArray(m.images) ||
          m.images.length === 0 ||
          m.images.every(isAutoCapturedFrame)
      );
    const snapshot: LlmJobSnapshot = {
      requestId: params.requestId,
      tabId: params.tabId,
      videoKey,
      status: 'running',
      accumulatedText: '',
      startedAt,
      updatedAt: startedAt,
      assistantMessageId: params.assistantMessageId,
      userMessageId: params.userMessageId,
      model: params.provider.model,
      hadImages,
      hasOnlyAutoCapturedImages,
      actionKind: params.actionKind,
    };

    const internal: InternalLlmJob = {
      snapshot,
      video: params.video,
      controller,
    };

    this.llmJobs.set(scope, internal);
    this.notifyActiveCountIfChanged();
    this.emitToScope(params.tabId, videoKey, {
      type: 'LLM_JOB_UPDATE',
      job: cloneLlmSnapshot(snapshot),
    });

    const isCurrentJob = () => this.llmJobs.get(scope) === internal;

    const runAttempt = (attemptMessages: LlmMessage[], allowSilentTextRetry: boolean) => {
      void this.deps
        .streamLlm(
          params.provider,
          attemptMessages,
          {
            onDelta: (chunk) => {
              if (!isCurrentJob() || controller.signal.aborted || snapshot.status !== 'running') return;
              snapshot.accumulatedText += chunk;
              snapshot.updatedAt = this.now();
              this.emitToScope(params.tabId, videoKey, {
                type: 'LLM_JOB_UPDATE',
                job: cloneLlmSnapshot(snapshot),
              });
            },
            onDone: () => {
              if (!isCurrentJob() || snapshot.status !== 'running') return;
              if (controller.signal.aborted) {
                snapshot.status = 'aborted';
              } else {
                snapshot.status = 'completed';
              }
              const finishedAt = this.now();
              snapshot.updatedAt = finishedAt;
              snapshot.completedAt = finishedAt;
              this.notifyActiveCountIfChanged();

              // Persist completed assistant message in background so hidden/collapsed tabs never lose output
              if (
                snapshot.status === 'completed' &&
                snapshot.accumulatedText.trim().length > 0 &&
                this.deps.persistAssistantMessage
              ) {
                const msg: ChatMessage = {
                  id: snapshot.assistantMessageId,
                  role: 'assistant',
                  content: snapshot.accumulatedText,
                  createdAt: finishedAt,
                  kind: 'text',
                };
                void this.deps.persistAssistantMessage(params.video, msg).catch(() => {});
              }

              this.emitToScope(params.tabId, videoKey, {
                type: 'LLM_JOB_UPDATE',
                job: cloneLlmSnapshot(snapshot),
              });
            },
            onError: (error) => {
              if (!isCurrentJob() || snapshot.status !== 'running') return;
              if (controller.signal.aborted) {
                snapshot.status = 'aborted';
                snapshot.updatedAt = this.now();
                snapshot.completedAt = snapshot.updatedAt;
                this.notifyActiveCountIfChanged();
                this.emitToScope(params.tabId, videoKey, {
                  type: 'LLM_JOB_UPDATE',
                  job: cloneLlmSnapshot(snapshot),
                });
                return;
              }
              // Transparently retry as text-only when a non-vision model rejects a silent auto-pause frame
              if (allowSilentTextRetry && isVisionUnsupportedError(error)) {
                snapshot.accumulatedText = '';
                snapshot.hadImages = false;
                snapshot.hasOnlyAutoCapturedImages = false;
                snapshot.updatedAt = this.now();
                runAttempt(stripImagesFromLlmMessages(attemptMessages), false);
                return;
              }
              snapshot.status = 'error';
              snapshot.error = error;
              snapshot.updatedAt = this.now();
              snapshot.completedAt = snapshot.updatedAt;
              this.notifyActiveCountIfChanged();

              this.emitToScope(params.tabId, videoKey, {
                type: 'LLM_JOB_UPDATE',
                job: cloneLlmSnapshot(snapshot),
              });
            },
          },
          controller.signal
        )
        .catch((err) => {
          if (!isCurrentJob() || snapshot.status !== 'running') return;
          const errMsg = err instanceof Error ? err.message : String(err);
          if (
            !controller.signal.aborted &&
            allowSilentTextRetry &&
            isVisionUnsupportedError(errMsg)
          ) {
            snapshot.accumulatedText = '';
            snapshot.hadImages = false;
            snapshot.hasOnlyAutoCapturedImages = false;
            snapshot.updatedAt = this.now();
            runAttempt(stripImagesFromLlmMessages(attemptMessages), false);
            return;
          }
          snapshot.status = controller.signal.aborted ? 'aborted' : 'error';
          if (!controller.signal.aborted) {
            snapshot.error = errMsg;
          }
          snapshot.updatedAt = this.now();
          snapshot.completedAt = snapshot.updatedAt;
          this.notifyActiveCountIfChanged();
          this.emitToScope(params.tabId, videoKey, {
            type: 'LLM_JOB_UPDATE',
            job: cloneLlmSnapshot(snapshot),
          });
        });
    };

    runAttempt(params.messages, hasOnlyAutoCapturedImages);

    return cloneLlmSnapshot(snapshot);
  }

  public cancelLlmJob(tabId: number, videoKey: string, requestId?: string): boolean {
    const scope = makeScopeKey(tabId, videoKey);
    const job = this.llmJobs.get(scope);
    if (!job) return false;
    if (requestId && job.snapshot.requestId !== requestId) return false;
    if (job.snapshot.status !== 'running') return false;

    job.snapshot.status = 'aborted';
    job.snapshot.updatedAt = this.now();
    job.snapshot.completedAt = job.snapshot.updatedAt;
    job.controller.abort();
    this.notifyActiveCountIfChanged();

    this.emitToScope(tabId, videoKey, {
      type: 'LLM_JOB_UPDATE',
      job: cloneLlmSnapshot(job.snapshot),
    });
    return true;
  }

  public startSttJob(params: {
    tabId: number;
    video: VideoInfo;
    stt: SttSettings;
    force?: boolean;
    progressMessageId?: string;
    autoFollowUp?: SttAutoFollowUp;
  }): SttJobSnapshot {
    const videoKey = getVideoKey(params.video);
    const scope = makeScopeKey(params.tabId, videoKey);

    // Abort any prior active STT job for this exact (tabId, videoKey)
    const prev = this.sttJobs.get(scope);
    if (prev && isSttStatusActive(prev.snapshot.status)) {
      prev.controller.abort();
      this.notifyCompanionCancel(prev);
    }

    const controller = new AbortController();
    const startedAt = this.now();
    const tempJobId = `stt_${startedAt}_${Math.random().toString(36).slice(2, 7)}`;

    const snapshot: SttJobSnapshot = {
      jobId: tempJobId,
      tabId: params.tabId,
      videoKey,
      status: 'submitting',
      progress: 4,
      message: '正在提交语音转文字任务到 Companion…',
      error: null,
      chunkCurrent: null,
      chunkTotal: null,
      elapsedSec: 0,
      engine: params.stt.engine,
      startedAt,
      updatedAt: startedAt,
      pendingAction: params.autoFollowUp?.pendingAction,
      progressMessageId: params.progressMessageId,
    };

    const internal: InternalSttJob = {
      snapshot,
      video: params.video,
      companionUrl: params.stt.companionUrl,
      controller,
      autoFollowUp: params.autoFollowUp,
    };

    this.sttJobs.set(scope, internal);
    this.notifyActiveCountIfChanged();
    this.emitToScope(params.tabId, videoKey, {
      type: 'STT_JOB_UPDATE',
      job: cloneSttSnapshot(snapshot),
    });

    void this.runSttLifecycle(scope, internal, params.stt, Boolean(params.force));
    return cloneSttSnapshot(snapshot);
  }

  private async runSttLifecycle(
    scope: string,
    internal: InternalSttJob,
    stt: SttSettings,
    force: boolean
  ): Promise<void> {
    const { snapshot, video, controller } = internal;
    const videoKey = snapshot.videoKey;
    const tabId = snapshot.tabId;
    const isCurrent = () =>
      this.sttJobs.get(scope) === internal && !controller.signal.aborted;

    const applyCompanionUpdate = (resp: CompanionJobResponse) => {
      if (resp.job_id) snapshot.jobId = resp.job_id;
      snapshot.status = resp.status;
      snapshot.progress = typeof resp.progress === 'number' ? resp.progress : snapshot.progress;
      snapshot.message = resp.message || snapshot.message;
      snapshot.error = resp.error ?? null;
      if (resp.chunk_current !== undefined) snapshot.chunkCurrent = resp.chunk_current;
      if (resp.chunk_total !== undefined) snapshot.chunkTotal = resp.chunk_total;
      if (resp.concurrency !== undefined) snapshot.concurrency = resp.concurrency;
      const localElapsed = Math.max(0, Math.floor((this.now() - snapshot.startedAt) / 1000));
      const serverElapsed =
        typeof resp.elapsed_sec === 'number' && Number.isFinite(resp.elapsed_sec)
          ? Math.floor(resp.elapsed_sec)
          : 0;
      snapshot.elapsedSec = Math.max(snapshot.elapsedSec, localElapsed, serverElapsed);
      if (resp.engine) snapshot.engine = resp.engine;
      snapshot.updatedAt = this.now();
    };

    try {
      let jobResp = await this.deps.startCompanionTranscribe(
        video,
        stt,
        force,
        controller.signal
      );
      if (!isCurrent()) return;

      applyCompanionUpdate(jobResp);
      this.emitToScope(tabId, videoKey, {
        type: 'STT_JOB_UPDATE',
        job: cloneSttSnapshot(snapshot),
      });

      let polls = 0;
      const maxPolls = this.maxPollAttempts();
      while (
        jobResp.status !== 'completed' &&
        jobResp.status !== 'failed' &&
        jobResp.status !== 'cancelled'
      ) {
        if (polls >= maxPolls) {
          throw new Error('语音转文字任务等待超时，请检查 Companion 日志');
        }
        polls += 1;
        await this.sleep(this.pollIntervalMs(), controller.signal);
        if (!isCurrent()) return;

        jobResp = await this.deps.pollCompanionJob(
          stt.companionUrl,
          jobResp.job_id,
          controller.signal
        );
        if (!isCurrent()) return;

        applyCompanionUpdate(jobResp);
        this.emitToScope(tabId, videoKey, {
          type: 'STT_JOB_UPDATE',
          job: cloneSttSnapshot(snapshot),
        });
      }

      if (jobResp.status === 'cancelled') {
        snapshot.status = 'cancelled';
        snapshot.message = jobResp.message || '已取消语音转文字';
        snapshot.updatedAt = this.now();
        this.notifyActiveCountIfChanged();
        this.emitToScope(tabId, videoKey, {
          type: 'STT_JOB_UPDATE',
          job: cloneSttSnapshot(snapshot),
        });
        return;
      }

      if (jobResp.status === 'failed') {
        throw new Error(jobResp.error || '语音转文字任务失败');
      }

      const result = jobResp.result;
      if (!result || !Array.isArray(result.segments) || result.segments.length === 0) {
        throw new Error('语音转文字未识别到有效语音内容');
      }

      const source = result.engine === 'cloud' ? 'cloud-stt' : 'local-mlx-whisper';
      const transcript: TranscriptData = {
        videoKey,
        segments: result.segments,
        source,
        sourceLabel: result.source_label || getTranscriptSourceLabel(source),
        language: result.language ?? undefined,
        fetchedAt: this.now(),
      };

      snapshot.status = 'completed';
      snapshot.progress = 100;
      snapshot.message = `语音转文字完成（共 ${transcript.segments.length} 条字幕）`;
      snapshot.transcript = transcript;
      snapshot.updatedAt = this.now();
      this.notifyActiveCountIfChanged();

      if (this.deps.persistTranscript) {
        await this.deps.persistTranscript(video, transcript).catch(() => {});
      }

      if (snapshot.progressMessageId && this.deps.persistSttProgressMessage) {
        const completedCard: ChatMessage = {
          id: snapshot.progressMessageId,
          role: 'assistant',
          content: snapshot.message,
          createdAt: snapshot.startedAt,
          kind: 'stt_progress',
          sttProgress: {
            jobId: snapshot.jobId,
            status: 'completed',
            progress: 100,
            message: snapshot.message,
            engine: snapshot.engine,
            chunkCurrent: snapshot.chunkCurrent,
            chunkTotal: snapshot.chunkTotal,
            concurrency: snapshot.concurrency,
            elapsedSec: snapshot.elapsedSec,
            segmentCount: transcript.segments.length,
            sourceLabel: transcript.sourceLabel,
            pendingAction: snapshot.pendingAction,
          },
        };
        await this.deps.persistSttProgressMessage(video, completedCard).catch(() => {});
      }

      this.emitToScope(tabId, videoKey, {
        type: 'STT_JOB_UPDATE',
        job: cloneSttSnapshot(snapshot),
      });

      // Automatically continue the user's pending summary/question in the background!
      if (isCurrent() && internal.autoFollowUp) {
        const followUp = internal.autoFollowUp;
        internal.autoFollowUp = undefined;
        const llmMessages = buildUnifiedChatMessages(
          followUp.video,
          transcript.segments,
          followUp.historyBefore,
          followUp.pendingAction
        );
        const requestId = `req_followup_${this.now()}_${Math.random().toString(36).slice(2, 7)}`;
        this.startLlmJob({
          tabId,
          requestId,
          video: followUp.video,
          provider: followUp.provider,
          messages: llmMessages,
          assistantMessageId: followUp.assistantMessageId,
          userMessageId: followUp.userMessageId,
          actionKind: followUp.pendingAction.action,
        });
      }
    } catch (err) {
      if (!isCurrent()) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      snapshot.status = 'failed';
      snapshot.error = errMsg;
      snapshot.message = errMsg;
      snapshot.updatedAt = this.now();
      this.notifyActiveCountIfChanged();
      this.emitToScope(tabId, videoKey, {
        type: 'STT_JOB_UPDATE',
        job: cloneSttSnapshot(snapshot),
      });
    }
  }

  private notifyCompanionCancel(job: InternalSttJob): void {
    const jobId = job.snapshot.jobId;
    if (!this.deps.cancelCompanionJob || !jobId || jobId.startsWith('stt_')) {
      return;
    }
    void this.deps.cancelCompanionJob(job.companionUrl, jobId).catch(() => {});
  }

  public cancelSttJob(tabId: number, videoKey: string): boolean {
    const scope = makeScopeKey(tabId, videoKey);
    const job = this.sttJobs.get(scope);
    if (!job || !isSttStatusActive(job.snapshot.status)) return false;

    job.autoFollowUp = undefined;
    job.snapshot.status = 'cancelled';
    job.snapshot.message = '已取消语音转文字';
    job.snapshot.updatedAt = this.now();
    job.controller.abort();
    this.notifyCompanionCancel(job);
    this.notifyActiveCountIfChanged();

    this.emitToScope(tabId, videoKey, {
      type: 'STT_JOB_UPDATE',
      job: cloneSttSnapshot(job.snapshot),
    });
    return true;
  }

  /**
   * Called ONLY when a specific tab actually navigates to a new videoKey (or leaves video pages).
   * If `nextVideoKey` equals an existing job's `videoKey` (e.g. timestamp query param change or
   * tab focus/visibility change), that job is NEVER interrupted.
   * Other tabs are NEVER touched.
   */
  public handleTabVideoChanged(tabId: number, nextVideoKey: string | null): void {
    const prefix = `${tabId}::`;
    let changed = false;

    for (const [scope, job] of Array.from(this.llmJobs.entries())) {
      if (!scope.startsWith(prefix)) continue;
      if (nextVideoKey && job.snapshot.videoKey === nextVideoKey) continue;
      if (job.snapshot.status === 'running') {
        job.snapshot.status = 'aborted';
        job.snapshot.updatedAt = this.now();
        job.controller.abort();
        changed = true;
      }
      this.llmJobs.delete(scope);
    }

    for (const [scope, job] of Array.from(this.sttJobs.entries())) {
      if (!scope.startsWith(prefix)) continue;
      if (nextVideoKey && job.snapshot.videoKey === nextVideoKey) continue;
      if (isSttStatusActive(job.snapshot.status)) {
        job.autoFollowUp = undefined;
        job.snapshot.status = 'cancelled';
        job.snapshot.updatedAt = this.now();
        job.controller.abort();
        this.notifyCompanionCancel(job);
        changed = true;
      }
      this.sttJobs.delete(scope);
    }

    if (changed) {
      this.notifyActiveCountIfChanged();
    }
  }

  public clearSettledJobs(tabId: number, videoKey: string): void {
    const scope = makeScopeKey(tabId, videoKey);
    const llm = this.llmJobs.get(scope);
    if (llm && llm.snapshot.status !== 'running') {
      this.llmJobs.delete(scope);
    }
    const stt = this.sttJobs.get(scope);
    if (stt && !isSttStatusActive(stt.snapshot.status)) {
      this.sttJobs.delete(scope);
    }
  }

  public handleTabRemoved(tabId: number): void {
    this.handleTabVideoChanged(tabId, null);
    const prefix = `${tabId}::`;
    for (const scope of Array.from(this.subscribers.keys())) {
      if (scope.startsWith(prefix)) {
        this.subscribers.delete(scope);
      }
    }
  }
}
