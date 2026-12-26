import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FileText,
  MessageSquare,
  Moon,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Video,
} from 'lucide-react';
import { buildChatMessages, buildSummaryMessages } from '../shared/prompts';
import {
  clearAllVideoCache,
  DEFAULT_SETTINGS,
  loadSettings,
  loadVideoCache,
  saveSettings,
  saveVideoCache,
} from '../shared/storage';
import {
  getTranscriptSourceLabel,
  getVideoKey,
  type AppSettings,
  type ChatMessage,
  type CompanionJobStatus,
  type ProviderProfile,
  type SttEngine,
  type SubtitleTrack,
  type SummaryPreset,
  type SummaryRecord,
  type TranscriptData,
  type VideoCacheEntry,
  type VideoInfo,
} from '../shared/types';
import { shouldApplyAsyncVideoResult } from '../shared/videoResolver';
import {
  fetchPlatformSubtitles,
  fetchSubtitleTrack,
  getActiveVideo,
  getPlaybackTime,
  pollCompanionJob,
  seekActiveVideo,
  startCompanionTranscribe,
  startLlmStream,
  testLlmProvider,
  type StreamHandle,
} from './api';
import { ChatTab } from './components/ChatTab';
import { SettingsView } from './components/SettingsView';
import { SttProgressBanner } from './components/SttProgressBanner';
import { SummaryTab } from './components/SummaryTab';
import { TranscriptTab } from './components/TranscriptTab';

type MainTab = 'summary' | 'chat' | 'transcript';

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);

  const [activeTab, setActiveTab] = useState<MainTab>('summary');
  const [video, setVideo] = useState<VideoInfo | null>(null);
  const [summaryPreset, setSummaryPreset] = useState<SummaryPreset>('concise');

  // Per-video state
  const [transcript, setTranscript] = useState<TranscriptData | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptHint, setTranscriptHint] = useState<string | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  const [summaries, setSummaries] = useState<Partial<Record<SummaryPreset, SummaryRecord>>>({});
  const [summaryStreaming, setSummaryStreaming] = useState(false);
  const [summaryStreamText, setSummaryStreamText] = useState('');
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatStreaming, setChatStreaming] = useState(false);
  const [chatStreamText, setChatStreamText] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  // Playback time sync
  const [currentTime, setCurrentTime] = useState(0);

  // STT Job state
  const [sttRunning, setSttRunning] = useState(false);
  const [sttStatus, setSttStatus] = useState<CompanionJobStatus>('queued');
  const [sttProgress, setSttProgress] = useState(0);
  const [sttMessage, setSttMessage] = useState<string | null>(null);
  const [sttChunkCurrent, setSttChunkCurrent] = useState<number | null>(null);
  const [sttChunkTotal, setSttChunkTotal] = useState<number | null>(null);
  const [sttElapsedSec, setSttElapsedSec] = useState(0);
  const [sttEngine, setSttEngine] = useState<SttEngine>('local');

  const summaryStreamRef = useRef<StreamHandle | null>(null);
  const chatStreamRef = useRef<StreamHandle | null>(null);
  const summaryRafRef = useRef<number | null>(null);
  const chatRafRef = useRef<number | null>(null);
  const currentVideoKeyRef = useRef<string | null>(null);
  const currentVideoCidRef = useRef<number | undefined>(undefined);
  const videoGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const sttSessionRef = useRef(0);
  const sttStartedAtRef = useRef<number>(0);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  const cancelSummaryRaf = useCallback(() => {
    if (summaryRafRef.current !== null) {
      window.cancelAnimationFrame(summaryRafRef.current);
      summaryRafRef.current = null;
    }
  }, []);

  const cancelChatRaf = useCallback(() => {
    if (chatRafRef.current !== null) {
      window.cancelAnimationFrame(chatRafRef.current);
      chatRafRef.current = null;
    }
  }, []);

  // Cleanup active streams and timers on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sttSessionRef.current += 1;
      cancelSummaryRaf();
      cancelChatRaf();
      summaryStreamRef.current?.abort();
      chatStreamRef.current?.abort();
    };
  }, [cancelSummaryRaf, cancelChatRaf]);

  const activeProvider: ProviderProfile =
    settings.providers.find((p) => p.id === settings.activeProviderId) ?? settings.providers[0];

  // Apply light/dark theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const dark =
        settings.theme === 'dark' ||
        (settings.theme === 'system' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches);
      root.classList.toggle('dark', dark);
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme]);

  // Load settings + quiet Magpie auto-discovery on first launch
  useEffect(() => {
    void (async () => {
      const loaded = await loadSettings();
      setSettings(loaded);
      setSummaryPreset(loaded.defaultSummaryPreset);
      setSettingsLoaded(true);

      const active = loaded.providers.find((p) => p.id === loaded.activeProviderId);
      if (active && active.type === 'magpie' && !active.model) {
        try {
          const res = await testLlmProvider(active);
          if (res.ok && res.models && res.models.length > 0) {
            const updated: AppSettings = {
              ...loaded,
              providers: loaded.providers.map((p) =>
                p.id === active.id
                  ? { ...p, models: res.models, model: res.models?.[0] ?? '' }
                  : p
              ),
            };
            setSettings(updated);
            await saveSettings(updated);
          }
        } catch {
          // Magpie may not be running; user can configure manually in Settings
        }
      }
    })();
  }, []);

  const persistVideoCache = useCallback(
    async (
      targetVideo: VideoInfo,
      patch: Partial<Pick<VideoCacheEntry, 'transcript' | 'summaries' | 'chatHistory'>>
    ) => {
      try {
        const key = getVideoKey(targetVideo);
        const existing = await loadVideoCache(key);
        const next: VideoCacheEntry = {
          videoInfo: targetVideo,
          transcript: patch.transcript !== undefined ? patch.transcript : existing?.transcript,
          summaries: patch.summaries !== undefined ? patch.summaries : existing?.summaries,
          chatHistory: patch.chatHistory !== undefined ? patch.chatHistory : existing?.chatHistory,
          updatedAt: Date.now(),
        };
        await saveVideoCache(key, next);
      } catch (err) {
        console.warn('[VideoSider] Failed to persist video cache:', err);
      }
    },
    []
  );

  const loadPlatformSubtitlesForVideo = useCallback(
    async (targetVideo: VideoInfo, expectedGen?: number): Promise<TranscriptData | null> => {
      const key = getVideoKey(targetVideo);
      const gen = expectedGen ?? videoGenerationRef.current;
      setTranscriptLoading(true);
      setTranscriptError(null);
      setTranscriptHint(null);
      try {
        const res = await fetchPlatformSubtitles(targetVideo);
        if (
          !shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey: key,
            targetGeneration: gen,
            resultVideoKey: res.transcript?.videoKey,
          })
        ) {
          return null;
        }
        if (res.ok && res.transcript) {
          setTranscript(res.transcript);
          setTranscriptHint(null);
          await persistVideoCache(targetVideo, { transcript: res.transcript });
          return res.transcript;
        }
        if (res.hint) {
          setTranscriptHint(res.hint);
        } else if (res.error) {
          setTranscriptError(res.error);
        }
        return null;
      } catch (err) {
        if (
          shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey: key,
            targetGeneration: gen,
          })
        ) {
          setTranscriptError(err instanceof Error ? err.message : String(err));
        }
        return null;
      } finally {
        if (
          shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey: key,
            targetGeneration: gen,
          })
        ) {
          setTranscriptLoading(false);
        }
      }
    },
    [persistVideoCache]
  );

  const resetSttUiState = useCallback(() => {
    setSttRunning(false);
    setSttStatus('queued');
    setSttMessage(null);
    setSttProgress(0);
    setSttChunkCurrent(null);
    setSttChunkTotal(null);
    setSttElapsedSec(0);
  }, []);

  const switchToVideo = useCallback(
    async (nextVideo: VideoInfo | null) => {
      const nextKey = nextVideo ? getVideoKey(nextVideo) : null;
      const cidChanged =
        Boolean(nextVideo?.cid) &&
        Boolean(currentVideoCidRef.current) &&
        nextVideo?.cid !== currentVideoCidRef.current;

      if (nextKey === currentVideoKeyRef.current && !cidChanged) {
        // Still update verified metadata (title/author/cid hydration) without wiping state
        if (nextVideo) {
          if (nextVideo.cid) currentVideoCidRef.current = nextVideo.cid;
          setVideo((prev) => (prev ? { ...prev, ...nextVideo } : nextVideo));
        }
        return;
      }

      // Abort any in-flight streams, subtitle fetches, and STT polling when switching videos
      const nextGen = ++videoGenerationRef.current;
      sttSessionRef.current += 1;
      cancelSummaryRaf();
      cancelChatRaf();
      summaryStreamRef.current?.abort();
      chatStreamRef.current?.abort();
      setSummaryStreaming(false);
      setSummaryStreamText('');
      setSummaryError(null);
      setChatStreaming(false);
      setChatStreamText('');
      setChatError(null);
      resetSttUiState();
      setCurrentTime(0);

      currentVideoKeyRef.current = nextKey;
      currentVideoCidRef.current = nextVideo?.cid;
      setVideo(nextVideo);

      if (!nextVideo || !nextKey) {
        setTranscript(null);
        setSummaries({});
        setChatHistory([]);
        setTranscriptHint(null);
        setTranscriptError(null);
        return;
      }

      const cached = await loadVideoCache(nextKey);
      if (
        !shouldApplyAsyncVideoResult({
          currentKey: currentVideoKeyRef.current,
          currentGeneration: videoGenerationRef.current,
          targetKey: nextKey,
          targetGeneration: nextGen,
        })
      ) {
        return;
      }

      setSummaries(cached?.summaries ?? {});
      setChatHistory(cached?.chatHistory ?? []);

      if (
        cached?.transcript &&
        cached.transcript.segments.length > 0 &&
        cached.transcript.videoKey === nextKey
      ) {
        setTranscript(cached.transcript);
        setTranscriptHint(null);
        setTranscriptError(null);
      } else {
        setTranscript(null);
        void loadPlatformSubtitlesForVideo(nextVideo, nextGen);
      }
    },
    [loadPlatformSubtitlesForVideo, cancelSummaryRaf, cancelChatRaf, resetSttUiState]
  );

  const refreshActiveVideo = useCallback(async () => {
    if (refreshInFlightRef.current) {
      // Queue one follow-up refresh so rapid tab/SPA switches are never dropped
      refreshQueuedRef.current = true;
      return refreshInFlightRef.current;
    }
    const run = (async () => {
      try {
        do {
          refreshQueuedRef.current = false;
          const info = await getActiveVideo();
          if (mountedRef.current) {
            await switchToVideo(info);
          }
        } while (refreshQueuedRef.current && mountedRef.current);
      } catch {
        // ignore
      } finally {
        refreshInFlightRef.current = null;
      }
    })();
    refreshInFlightRef.current = run;
    return run;
  }, [switchToVideo]);

  // Subscribe to background tab/video events (with bounded backoff if MV3 SW idles)
  useEffect(() => {
    if (!settingsLoaded) return;
    void refreshActiveVideo();

    let disposed = false;
    let port: chrome.runtime.Port | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    const connect = () => {
      if (disposed || !chrome.runtime?.id) return;
      try {
        const nextPort = chrome.runtime.connect({ name: 'videosider-events' });
        port = nextPort;
        nextPort.onMessage.addListener((msg: { type?: string; video?: VideoInfo | null }) => {
          reconnectAttempt = 0;
          if (msg.type === 'VIDEO_CHANGED') {
            void switchToVideo(msg.video ?? null);
          } else if (msg.type === 'ACTIVE_TAB_UPDATED') {
            void refreshActiveVideo();
          }
        });
        nextPort.onDisconnect.addListener(() => {
          if (port === nextPort) {
            port = null;
          }
          if (disposed || !chrome.runtime?.id) return;
          // MV3 Service Worker may sleep after ~30s idle; reconnect with bounded backoff
          if (reconnectAttempt >= 6) return;
          const delayMs = Math.min(15_000, 1000 * 2 ** reconnectAttempt);
          reconnectAttempt += 1;
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, delayMs);
        });
      } catch {
        // Extension context unavailable
      }
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      try {
        port?.disconnect();
      } catch {
        // ignore
      }
      port = null;
    };
  }, [settingsLoaded, refreshActiveVideo, switchToVideo]);

  // Lightweight playback time polling while viewing Transcript tab
  useEffect(() => {
    if (!video || activeTab !== 'transcript' || showSettings) return;
    let alive = true;

    const poll = async () => {
      const res = await getPlaybackTime(video.tabId);
      if (alive && res.ok) {
        setCurrentTime(res.currentTime);
      }
    };
    void poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [video, activeTab, showSettings]);

  const handleSeek = useCallback(
    (seconds: number) => {
      setCurrentTime(seconds);
      void seekActiveVideo(seconds, video?.tabId);
    },
    [video?.tabId]
  );

  // Live 1s elapsed ticker while STT is running
  useEffect(() => {
    if (!sttRunning) return;
    const timer = window.setInterval(() => {
      if (sttStartedAtRef.current > 0) {
        const localElapsed = Math.floor((Date.now() - sttStartedAtRef.current) / 1000);
        setSttElapsedSec((prev) => Math.max(prev, localElapsed));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sttRunning]);

  const handleCancelStt = useCallback(() => {
    sttSessionRef.current += 1;
    resetSttUiState();
  }, [resetSttUiState]);

  // Run Companion STT (local mlx-whisper or cloud STT)
  const runCompanionStt = useCallback(
    async (force = false): Promise<TranscriptData | null> => {
      if (!video) return null;
      const targetVideo = video;
      const targetKey = getVideoKey(targetVideo);
      const targetGen = videoGenerationRef.current;
      const sessionId = ++sttSessionRef.current;
      const isCurrentSession = () =>
        mountedRef.current &&
        sttSessionRef.current === sessionId &&
        shouldApplyAsyncVideoResult({
          currentKey: currentVideoKeyRef.current,
          currentGeneration: videoGenerationRef.current,
          targetKey,
          targetGeneration: targetGen,
        });

      sttStartedAtRef.current = Date.now();
      setSttRunning(true);
      setSttStatus('queued');
      setSttProgress(4);
      setSttMessage('正在提交语音转文字任务到 Companion…');
      setSttChunkCurrent(null);
      setSttChunkTotal(null);
      setSttElapsedSec(0);
      setSttEngine(settings.stt.engine);
      setTranscriptError(null);
      setSummaryError(null);

      try {
        const startRes = await startCompanionTranscribe(targetVideo, settings.stt, force);
        if (!isCurrentSession()) return null;
        if (!startRes.ok || !startRes.data) {
          throw new Error(
            startRes.error ||
              `无法连接本地 Companion (${settings.stt.companionUrl})，请确认已运行 ./scripts/start-companion.sh`
          );
        }

        let job = startRes.data;
        const applyJobState = (j: typeof job) => {
          setSttStatus(j.status);
          setSttProgress(j.progress ?? 10);
          setSttMessage(j.message || '处理中…');
          if (j.chunk_current !== undefined) setSttChunkCurrent(j.chunk_current ?? null);
          if (j.chunk_total !== undefined) setSttChunkTotal(j.chunk_total ?? null);
          if (typeof j.elapsed_sec === 'number' && Number.isFinite(j.elapsed_sec)) {
            setSttElapsedSec((prev) => Math.max(prev, Math.floor(j.elapsed_sec!)));
          }
          if (j.engine) setSttEngine(j.engine);
        };
        applyJobState(job);

        const MAX_POLL_ATTEMPTS = 900;
        let polls = 0;
        while (job.status !== 'completed' && job.status !== 'failed') {
          if (polls >= MAX_POLL_ATTEMPTS) {
            throw new Error('语音转文字任务等待超时，请检查 Companion 日志');
          }
          polls += 1;
          await new Promise((r) => window.setTimeout(r, 1000));
          if (!isCurrentSession()) {
            return null;
          }
          const pollRes = await pollCompanionJob(settings.stt.companionUrl, job.job_id);
          if (!isCurrentSession()) {
            return null;
          }
          if (!pollRes.ok || !pollRes.data) {
            throw new Error(pollRes.error || '轮询 Companion 任务状态失败');
          }
          job = pollRes.data;
          applyJobState(job);
        }

        if (job.status === 'failed') {
          throw new Error(job.error || '语音转文字任务失败');
        }

        const result = job.result;
        if (!result || !Array.isArray(result.segments) || result.segments.length === 0) {
          throw new Error('语音转文字未识别到有效语音内容');
        }

        const source = result.engine === 'cloud' ? 'cloud-stt' : 'local-mlx-whisper';
        const existingTracks =
          transcript && transcript.videoKey === targetKey ? transcript.tracks : undefined;
        const newTranscript: TranscriptData = {
          videoKey: targetKey,
          segments: result.segments,
          source,
          sourceLabel: result.source_label || getTranscriptSourceLabel(source),
          language: result.language ?? undefined,
          tracks: existingTracks,
          fetchedAt: Date.now(),
        };

        if (isCurrentSession()) {
          setTranscript(newTranscript);
          setTranscriptHint(null);
          await persistVideoCache(targetVideo, { transcript: newTranscript });
        }
        return newTranscript;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isCurrentSession()) {
          setTranscriptError(msg);
          setSummaryError(msg);
        }
        return null;
      } finally {
        if (isCurrentSession()) {
          resetSttUiState();
        }
      }
    },
    [video, settings.stt, transcript, persistVideoCache, resetSttUiState]
  );

  // Generate streaming summary
  const handleGenerateSummary = useCallback(
    async (preset: SummaryPreset, explicitTranscript?: TranscriptData | null) => {
      if (!video) return;
      if (!activeProvider.model.trim()) {
        setSummaryError('请先在设置中配置并选择大模型');
        return;
      }

      const targetVideo = video;
      const targetKey = getVideoKey(targetVideo);
      const targetGen = videoGenerationRef.current;

      // Never accept a transcript belonging to a different video
      const candidateTranscript = explicitTranscript ?? transcript;
      let activeTranscript =
        candidateTranscript && candidateTranscript.videoKey === targetKey
          ? candidateTranscript
          : null;

      if (!activeTranscript || activeTranscript.segments.length === 0) {
        activeTranscript = await loadPlatformSubtitlesForVideo(targetVideo, targetGen);
        if (
          !shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey,
            targetGeneration: targetGen,
            resultVideoKey: activeTranscript?.videoKey,
          })
        ) {
          return;
        }
        if (!activeTranscript || activeTranscript.segments.length === 0) {
          setSummaryError(
            '当前视频暂无平台字幕，请点击下方「使用语音转文字 (STT) 提取字幕并总结」。'
          );
          return;
        }
      }

      cancelSummaryRaf();
      summaryStreamRef.current?.abort();
      setSummaryError(null);
      setSummaryStreamText('');
      setSummaryStreaming(true);

      const messages = buildSummaryMessages(targetVideo, activeTranscript.segments, preset);

      let accumulated = '';
      summaryStreamRef.current = startLlmStream(activeProvider, messages, {
        onDelta: (chunk) => {
          if (
            !mountedRef.current ||
            !shouldApplyAsyncVideoResult({
              currentKey: currentVideoKeyRef.current,
              currentGeneration: videoGenerationRef.current,
              targetKey,
              targetGeneration: targetGen,
            })
          ) {
            return;
          }
          accumulated += chunk;
          if (summaryRafRef.current === null) {
            summaryRafRef.current = window.requestAnimationFrame(() => {
              summaryRafRef.current = null;
              if (
                mountedRef.current &&
                shouldApplyAsyncVideoResult({
                  currentKey: currentVideoKeyRef.current,
                  currentGeneration: videoGenerationRef.current,
                  targetKey,
                  targetGeneration: targetGen,
                })
              ) {
                setSummaryStreamText(accumulated);
              }
            });
          }
        },
        onDone: () => {
          cancelSummaryRaf();
          if (
            !mountedRef.current ||
            !shouldApplyAsyncVideoResult({
              currentKey: currentVideoKeyRef.current,
              currentGeneration: videoGenerationRef.current,
              targetKey,
              targetGeneration: targetGen,
            })
          ) {
            return;
          }
          setSummaryStreaming(false);
          if (accumulated.trim()) {
            const record: SummaryRecord = {
              content: accumulated,
              model: activeProvider.model,
              updatedAt: Date.now(),
            };
            setSummaries((prev) => {
              const next = { ...prev, [preset]: record };
              void persistVideoCache(targetVideo, { summaries: next });
              return next;
            });
          }
          setSummaryStreamText('');
        },
        onError: (err) => {
          cancelSummaryRaf();
          if (
            !mountedRef.current ||
            !shouldApplyAsyncVideoResult({
              currentKey: currentVideoKeyRef.current,
              currentGeneration: videoGenerationRef.current,
              targetKey,
              targetGeneration: targetGen,
            })
          ) {
            return;
          }
          setSummaryStreaming(false);
          setSummaryError(err);
        },
      });
    },
    [video, activeProvider, transcript, loadPlatformSubtitlesForVideo, persistVideoCache, cancelSummaryRaf]
  );

  const handleRunSttAndSummarize = useCallback(async () => {
    const newTranscript = await runCompanionStt(false);
    if (newTranscript && newTranscript.videoKey === currentVideoKeyRef.current) {
      await handleGenerateSummary(summaryPreset, newTranscript);
    }
  }, [runCompanionStt, handleGenerateSummary, summaryPreset]);

  // Send AI chat message
  const handleSendChat = useCallback(
    async (question: string) => {
      if (!video) return;
      if (!activeProvider.model.trim()) {
        setChatError('请先在设置中配置并选择大模型');
        return;
      }

      const targetVideo = video;
      const targetKey = getVideoKey(targetVideo);
      const targetGen = videoGenerationRef.current;

      let activeTranscript =
        transcript && transcript.videoKey === targetKey ? transcript : null;
      if (!activeTranscript && !transcriptLoading && !transcriptHint) {
        activeTranscript = await loadPlatformSubtitlesForVideo(targetVideo, targetGen);
        if (
          !shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey,
            targetGeneration: targetGen,
            resultVideoKey: activeTranscript?.videoKey,
          })
        ) {
          return;
        }
      }

      const userMsg: ChatMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: question,
        createdAt: Date.now(),
      };

      const historyBefore = chatHistory;
      const nextWithUser = [...historyBefore, userMsg];
      setChatHistory(nextWithUser);
      setChatError(null);
      setChatStreamText('');
      setChatStreaming(true);

      const llmMessages = buildChatMessages(
        targetVideo,
        activeTranscript?.segments ?? [],
        historyBefore,
        question
      );

      cancelChatRaf();
      chatStreamRef.current?.abort();
      let accumulated = '';
      chatStreamRef.current = startLlmStream(activeProvider, llmMessages, {
        onDelta: (chunk) => {
          if (
            !mountedRef.current ||
            !shouldApplyAsyncVideoResult({
              currentKey: currentVideoKeyRef.current,
              currentGeneration: videoGenerationRef.current,
              targetKey,
              targetGeneration: targetGen,
            })
          ) {
            return;
          }
          accumulated += chunk;
          if (chatRafRef.current === null) {
            chatRafRef.current = window.requestAnimationFrame(() => {
              chatRafRef.current = null;
              if (
                mountedRef.current &&
                shouldApplyAsyncVideoResult({
                  currentKey: currentVideoKeyRef.current,
                  currentGeneration: videoGenerationRef.current,
                  targetKey,
                  targetGeneration: targetGen,
                })
              ) {
                setChatStreamText(accumulated);
              }
            });
          }
        },
        onDone: () => {
          cancelChatRaf();
          if (
            !mountedRef.current ||
            !shouldApplyAsyncVideoResult({
              currentKey: currentVideoKeyRef.current,
              currentGeneration: videoGenerationRef.current,
              targetKey,
              targetGeneration: targetGen,
            })
          ) {
            return;
          }
          setChatStreaming(false);
          if (accumulated.trim()) {
            const assistantMsg: ChatMessage = {
              id: `a_${Date.now()}`,
              role: 'assistant',
              content: accumulated,
              createdAt: Date.now(),
            };
            const finalHistory = [...nextWithUser, assistantMsg];
            setChatHistory(finalHistory);
            void persistVideoCache(targetVideo, { chatHistory: finalHistory });
          }
          setChatStreamText('');
        },
        onError: (err) => {
          cancelChatRaf();
          if (
            !mountedRef.current ||
            !shouldApplyAsyncVideoResult({
              currentKey: currentVideoKeyRef.current,
              currentGeneration: videoGenerationRef.current,
              targetKey,
              targetGeneration: targetGen,
            })
          ) {
            return;
          }
          setChatStreaming(false);
          setChatError(err);
        },
      });
    },
    [
      video,
      activeProvider,
      transcript,
      transcriptLoading,
      transcriptHint,
      chatHistory,
      loadPlatformSubtitlesForVideo,
      persistVideoCache,
      cancelChatRaf,
    ]
  );

  const handleSelectTrack = useCallback(
    async (track: SubtitleTrack) => {
      if (!video) return;
      const targetVideo = video;
      const targetKey = getVideoKey(targetVideo);
      const targetGen = videoGenerationRef.current;

      setTranscriptLoading(true);
      setTranscriptError(null);
      try {
        const res = await fetchSubtitleTrack(targetVideo, track);
        if (
          !shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey,
            targetGeneration: targetGen,
            resultVideoKey: res.transcript?.videoKey,
          })
        ) {
          return;
        }
        if (res.ok && res.transcript) {
          const merged: TranscriptData = {
            ...res.transcript,
            tracks: transcript && transcript.videoKey === targetKey ? transcript.tracks : undefined,
          };
          setTranscript(merged);
          await persistVideoCache(targetVideo, { transcript: merged });
        } else if (res.error) {
          setTranscriptError(res.error);
        }
      } finally {
        if (
          shouldApplyAsyncVideoResult({
            currentKey: currentVideoKeyRef.current,
            currentGeneration: videoGenerationRef.current,
            targetKey,
            targetGeneration: targetGen,
          })
        ) {
          setTranscriptLoading(false);
        }
      }
    },
    [video, transcript, persistVideoCache]
  );

  const handleSaveSettings = async (next: AppSettings) => {
    setSettings(next);
    await saveSettings(next);
  };

  const handleQuickSwitchProvider = async (providerId: string, model?: string) => {
    const next: AppSettings = {
      ...settings,
      activeProviderId: providerId,
      providers: model
        ? settings.providers.map((p) => (p.id === providerId ? { ...p, model } : p))
        : settings.providers,
    };
    setSettings(next);
    await saveSettings(next);
    setShowModelMenu(false);
  };

  const toggleTheme = async () => {
    const nextTheme = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
    const next = { ...settings, theme: nextTheme as AppSettings['theme'] };
    setSettings(next);
    await saveSettings(next);
  };

  if (showSettings) {
    return (
      <SettingsView
        settings={settings}
        onSave={handleSaveSettings}
        onClearExtensionCache={async () => {
          await clearAllVideoCache();
          setSummaries({});
          setChatHistory([]);
          setTranscript(null);
        }}
        onBack={() => setShowSettings(false)}
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Bar */}
      <header className="relative flex shrink-0 items-center justify-between border-b border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-brand-600 to-violet-600 text-white shadow-sm">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="text-[14px] font-bold tracking-tight text-slate-900 dark:text-white">
            VideoSider
          </span>
        </div>

        <div className="flex items-center gap-1">
          {/* Quick Provider / Model Switcher */}
          <button
            type="button"
            onClick={() => setShowModelMenu((v) => !v)}
            className="inline-flex max-w-[165px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11.5px] font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            title={`${activeProvider.name}: ${activeProvider.model || '未选择模型'}`}
          >
            <span className="truncate">{activeProvider.model || activeProvider.name}</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          </button>

          <button
            type="button"
            onClick={() => void toggleTheme()}
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            title="切换浅色/深色主题"
          >
            <Sun className="hidden h-4 w-4 dark:block" />
            <Moon className="block h-4 w-4 dark:hidden" />
          </button>

          <button
            type="button"
            onClick={() => {
              setShowModelMenu(false);
              setShowSettings(true);
            }}
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            title="设置 (Magpie / API Key / 本地 STT)"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>

        {/* Quick Model Switcher Popover */}
        {showModelMenu && (
          <div className="absolute right-3 top-11 z-30 w-64 rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="mb-1.5 px-1.5 text-[11px] font-semibold text-slate-400">
              切换模型提供商
            </div>
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {settings.providers.map((p) => {
                const isSelected = p.id === activeProvider.id;
                return (
                  <div key={p.id}>
                    <button
                      type="button"
                      onClick={() => void handleQuickSwitchProvider(p.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] transition ${
                        isSelected
                          ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-500/20 dark:text-brand-200'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="truncate">{p.name}</span>
                      <span className="ml-2 max-w-[100px] truncate font-mono text-[10.5px] opacity-70">
                        {p.model || '未设'}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowModelMenu(false);
                setShowSettings(true);
              }}
              className="mt-1.5 w-full rounded-lg border-t border-slate-100 pt-1.5 text-center text-[11.5px] font-medium text-brand-600 hover:underline dark:border-slate-800 dark:text-brand-400"
            >
              管理所有模型与 Magpie 网关 →
            </button>
          </div>
        )}
      </header>

      {/* Active Video Context Banner */}
      {video ? (
        <>
          <div className="shrink-0 border-b border-slate-200/80 bg-white/90 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                      video.platform === 'youtube'
                        ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300'
                        : 'bg-pink-100 text-pink-700 dark:bg-pink-500/20 dark:text-pink-300'
                    }`}
                  >
                    {video.platform === 'youtube' ? 'YouTube' : 'Bilibili'}
                  </span>
                  {video.page && video.page > 1 && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      P{video.page}
                    </span>
                  )}
                  {video.author && (
                    <span className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {video.author}
                    </span>
                  )}
                </div>
                <h1
                  className="mt-1 line-clamp-2 text-[12.5px] font-semibold leading-snug text-slate-800 dark:text-slate-100"
                  title={video.title}
                >
                  {video.title}
                </h1>
              </div>

              <button
                type="button"
                onClick={() => void refreshActiveVideo()}
                className="mt-0.5 shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                title="重新检测当前视频"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 3 Main Tabs */}
          <nav className="grid shrink-0 grid-cols-3 border-b border-slate-200/80 bg-white px-2 dark:border-slate-800 dark:bg-slate-900">
            {(
              [
                ['summary', '总结', Sparkles],
                ['chat', 'AI 对话', MessageSquare],
                ['transcript', '字幕', FileText],
              ] as const
            ).map(([id, label, Icon]) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-[12.5px] font-medium transition ${
                    active
                      ? 'border-brand-600 text-brand-600 dark:border-brand-400 dark:text-brand-300'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          {/* Prominent Live STT Progress Banner (consistently visible across all 3 tabs) */}
          {sttRunning && (
            <SttProgressBanner
              status={sttStatus}
              progress={sttProgress}
              message={sttMessage}
              chunkCurrent={sttChunkCurrent}
              chunkTotal={sttChunkTotal}
              elapsedSec={sttElapsedSec}
              engine={sttEngine}
              onCancel={handleCancelStt}
            />
          )}

          {/* Main Workspace */}
          <main className="flex-1 overflow-hidden">
            {activeTab === 'summary' && (
              <SummaryTab
                preset={summaryPreset}
                onPresetChange={setSummaryPreset}
                summary={summaries[summaryPreset]}
                streamingText={summaryStreamText}
                isStreaming={summaryStreaming}
                error={summaryError}
                transcript={transcript}
                transcriptLoading={transcriptLoading}
                transcriptHint={transcriptHint}
                sttRunning={sttRunning}
                hasActiveModel={Boolean(activeProvider.model.trim())}
                onGenerate={(p) => void handleGenerateSummary(p)}
                onStop={() => {
                  cancelSummaryRaf();
                  summaryStreamRef.current?.abort();
                  setSummaryStreaming(false);
                }}
                onRunSttAndSummarize={() => void handleRunSttAndSummarize()}
                onSeek={handleSeek}
                onOpenSettings={() => setShowSettings(true)}
              />
            )}

            {activeTab === 'chat' && (
              <ChatTab
                messages={chatHistory}
                streamingText={chatStreamText}
                isStreaming={chatStreaming}
                error={chatError}
                transcript={transcript}
                onSend={(q) => void handleSendChat(q)}
                onStop={() => {
                  cancelChatRaf();
                  chatStreamRef.current?.abort();
                  setChatStreaming(false);
                }}
                onClear={() => {
                  setChatHistory([]);
                  if (video) {
                    void persistVideoCache(video, { chatHistory: [] });
                  }
                }}
                onSeek={handleSeek}
              />
            )}

            {activeTab === 'transcript' && (
              <TranscriptTab
                transcript={transcript}
                loading={transcriptLoading}
                hint={transcriptHint}
                error={transcriptError}
                currentTime={currentTime}
                sttRunning={sttRunning}
                onRefreshPlatform={() => video && void loadPlatformSubtitlesForVideo(video)}
                onSelectTrack={(track) => void handleSelectTrack(track)}
                onRunStt={(force) => void runCompanionStt(force)}
                onSeek={handleSeek}
              />
            )}
          </main>
        </>
      ) : (
        /* Empty State when not on a YouTube or Bilibili video page */
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
            <Video className="h-6 w-6" />
          </div>
          <h2 className="text-[14.5px] font-semibold text-slate-800 dark:text-slate-100">
            请打开一个 Bilibili 或 YouTube 视频页面
          </h2>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
            VideoSider 会自动识别当前播放的视频、提取字幕，支持一键中文总结、时间戳跳转与 AI 对话。
          </p>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => void refreshActiveVideo()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>重新检测</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-brand-700"
            >
              <Settings className="h-3.5 w-3.5" />
              <span>配置模型 / STT</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
