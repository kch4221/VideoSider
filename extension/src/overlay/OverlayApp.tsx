import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cat,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  GripHorizontal,
  LayoutPanelTop,
  MessageSquare,
  Minus,
  Moon,
  Palette,
  PanelRight,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react';
import {
  DISPLAY_MODE_STORAGE_KEY,
  normalizeDisplayMode,
  resolveEffectiveDisplayMode,
  type CardDisplayMode,
} from '../shared/bilibiliAnchor';
import {
  BILIBILI_THEME_STORAGE_KEY,
  getAvailableThemePresets,
  getBilibiliPresetMeta,
  GLASS_STRENGTH_OPTIONS,
  normalizeBilibiliThemeSettings,
  resolveEffectiveThemePreset,
  type BilibiliThemeSettings,
} from '../shared/bilibiliTheme';
import {
  clampCardGeometry,
  clampDockLauncherTop,
  getDefaultCardGeometry,
  getDefaultDockLauncherTop,
  getSiderDockedGeometry,
  isCardDockedAtSiderPosition,
} from '../shared/floatingCard';
import {
  buildUnifiedChatMessages,
  createPendingChatAction,
  evaluateSttInterception,
  resolveImagesForChatAction,
} from '../shared/prompts';
import { getVisibleImageAttachments } from '../shared/frameCapture';
import {
  buildCompanionCueCacheKey,
  buildFallbackCompanionCues,
  ensureOutroCue,
  planCompanionCues,
  planSubtitleCompanionCues,
  type CompanionCue,
} from '../shared/companionPlanner';
import {
  buildCompactMemoryForCompanionPrompt,
  loadCompanionMemory,
  shouldTriggerCompanionMemoryUpdate,
} from '../shared/companionMemory';
import {
  selectPeakWindowsFromHistogram,
  type DanmakuHighlight,
  type DanmakuItem,
  type HotCommentItem,
} from '../shared/danmaku';
import {
  COMPANION_DENSITY_CONFIGS,
  resolveCompanionScheduleBudget,
  resolveEffectiveTtsConfig,
  type CompanionPosition,
  type CompanionSize,
  type Live2DCompanionSettings,
} from '../shared/live2dSettings';
import {
  clearAllVideoCache,
  clearCardGeometry,
  DEFAULT_SETTINGS,
  loadCardGeometry,
  loadCompanionCueCache,
  loadDisplayModePreference,
  loadDockLauncherTop,
  loadSettings,
  loadVideoCache,
  saveCardGeometry,
  saveCompanionCueCache,
  saveDisplayModePreference,
  saveDockLauncherTop,
  saveSettings,
  saveVideoCache,
} from '../shared/storage';
import { formatTimestamp } from '../shared/timestamps';
import { assessTranscriptQuality } from '../shared/transcript';
import {
  getVideoKey,
  type AppSettings,
  type ChatActionKind,
  type ChatImageAttachment,
  type ChatMessage,
  type FloatingCardGeometry,
  type LlmJobSnapshot,
  type PendingChatAction,
  type PlaybackContext,
  type ProviderProfile,
  type SttEngine,
  type SttJobSnapshot,
  type SttPromptReasonKind,
  type SubtitleTrack,
  type TabJobsState,
  type TranscriptData,
  type VideoCacheEntry,
  type VideoInfo,
} from '../shared/types';
import { shouldApplyAsyncVideoResult } from '../shared/videoResolver';
import {
  ActiveWatchTimeTracker,
  loadWatchHistory,
  recordLocalWatchProgress,
} from '../shared/watchHistory';
import {
  cancelBackgroundLlmJob,
  cancelBackgroundSttJob,
  clearSettledTabJobs,
  connectTabChannel,
  fetchCompanionMaterials,
  fetchPlatformSubtitles,
  fetchSubtitleTrack,
  generateCompanionScript,
  getTabJobState,
  notifyVideoNavigated,
  resolveTabVideo,
  startBackgroundLlmJob,
  startBackgroundSttJob,
  synthesizeCompanionTts,
  testLlmProvider,
  transcribeVoiceAudio,
  triggerCompanionMemoryUpdate,
  type TabChannelHandle,
} from './api';
import { ChatTab } from './components/ChatTab';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FloatingCardShell, type OverlaySurfaceTone } from './components/FloatingCardShell';
import {
  Live2DCompanion,
  type Live2DCompanionHandle,
} from './components/Live2DCompanion';
import { SettingsView } from './components/SettingsView';
import { TranscriptTab } from './components/TranscriptTab';
import { CompanionController } from './live2d/companionController';
import { MessageTtsReader } from './live2d/messageTtsReader';
import type { HostPlacementController } from './hostPlacement';
import {
  captureCurrentVideoFrame,
  extractVideoInfoFromDom,
  extractYouTubeDomComments,
  findActiveVideoElement,
  getPlaybackTimeFromDom,
  pauseVideoInDom,
  readVideoPlaybackState,
  seekVideoInDom,
  subscribeToVideoPlayback,
  type VideoPlaybackState,
} from './videoDom';

type MainTab = 'chat' | 'transcript';

function isSttSnapshotActive(job: SttJobSnapshot | null): boolean {
  if (!job) return false;
  return (
    job.status === 'submitting' ||
    job.status === 'queued' ||
    job.status === 'resolving' ||
    job.status === 'downloading' ||
    job.status === 'converting' ||
    job.status === 'transcribing'
  );
}

function buildSttProgressChatMessage(job: SttJobSnapshot): ChatMessage {
  const id = job.progressMessageId || `stt_prog_${job.jobId}`;
  return {
    id,
    role: 'assistant',
    content: job.message,
    createdAt: job.startedAt,
    kind: 'stt_progress',
    sttProgress: {
      jobId: job.jobId,
      status: job.status,
      progress: job.progress,
      message: job.message,
      engine: job.engine,
      chunkCurrent: job.chunkCurrent,
      chunkTotal: job.chunkTotal,
      concurrency: job.concurrency,
      elapsedSec: job.elapsedSec,
      error: job.error,
      segmentCount: job.transcript?.segments.length,
      sourceLabel: job.transcript?.sourceLabel,
      pendingAction: job.pendingAction,
    },
  };
}

function sanitizeChatHistoryForStorage(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((m) => {
    // Do not persist unresolved ephemeral prompts or half-running spinners across full browser restarts
    if (m.kind === 'stt_prompt' && !m.sttPrompt?.resolution) return false;
    if (m.kind === 'stt_progress') {
      return m.sttProgress?.status === 'completed';
    }
    return true;
  });
}

export interface OverlayAppProps {
  videoUrl: string;
  videoIdentityKey: string;
  openSignal: number;
  toggleSignal: number;
  inlineAnchorAvailable?: boolean;
  inlineAnchorPending?: boolean;
  hostPlacement?: HostPlacementController;
}

export const OverlayApp: React.FC<OverlayAppProps> = ({
  videoUrl,
  videoIdentityKey,
  openSignal,
  toggleSignal,
  inlineAnchorAvailable = false,
  inlineAnchorPending = false,
  hostPlacement,
}) => {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [isDark, setIsDark] = useState(false);

  const [displayModePreference, setDisplayModePreference] = useState<CardDisplayMode | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [chatInputDraft, setChatInputDraft] = useState('');
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [geometry, setGeometry] = useState<FloatingCardGeometry>(() =>
    getDefaultCardGeometry({ width: window.innerWidth, height: window.innerHeight })
  );
  const [dockLauncherTop, setDockLauncherTop] = useState<number>(() =>
    getDefaultDockLauncherTop(window.innerHeight)
  );
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [showSettings, setShowSettings] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const [activeTab, setActiveTab] = useState<MainTab>('chat');

  const [video, setVideo] = useState<VideoInfo | null>(() => extractVideoInfoFromDom());
  const [transcript, setTranscript] = useState<TranscriptData | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptHint, setTranscriptHint] = useState<string | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [llmJob, setLlmJob] = useState<LlmJobSnapshot | null>(null);
  const [sttJob, setSttJob] = useState<SttJobSnapshot | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [playbackState, setPlaybackState] = useState<VideoPlaybackState>(() =>
    readVideoPlaybackState(findActiveVideoElement())
  );
  const [includePlaybackContext, setIncludePlaybackContext] = useState(true);
  const [manualFrame, setManualFrame] = useState<ChatImageAttachment | null>(null);
  const [silentPauseFrame, setSilentPauseFrame] = useState<ChatImageAttachment | null>(null);
  const [capturingFrame, setCapturingFrame] = useState(false);
  const [visionRetryContext, setVisionRetryContext] = useState<{
    video: VideoInfo;
    transcript: TranscriptData | null;
    historyBefore: ChatMessage[];
    pendingAction: PendingChatAction;
    userMessageId?: string;
  } | null>(null);

  const currentVideoKeyRef = useRef<string | null>(null);
  const videoGenerationRef = useRef(0);
  const transcriptCheckedRef = useRef(false);
  const bypassedIncompleteRef = useRef<Set<string>>(new Set());
  const chatHistoryRef = useRef<ChatMessage[]>([]);
  const cardOpenRef = useRef(cardOpen);
  const manualFrameRef = useRef<ChatImageAttachment | null>(manualFrame);
  const silentPauseFrameRef = useRef<ChatImageAttachment | null>(silentPauseFrame);
  const captureSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const channelRef = useRef<TabChannelHandle | null>(null);
  const prevOpenSignalRef = useRef(openSignal);
  const prevToggleSignalRef = useRef(toggleSignal);

  // Live2D Watch-Together Companion state & imperative controller refs (zero 60fps React re-renders)
  const [companionActiveCue, setCompanionActiveCue] = useState<CompanionCue | null>(null);
  const [companionSpeaking, setCompanionSpeaking] = useState(false);
  const [companionExternalReading, setCompanionExternalReading] = useState(false);
  const [companionLoadingScript, setCompanionLoadingScript] = useState(false);
  const [companionCueCount, setCompanionCueCount] = useState(0);
  const [companionStatusNote, setCompanionStatusNote] = useState<string | null>(null);
  const [readingMessageId, setReadingMessageId] = useState<string | null>(null);
  const [readingLoading, setReadingLoading] = useState(false);
  const readingMessageIdRef = useRef<string | null>(null);
  const messageTtsReaderRef = useRef<MessageTtsReader | null>(null);
  const live2dRef = useRef<Live2DCompanionHandle | null>(null);
  const companionCtrlRef = useRef<CompanionController | null>(null);
  const companionGenRef = useRef(0);
  const companionLoadedKeyRef = useRef<string | null>(null);
  const companionPendingReadyGreetingRef = useRef(false);
  const seenActiveSttJobIdsRef = useRef<Set<string>>(new Set());
  const notifiedSttJobIdsRef = useRef<Set<string>>(new Set());
  const seenRunningLlmIdsRef = useRef<Set<string>>(new Set());
  const notifiedLlmIdsRef = useRef<Set<string>>(new Set());
  const companionMaterialsRef = useRef<{
    videoKey: string;
    danmaku: DanmakuHighlight[];
    hotComments: HotCommentItem[];
    description?: string;
  } | null>(null);
  const companionNoteTimerRef = useRef<number | null>(null);
  const watchTrackerRef = useRef<ActiveWatchTimeTracker>(new ActiveWatchTimeTracker());
  const lastWatchFlushAtRef = useRef<number>(0);
  const memoryTriggeredKeysRef = useRef<Set<string>>(new Set());
  const settingsRef = useRef<AppSettings>(settings);
  const videoRef = useRef<VideoInfo | null>(video);
  const transcriptRef = useRef<TranscriptData | null>(transcript);
  const activeProviderRef = useRef<ProviderProfile>(settings.providers[0]);

  useEffect(() => {
    chatHistoryRef.current = chatHistory;
  }, [chatHistory]);

  useEffect(() => {
    cardOpenRef.current = cardOpen;
  }, [cardOpen]);

  useEffect(() => {
    manualFrameRef.current = manualFrame;
  }, [manualFrame]);

  useEffect(() => {
    silentPauseFrameRef.current = silentPauseFrame;
  }, [silentPauseFrame]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      channelRef.current?.dispose();
      channelRef.current = null;
    };
  }, []);

  // Respond to Chrome toolbar icon toggle/open commands
  useEffect(() => {
    if (openSignal !== prevOpenSignalRef.current) {
      prevOpenSignalRef.current = openSignal;
      setCardOpen(true);
      window.requestAnimationFrame(() => hostPlacement?.scrollIntoView());
    }
  }, [openSignal, hostPlacement]);

  useEffect(() => {
    if (toggleSignal !== prevToggleSignalRef.current) {
      prevToggleSignalRef.current = toggleSignal;
      setCardOpen((prev) => {
        const next = !prev;
        if (next) {
          window.requestAnimationFrame(() => hostPlacement?.scrollIntoView());
        }
        return next;
      });
    }
  }, [toggleSignal, hostPlacement]);

  const showToast = useCallback((message: string, durationMs = 2200) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  const activeProvider: ProviderProfile =
    settings.providers.find((p) => p.id === settings.activeProviderId) ?? settings.providers[0];

  settingsRef.current = settings;
  videoRef.current = video;
  transcriptRef.current = transcript;
  activeProviderRef.current = activeProvider;

  // Resolve light/dark theme inside Shadow DOM (never mutating host page <html>)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const compute = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq.matches);
      setIsDark(dark);
    };
    compute();
    mq.addEventListener('change', compute);
    return () => mq.removeEventListener('change', compute);
  }, [settings.theme]);

  // Track live viewport size for Sider right-edge dock detection
  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Load settings, display mode preference, card geometry, dock launcher top, and quiet Magpie model auto-discovery
  useEffect(() => {
    void (async () => {
      const [loadedSettings, savedGeom, savedDockTop, savedDisplayMode] = await Promise.all([
        loadSettings(),
        loadCardGeometry(),
        loadDockLauncherTop(),
        loadDisplayModePreference(),
      ]);
      if (!mountedRef.current) return;

      setSettings(loadedSettings);
      setDisplayModePreference(savedDisplayMode);
      setSettingsLoaded(true);

      if (savedGeom) {
        setGeometry(
          clampCardGeometry(savedGeom, {
            width: window.innerWidth,
            height: window.innerHeight,
          })
        );
      }
      if (savedDockTop !== null) {
        setDockLauncherTop(clampDockLauncherTop(savedDockTop, window.innerHeight));
      }

      const active = loadedSettings.providers.find(
        (p) => p.id === loadedSettings.activeProviderId
      );
      if (active && active.type === 'magpie' && !active.model) {
        try {
          const res = await testLlmProvider(active);
          if (mountedRef.current && res.ok && res.models && res.models.length > 0) {
            const updated: AppSettings = {
              ...loadedSettings,
              providers: loadedSettings.providers.map((p) =>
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

    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== 'local') return;
      if (changes.videosider_settings_v1?.newValue) {
        void loadSettings().then((next) => {
          if (mountedRef.current) setSettings(next);
        });
      } else if (changes[BILIBILI_THEME_STORAGE_KEY]?.newValue) {
        const nextTheme = normalizeBilibiliThemeSettings(
          changes[BILIBILI_THEME_STORAGE_KEY].newValue
        );
        setSettings((prev) => ({ ...prev, bilibiliTheme: nextTheme }));
      }
      if (changes[DISPLAY_MODE_STORAGE_KEY]) {
        setDisplayModePreference(
          normalizeDisplayMode(changes[DISPLAY_MODE_STORAGE_KEY].newValue)
        );
      }
    };
    chrome.storage.onChanged.addListener(onStorageChange);
    return () => chrome.storage.onChanged.removeListener(onStorageChange);
  }, []);

  const persistVideoCache = useCallback(
    async (
      targetVideo: VideoInfo,
      patch: Partial<Pick<VideoCacheEntry, 'transcript' | 'chatHistory'>>
    ) => {
      try {
        const key = getVideoKey(targetVideo);
        const existing = await loadVideoCache(key);
        const next: VideoCacheEntry = {
          videoInfo: targetVideo,
          transcript: patch.transcript !== undefined ? patch.transcript : existing?.transcript,
          chatHistory:
            patch.chatHistory !== undefined
              ? sanitizeChatHistoryForStorage(patch.chatHistory)
              : existing?.chatHistory,
          updatedAt: Date.now(),
        };
        await saveVideoCache(key, next);
      } catch (err) {
        console.warn('[VideoSider] Failed to persist video cache:', err);
      }
    },
    []
  );

  // Apply an incoming background LLM job snapshot into local React state seamlessly
  const applyLlmSnapshot = useCallback((job: LlmJobSnapshot | null) => {
    if (!mountedRef.current) return;
    if (job && job.videoKey !== currentVideoKeyRef.current) return;

    setLlmJob(job);
    if (!job) return;

    if (job.status === 'running') {
      seenRunningLlmIdsRef.current.add(job.requestId);
      setChatError(null);
      return;
    }

    if (job.status === 'completed') {
      setChatError(null);
      setVisionRetryContext(null);
      if (job.accumulatedText.trim().length > 0) {
        setChatHistory((prev) => {
          const existsIdx = prev.findIndex((m) => m.id === job.assistantMessageId);
          const assistantMsg: ChatMessage = {
            id: job.assistantMessageId,
            role: 'assistant',
            content: job.accumulatedText,
            createdAt: job.completedAt ?? job.updatedAt,
            kind: 'text',
          };
          if (existsIdx >= 0) {
            if (prev[existsIdx].content === assistantMsg.content) return prev;
            const copy = [...prev];
            copy[existsIdx] = assistantMsg;
            return copy;
          }
          return [...prev, assistantMsg];
        });
      }
      if (
        settingsRef.current.live2dCompanion.enabled &&
        (job.actionKind === 'summarize_video' || job.actionKind === 'chapter_outline') &&
        seenRunningLlmIdsRef.current.has(job.requestId) &&
        !notifiedLlmIdsRef.current.has(job.requestId)
      ) {
        notifiedLlmIdsRef.current.add(job.requestId);
        void companionCtrlRef.current?.notifySystemEvent('summary_done');
      }
      return;
    }

    if (job.status === 'error' && job.error) {
      setChatError(job.error);
    }
  }, []);

  // Apply an incoming background STT job snapshot into local React state + inline chat progress card
  const applySttSnapshot = useCallback((job: SttJobSnapshot | null) => {
    if (!mountedRef.current) return;
    if (job && job.videoKey !== currentVideoKeyRef.current) return;

    setSttJob(job);
    if (!job) return;

    const progressMsg = buildSttProgressChatMessage(job);
    setChatHistory((prev) => {
      const idx = prev.findIndex((m) => m.id === progressMsg.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = progressMsg;
        return copy;
      }
      return [...prev, progressMsg];
    });

    const sttTrackKey = job.progressMessageId || `${job.videoKey}:${job.startedAt}` || job.jobId;
    if (isSttSnapshotActive(job)) {
      if (sttTrackKey) {
        seenActiveSttJobIdsRef.current.add(sttTrackKey);
      }
    }

    if (job.status === 'completed' && job.transcript && job.transcript.segments.length > 0) {
      transcriptCheckedRef.current = true;
      setTranscript((prev) => ({
        ...job.transcript!,
        tracks:
          job.transcript!.tracks ??
          (prev && prev.videoKey === job.videoKey ? prev.tracks : undefined),
      }));
      setTranscriptHint(null);
      setTranscriptError(null);

      if (
        settingsRef.current.live2dCompanion.enabled &&
        sttTrackKey &&
        seenActiveSttJobIdsRef.current.has(sttTrackKey) &&
        !notifiedSttJobIdsRef.current.has(sttTrackKey)
      ) {
        notifiedSttJobIdsRef.current.add(sttTrackKey);
        void companionCtrlRef.current?.notifySystemEvent('stt_done');
      }

      // Reactive STT hook: trigger subtitle-context companion planning if danmaku were absent/sparse
      if (settingsRef.current.live2dCompanion.enabled) {
        void companionCtrlRef.current?.onTranscriptAvailable(job.transcript.segments);
      }
    } else if (job.status === 'failed' && job.error) {
      setTranscriptError(job.error);

      if (
        settingsRef.current.live2dCompanion.enabled &&
        sttTrackKey &&
        seenActiveSttJobIdsRef.current.has(sttTrackKey) &&
        !notifiedSttJobIdsRef.current.has(sttTrackKey)
      ) {
        notifiedSttJobIdsRef.current.add(sttTrackKey);
        void companionCtrlRef.current?.notifySystemEvent('stt_failed');
      }
    }
  }, []);

  const applyTabJobsState = useCallback(
    (state: TabJobsState) => {
      if (!mountedRef.current || state.videoKey !== currentVideoKeyRef.current) return;
      applySttSnapshot(state.sttJob);
      applyLlmSnapshot(state.llmJob);
    },
    [applyLlmSnapshot, applySttSnapshot]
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
        transcriptCheckedRef.current = true;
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
          transcriptCheckedRef.current = true;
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

  // Handle genuine video navigation on THIS tab (NEVER triggered by tab focus/blur or other tabs!)
  useEffect(() => {
    if (!settingsLoaded || !videoIdentityKey) return;

    const prevKey = currentVideoKeyRef.current;
    const isGenuineVideoChange = prevKey !== videoIdentityKey;

    if (!isGenuineVideoChange) {
      return;
    }

    const nextGen = ++videoGenerationRef.current;
    currentVideoKeyRef.current = videoIdentityKey;
    transcriptCheckedRef.current = false;
    messageTtsReaderRef.current?.stop();

    // Inform background so ONLY old videoKey jobs on THIS tab are cancelled
    void notifyVideoNavigated(videoIdentityKey);

    // Tear down old port and connect fresh per-tab channel for the new videoKey
    channelRef.current?.dispose();
    channelRef.current = connectTabChannel(videoIdentityKey, (event) => {
      if (!mountedRef.current || currentVideoKeyRef.current !== videoIdentityKey) return;
      if (event.type === 'STATE_SYNC') {
        applyTabJobsState(event.state);
      } else if (event.type === 'LLM_JOB_UPDATE') {
        applyLlmSnapshot(event.job);
      } else if (event.type === 'STT_JOB_UPDATE') {
        applySttSnapshot(event.job);
      }
    });

    // Reset per-video UI state cleanly before hydrating cache + background jobs
    setTranscript(null);
    setTranscriptHint(null);
    setTranscriptError(null);
    setChatHistory([]);
    setChatInputDraft('');
    setLlmJob(null);
    setSttJob(null);
    setChatError(null);
    setManualFrame(null);
    setSilentPauseFrame(null);
    setVisionRetryContext(null);
    setPlaybackState(readVideoPlaybackState(findActiveVideoElement()));

    const domFallback = extractVideoInfoFromDom();
    if (domFallback && getVideoKey(domFallback) === videoIdentityKey) {
      setVideo(domFallback);
    }

    void (async () => {
      // 1. Resolve authoritative video metadata for THIS tab
      const resolved = await resolveTabVideo(videoUrl, {
        title: domFallback?.title,
        author: domFallback?.author,
        description: domFallback?.description,
        duration: domFallback?.duration,
        totalPages: domFallback?.totalPages,
      }).catch(() => domFallback);

      if (
        !mountedRef.current ||
        !shouldApplyAsyncVideoResult({
          currentKey: currentVideoKeyRef.current,
          currentGeneration: videoGenerationRef.current,
          targetKey: videoIdentityKey,
          targetGeneration: nextGen,
        })
      ) {
        return;
      }

      const activeVideo = resolved ?? domFallback;
      if (activeVideo) {
        setVideo(activeVideo);
      }

      // 2. Load cached transcript & chat history
      const cached = await loadVideoCache(videoIdentityKey);
      if (
        !mountedRef.current ||
        !shouldApplyAsyncVideoResult({
          currentKey: currentVideoKeyRef.current,
          currentGeneration: videoGenerationRef.current,
          targetKey: videoIdentityKey,
          targetGeneration: nextGen,
        })
      ) {
        return;
      }

      if (cached?.chatHistory && cached.chatHistory.length > 0) {
        setChatHistory((prev) => (prev.length === 0 ? cached.chatHistory! : prev));
      }

      let hasCachedTranscript = false;
      if (
        cached?.transcript &&
        cached.transcript.segments.length > 0 &&
        cached.transcript.videoKey === videoIdentityKey
      ) {
        hasCachedTranscript = true;
        transcriptCheckedRef.current = true;
        setTranscript(cached.transcript);
        setTranscriptHint(null);
        setTranscriptError(null);
      }

      // 3. Immediately sync any in-flight/recent background jobs for (thisTab, videoIdentityKey)
      const stateRes = await getTabJobState(videoIdentityKey).catch(() => null);
      if (
        mountedRef.current &&
        stateRes?.ok &&
        stateRes.state &&
        shouldApplyAsyncVideoResult({
          currentKey: currentVideoKeyRef.current,
          currentGeneration: videoGenerationRef.current,
          targetKey: videoIdentityKey,
          targetGeneration: nextGen,
        })
      ) {
        applyTabJobsState(stateRes.state);
        if (stateRes.state.sttJob?.transcript?.segments?.length) {
          hasCachedTranscript = true;
        }
      }

      // 4. Fetch platform subtitles in background if not already cached
      if (!hasCachedTranscript && activeVideo) {
        void loadPlatformSubtitlesForVideo(activeVideo, nextGen);
      }
    })();
  }, [
    settingsLoaded,
    videoIdentityKey,
    videoUrl,
    applyTabJobsState,
    applyLlmSnapshot,
    applySttSnapshot,
    loadPlatformSubtitlesForVideo,
  ]);

  // Tab-Switch & bfcache Return Resilience:
  // When user switches back to this tab or returns via browser Back/Forward cache (`pageshow`),
  // NEVER abort anything — immediately snap to the latest background LLM stream & STT progress!
  useEffect(() => {
    const syncActiveJobs = () => {
      const key = currentVideoKeyRef.current;
      if (!key) return;

      channelRef.current?.syncNow();
      void getTabJobState(key)
        .then((res) => {
          if (mountedRef.current && res?.ok && res.state && currentVideoKeyRef.current === key) {
            applyTabJobsState(res.state);
          }
        })
        .catch(() => {});
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      syncActiveJobs();
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        syncActiveJobs();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [applyTabJobsState]);

  const effectiveDurationSec = useMemo(() => {
    if (playbackState.duration > 0 && Number.isFinite(playbackState.duration)) {
      return playbackState.duration;
    }
    if (video?.duration && Number.isFinite(video.duration) && video.duration > 0) {
      return video.duration;
    }
    return undefined;
  }, [playbackState.duration, video?.duration]);

  const transcriptQuality = useMemo(() => {
    if (!transcript || transcript.segments.length === 0) return null;
    return assessTranscriptQuality(
      transcript.segments,
      effectiveDurationSec,
      transcript.source
    );
  }, [transcript, effectiveDurationSec]);

  const sttRunning = isSttSnapshotActive(sttJob);
  const llmRunning = llmJob?.status === 'running';

  // Smooth 1s elapsed timer while STT is running visibly
  useEffect(() => {
    if (!sttRunning || !sttJob) return;
    const timer = window.setInterval(() => {
      setSttJob((prev) => {
        if (!prev || !isSttSnapshotActive(prev)) return prev;
        const computed = Math.max(
          prev.elapsedSec,
          Math.floor((Date.now() - prev.startedAt) / 1000)
        );
        if (computed === prev.elapsedSec) return prev;
        const next = { ...prev, elapsedSec: computed };
        // Keep the inline chat progress card clock ticking smoothly too
        const msgId = next.progressMessageId || `stt_prog_${next.jobId}`;
        setChatHistory((history) =>
          history.map((m) =>
            m.id === msgId && m.sttProgress
              ? { ...m, sttProgress: { ...m.sttProgress, elapsedSec: computed } }
              : m
          )
        );
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sttRunning, sttJob?.jobId]);

  // Capture current video frame:
  // - 'auto_pause': stored silently in `silentPauseFrame` (never shown in composer or chat bubbles)
  // - 'manual': explicit camera snap stored in `manualFrame` (compact chip in composer + visible in bubble)
  const captureAndStageFrame = useCallback(
    async (source: 'auto_pause' | 'manual', videoEl?: HTMLVideoElement | null) => {
      const target = videoEl ?? findActiveVideoElement();
      if (!target) {
        if (source === 'manual') {
          showToast('未检测到正在播放的视频画面');
        }
        return;
      }

      if (source === 'auto_pause') {
        if (readingMessageIdRef.current !== null) {
          return;
        }
        const rect = target.getBoundingClientRect();
        const hasDims = target.readyState >= 2 && target.videoWidth > 0;
        const hasVisibleRect = rect.width >= 16 && rect.height >= 16;
        if (!hasDims && !hasVisibleRect) {
          return;
        }
      }

      const seq = ++captureSeqRef.current;
      if (source === 'manual') {
        setCapturingFrame(true);
      }

      try {
        const captured = await captureCurrentVideoFrame(target);
        if (!mountedRef.current || captureSeqRef.current !== seq) return;
        if (source === 'auto_pause' && !target.paused) return;

        if (captured) {
          const nextAttachment: ChatImageAttachment = {
            dataUrl: captured.dataUrl,
            timestampSec: captured.timestampSec,
            source,
            isAutoCaptured: source === 'auto_pause',
            width: captured.width,
            height: captured.height,
          };
          if (source === 'manual') {
            setManualFrame(nextAttachment);
            showToast(`已截取当前画面 ${formatTimestamp(captured.timestampSec)}`);
          } else {
            setSilentPauseFrame(nextAttachment);
          }
        } else if (source === 'manual') {
          showToast('当前视频尚未加载完成，暂无法截帧');
        }
      } finally {
        if (mountedRef.current && source === 'manual') {
          setCapturingFrame(false);
        }
      }
    },
    [showToast]
  );

  // Real-time playback awareness + silent auto frame capture ONLY while card is expanded!
  // Zero timeupdate listeners, zero 500ms video polling, and zero frame captures while collapsed.
  useEffect(() => {
    if (!cardOpen) return;

    // Immediately snapshot playback state and lazily capture paused frame upon expanding
    const initialVideo = findActiveVideoElement();
    const initialState = readVideoPlaybackState(initialVideo);
    setPlaybackState(initialState);
    if (initialVideo && initialState.paused && !silentPauseFrameRef.current) {
      void captureAndStageFrame('auto_pause', initialVideo);
    }

    return subscribeToVideoPlayback(
      {
        onUpdate: (state) => {
          if (!mountedRef.current) return;
          setPlaybackState(state);
        },
        onPause: (_state, videoEl) => {
          if (!mountedRef.current || !cardOpenRef.current) return;
          if (videoEl.ended) return;
          if (readingMessageIdRef.current !== null) return;
          void captureAndStageFrame('auto_pause', videoEl);
        },
        onEnded: () => {
          if (!mountedRef.current) return;
          companionCtrlRef.current?.onVideoEnded();
        },
        onSeeked: (state, videoEl) => {
          if (!mountedRef.current) return;
          companionCtrlRef.current?.onVideoSeeked(state.currentTime);
          if (!cardOpenRef.current) return;
          // Always clear stale silent pause frame on seek; re-capture if still paused
          captureSeqRef.current += 1;
          setSilentPauseFrame(null);
          if (state.paused && readingMessageIdRef.current === null) {
            void captureAndStageFrame('auto_pause', videoEl);
          }
        },
        onPlay: () => {
          if (!mountedRef.current) return;
          // Invalidate any in-flight auto capture and clear silent pause frame (keep manual camera snap)
          captureSeqRef.current += 1;
          setSilentPauseFrame(null);
        },
      },
      { throttleMs: 1000, rebindIntervalMs: 1500 }
    );
  }, [cardOpen, videoIdentityKey, captureAndStageFrame]);

  const handleSeek = useCallback(
    (seconds: number) => {
      setPlaybackState((prev) => ({ ...prev, currentTime: seconds }));
      companionCtrlRef.current?.onVideoSeeked(seconds);
      if (seekVideoInDom(seconds)) {
        showToast(`已跳转至 ${formatTimestamp(seconds)}`);
      }
    },
    [showToast]
  );

  // Launch LLM generation in the resilient Background Service Worker
  const dispatchLlmChat = useCallback(
    async (
      targetVideo: VideoInfo,
      activeTranscript: TranscriptData | null,
      historyBefore: ChatMessage[],
      pendingAction: PendingChatAction,
      userMessageId?: string
    ) => {
      if (!activeProvider.model.trim()) {
        setChatError('请先在设置中配置并选择大模型');
        return;
      }

      setChatError(null);
      const visibleImages = getVisibleImageAttachments(pendingAction.images);
      // Only surface manual vision-retry UI for explicit camera snaps;
      // silent auto-pause frames retry transparently as text-only in BackgroundTaskManager.
      if (visibleImages.length > 0) {
        setVisionRetryContext({
          video: targetVideo,
          transcript: activeTranscript,
          historyBefore,
          pendingAction,
          userMessageId,
        });
      } else {
        setVisionRetryContext(null);
      }

      const llmMessages = buildUnifiedChatMessages(
        targetVideo,
        activeTranscript?.segments ?? [],
        historyBefore,
        pendingAction
      );
      const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const assistantMessageId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const res = await startBackgroundLlmJob({
        requestId,
        video: targetVideo,
        provider: activeProvider,
        messages: llmMessages,
        assistantMessageId,
        userMessageId,
        actionKind: pendingAction.action,
      });

      if (res.ok && res.job) {
        applyLlmSnapshot(res.job);
      } else {
        setChatError(res.error || '启动 AI 对话请求失败');
      }
    },
    [activeProvider, applyLlmSnapshot]
  );

  // One-click retry without image attachment when a text-only model rejects vision input
  const handleRetryTextOnly = useCallback(async () => {
    if (!visionRetryContext || llmRunning || sttRunning) return;
    const {
      video: retryVideo,
      transcript: retryTranscript,
      historyBefore,
      pendingAction,
      userMessageId,
    } = visionRetryContext;

    const textOnlyAction: PendingChatAction = {
      ...pendingAction,
      images: undefined,
    };

    // Strip the rejected image attachment from the sent user bubble so history stays accurate
    if (userMessageId) {
      setChatHistory((prev) => {
        const updated = prev.map((m) =>
          m.id === userMessageId ? { ...m, images: undefined } : m
        );
        void persistVideoCache(retryVideo, { chatHistory: updated });
        return updated;
      });
    }

    setVisionRetryContext(null);
    await dispatchLlmChat(retryVideo, retryTranscript, historyBefore, textOnlyAction, userMessageId);
  }, [visionRetryContext, llmRunning, sttRunning, persistVideoCache, dispatchLlmChat]);

  // Unified entry point for 「总结这个视频」, 「生成章节大纲」, 「解释刚才这段」, and custom user chat input
  const handleTriggerChatAction = useCallback(
    async (action: ChatActionKind, customText?: string) => {
      if (!video) return;
      if (!activeProvider.model.trim()) {
        setChatError('请先在设置中配置并选择大模型');
        return;
      }
      if (llmRunning || sttRunning) return;

      // Capture exact live playback snapshot at send time
      const livePos = getPlaybackTimeFromDom();
      const shouldAttachPlayback =
        livePos.ok &&
        livePos.currentTime > 0 &&
        (action === 'explain_recent' || includePlaybackContext);
      const playbackContext: PlaybackContext | undefined = shouldAttachPlayback
        ? {
            currentTime: livePos.currentTime,
            duration: livePos.duration > 0 ? livePos.duration : video.duration,
            paused: livePos.paused,
          }
        : undefined;

      // Attach manual camera snap always; attach silent auto-pause frame ONLY for custom / explain_recent while paused
      // (skipping whole-video summarize_video and chapter_outline).
      const attachedImages = resolveImagesForChatAction(action, {
        manualFrame: manualFrameRef.current,
        silentPauseFrame: silentPauseFrameRef.current,
        isVideoPaused: Boolean(livePos.paused),
      });
      const visibleImages = getVisibleImageAttachments(attachedImages);

      const pendingAction = createPendingChatAction(action, customText, {
        playbackContext,
        images: attachedImages,
      });
      if (!pendingAction.displayText) return;

      // Consume explicit manual camera frame upon sending so subsequent unrelated questions don't re-send it
      if (manualFrameRef.current) {
        setManualFrame(null);
      }

      const targetVideo = video;
      const targetKey = getVideoKey(targetVideo);
      const targetGen = videoGenerationRef.current;

      setChatError(null);

      // Append user message bubble immediately and persist; auto-captured pause frames stay completely invisible!
      const userMsg: ChatMessage = {
        id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'user',
        content: pendingAction.displayText,
        createdAt: Date.now(),
        kind: 'text',
        ...(visibleImages.length > 0 ? { images: visibleImages } : {}),
        ...(playbackContext ? { playbackTimeSec: playbackContext.currentTime } : {}),
      };

      const historyBefore = chatHistoryRef.current;
      const nextHistory = [...historyBefore, userMsg];
      setChatHistory(nextHistory);
      void persistVideoCache(targetVideo, { chatHistory: nextHistory });

      // Ensure we've checked platform subtitles once before deciding whether to prompt STT
      let activeTranscript =
        transcript && transcript.videoKey === targetKey ? transcript : null;
      if (!activeTranscript && !transcriptCheckedRef.current) {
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

      // Intercept missing OR incomplete/low-quality platform subtitles with an interactive
      // in-chat STT confirmation card BEFORE calling the LLM!
      const actionDurationSec =
        (livePos.duration > 0 && Number.isFinite(livePos.duration) ? livePos.duration : undefined) ??
        effectiveDurationSec;
      const bypassKey = activeTranscript
        ? `${targetKey}::${activeTranscript.activeTrackId ?? activeTranscript.source}`
        : '';
      const interception = evaluateSttInterception({
        transcript: activeTranscript,
        durationSec: actionDurationSec,
        allowBypassIncomplete: Boolean(bypassKey && bypassedIncompleteRef.current.has(bypassKey)),
      });

      if (interception.shouldPrompt && interception.reasonKind !== 'none') {
        const promptCard: ChatMessage = {
          id: `stt_prompt_${Date.now()}`,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          kind: 'stt_prompt',
          sttPrompt: {
            pendingAction,
            reasonKind: interception.reasonKind,
            qualityReason: interception.quality?.reason || undefined,
            sourceLabel: activeTranscript?.sourceLabel,
            hint:
              interception.reasonKind === 'missing_subtitles'
                ? (transcriptHint ?? undefined)
                : undefined,
          },
        };
        setChatHistory((prev) => [...prev, promptCard]);
        return;
      }

      await dispatchLlmChat(targetVideo, activeTranscript, historyBefore, pendingAction, userMsg.id);
    },
    [
      video,
      activeProvider.model,
      llmRunning,
      sttRunning,
      includePlaybackContext,
      effectiveDurationSec,
      transcript,
      transcriptHint,
      loadPlatformSubtitlesForVideo,
      persistVideoCache,
      dispatchLlmChat,
    ]
  );

  // User clicked 「使用语音转文字 (STT) 并继续」 / 「使用 STT 提取完整字幕并继续」 inside the chat prompt card
  const handleAcceptSttPrompt = useCallback(
    async (
      promptMessageId: string,
      pendingAction: PendingChatAction,
      reasonKind?: SttPromptReasonKind
    ) => {
      if (!video || sttRunning) return;

      const progressMessageId = `stt_prog_${Date.now()}`;
      const assistantMessageId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const historyBefore = chatHistoryRef.current;
      const forceStt = reasonKind === 'incomplete_subtitles';

      // Resolve prompt card + insert live in-chat progress card immediately
      setChatHistory((prev) => [
        ...prev.map((m) =>
          m.id === promptMessageId && m.sttPrompt
            ? {
                ...m,
                sttPrompt: { ...m.sttPrompt, resolution: 'accepted_stt' as const },
              }
            : m
        ),
        {
          id: progressMessageId,
          role: 'assistant',
          content: '正在提交语音转文字任务到 Companion…',
          createdAt: Date.now(),
          kind: 'stt_progress',
          sttProgress: {
            status: 'submitting',
            progress: 4,
            message: '正在提交语音转文字任务到 Companion…',
            engine: settings.stt.engine,
            elapsedSec: 0,
            pendingAction,
          },
        },
      ]);

      const res = await startBackgroundSttJob({
        video,
        stt: settings.stt,
        force: forceStt,
        progressMessageId,
        autoFollowUp: {
          provider: activeProvider,
          video,
          pendingAction,
          historyBefore,
          assistantMessageId,
        },
      });

      if (res.ok && res.job) {
        applySttSnapshot(res.job);
      } else {
        setChatHistory((prev) =>
          prev.map((m) =>
            m.id === progressMessageId && m.sttProgress
              ? {
                  ...m,
                  sttProgress: {
                    ...m.sttProgress,
                    status: 'failed',
                    error: res.error || '无法启动语音转文字任务',
                    message: res.error || '无法启动语音转文字任务',
                  },
                }
              : m
          )
        );
      }
    },
    [video, sttRunning, settings.stt, activeProvider, applySttSnapshot]
  );

  // User clicked 「仅直接对话（不提取字幕）」 or 「仍按现有字幕继续」 inside the chat prompt card
  const handleBypassSttPrompt = useCallback(
    async (
      promptMessageId: string,
      pendingAction: PendingChatAction,
      reasonKind?: SttPromptReasonKind
    ) => {
      if (!video || llmRunning) return;

      const targetKey = getVideoKey(video);
      const activeTranscript =
        transcript && transcript.videoKey === targetKey ? transcript : null;
      const isIncompleteBypass =
        reasonKind === 'incomplete_subtitles' && Boolean(activeTranscript);

      if (isIncompleteBypass && activeTranscript) {
        const bypassKey = `${targetKey}::${activeTranscript.activeTrackId ?? activeTranscript.source}`;
        bypassedIncompleteRef.current.add(bypassKey);
      }

      const historyBefore = chatHistoryRef.current;
      const resolution = isIncompleteBypass
        ? ('bypassed_existing_subtitles' as const)
        : ('bypassed_direct' as const);

      setChatHistory((prev) =>
        prev.map((m) =>
          m.id === promptMessageId && m.sttPrompt
            ? {
                ...m,
                sttPrompt: { ...m.sttPrompt, resolution },
              }
            : m
        )
      );

      const lastUserMsg = [...historyBefore]
        .reverse()
        .find((m) => m.role === 'user' && (!m.kind || m.kind === 'text'));
      await dispatchLlmChat(
        video,
        isIncompleteBypass ? activeTranscript : null,
        historyBefore,
        pendingAction,
        lastUserMsg?.id
      );
    },
    [video, transcript, llmRunning, dispatchLlmChat]
  );

  // Manual STT launch from Subtitle tab (also mirrors live progress card into AI Chat!)
  const handleRunManualStt = useCallback(
    async (force: boolean) => {
      if (!video || sttRunning) return;

      const progressMessageId = `stt_prog_${Date.now()}`;
      setTranscriptError(null);

      const res = await startBackgroundSttJob({
        video,
        stt: settings.stt,
        force,
        progressMessageId,
      });

      if (res.ok && res.job) {
        applySttSnapshot(res.job);
      } else {
        setTranscriptError(res.error || '启动语音转文字失败');
      }
    },
    [video, sttRunning, settings.stt, applySttSnapshot]
  );

  // Retry STT directly from a failed/cancelled inline chat card
  const handleRetryStt = useCallback(
    async (progressMessageId: string, pendingAction?: PendingChatAction) => {
      if (!video || sttRunning) return;

      const assistantMessageId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const historyBefore = chatHistoryRef.current;

      setChatHistory((prev) =>
        prev.map((m) =>
          m.id === progressMessageId
            ? {
                ...m,
                content: '正在重新提交语音转文字任务…',
                sttProgress: {
                  status: 'submitting',
                  progress: 4,
                  message: '正在重新提交语音转文字任务…',
                  engine: settings.stt.engine,
                  elapsedSec: 0,
                  error: null,
                  pendingAction,
                },
              }
            : m
        )
      );

      const res = await startBackgroundSttJob({
        video,
        stt: settings.stt,
        force: Boolean(transcript),
        progressMessageId,
        autoFollowUp: pendingAction
          ? {
              provider: activeProvider,
              video,
              pendingAction,
              historyBefore,
              assistantMessageId,
            }
          : undefined,
      });

      if (res.ok && res.job) {
        applySttSnapshot(res.job);
      }
    },
    [video, transcript, sttRunning, settings.stt, activeProvider, applySttSnapshot]
  );

  const handleCancelStt = useCallback(() => {
    const key = currentVideoKeyRef.current;
    if (!key) return;
    void cancelBackgroundSttJob(key);
  }, []);

  const handleStopLlm = useCallback(() => {
    const key = currentVideoKeyRef.current;
    if (!key) return;
    void cancelBackgroundLlmJob(key, llmJob?.requestId);
  }, [llmJob?.requestId]);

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
            tracks:
              transcript && transcript.videoKey === targetKey ? transcript.tracks : undefined,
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

  const handleUpdateBilibiliTheme = useCallback(
    async (patch: Partial<BilibiliThemeSettings>) => {
      const nextTheme: BilibiliThemeSettings = normalizeBilibiliThemeSettings({
        ...settings.bilibiliTheme,
        ...patch,
      });
      const nextSettings: AppSettings = {
        ...settings,
        bilibiliTheme: nextTheme,
      };
      setSettings(nextSettings);
      await saveSettings(nextSettings);
    },
    [settings]
  );

  const handleSwitchSttEngine = async (engine: SttEngine) => {
    const next: AppSettings = {
      ...settings,
      stt: { ...settings.stt, engine },
    };
    setSettings(next);
    await saveSettings(next);
  };

  const handleQuickSwitchProvider = async (providerId: string) => {
    const next: AppSettings = {
      ...settings,
      activeProviderId: providerId,
    };
    setSettings(next);
    await saveSettings(next);
    setShowModelMenu(false);
  };

  const toggleTheme = async () => {
    const nextTheme = isDark ? 'light' : 'dark';
    const next: AppSettings = { ...settings, theme: nextTheme };
    setSettings(next);
    await saveSettings(next);
  };

  const handleGeometryChange = useCallback(
    (next: FloatingCardGeometry, persist: boolean) => {
      setGeometry(next);
      if (persist) {
        void saveCardGeometry(next);
      }
    },
    []
  );

  const handleDockLauncherTopChange = useCallback((top: number, persist: boolean) => {
    setDockLauncherTop(top);
    if (persist) {
      void saveDockLauncherTop(top);
    }
  }, []);

  const handleSnapBackToSider = useCallback(async () => {
    const docked = getSiderDockedGeometry({
      width: window.innerWidth,
      height: window.innerHeight,
    });
    setGeometry(docked);
    await saveCardGeometry(docked);
    showToast('已归位右侧 Sider 停靠位置');
  }, [showToast]);

  const handleResetCardGeometry = useCallback(async () => {
    await clearCardGeometry();
    const def = getDefaultCardGeometry({
      width: window.innerWidth,
      height: window.innerHeight,
    });
    setGeometry(def);
    showToast('已恢复右侧默认位置与大小');
  }, [showToast]);

  const showCompanionNote = useCallback((note: string, ms = 3200) => {
    if (!mountedRef.current) return;
    setCompanionStatusNote(note);
    if (companionNoteTimerRef.current !== null) {
      window.clearTimeout(companionNoteTimerRef.current);
    }
    companionNoteTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCompanionStatusNote(null);
      companionNoteTimerRef.current = null;
    }, ms);
  }, []);

  const handleUpdateCompanion = useCallback(
    async (patch: Partial<Live2DCompanionSettings>) => {
      const prev = settingsRef.current;
      const next: AppSettings = {
        ...prev,
        live2dCompanion: {
          ...prev.live2dCompanion,
          ...patch,
        },
      };
      setSettings(next);
      await saveSettings(next);
    },
    []
  );

  // Instantiate CompanionController once; clean up timers & restore video volume on unmount
  useEffect(() => {
    const initialDensity =
      COMPANION_DENSITY_CONFIGS[settingsRef.current.live2dCompanion.density] ??
      COMPANION_DENSITY_CONFIGS.dense;
    const ctrl = new CompanionController({
      getVideo: () => findActiveVideoElement(),
      canUseTts: () => {
        const s = settingsRef.current;
        return Boolean(resolveEffectiveTtsConfig(s.live2dCompanion, s.stt).apiKey);
      },
      getVolume: () => settingsRef.current.live2dCompanion.volume,
      getAudioBehavior: () => settingsRef.current.live2dCompanion.audioBehavior,
      getMuted: () => settingsRef.current.live2dCompanion.muted,
      prefetchAheadCount: initialDensity.prefetchAheadCount,
      synthesizeTts: async (text) => {
        const s = settingsRef.current;
        const eff = resolveEffectiveTtsConfig(s.live2dCompanion, s.stt);
        if (!eff.apiKey) return null;
        const res = await synthesizeCompanionTts({
          text,
          provider: eff.provider,
          baseUrl: eff.baseUrl,
          apiKey: eff.apiKey,
          model: eff.model,
          voice: eff.voice,
          speed: eff.speed,
        });
        if (!res.ok || !res.audioBase64) {
          throw new Error(res.error || 'TTS 合成失败');
        }
        return {
          audioBase64: res.audioBase64,
          contentType: res.contentType || 'audio/mpeg',
        };
      },
      onPlanSubtitleCues: async (segments) => {
        const activeVideo = videoRef.current;
        if (!activeVideo || !mountedRef.current) return [];
        const targetKey = getVideoKey(activeVideo);
        const gen = companionGenRef.current;
        const persona = settingsRef.current.live2dCompanion.persona;
        const density = settingsRef.current.live2dCompanion.density;
        const liveEl = findActiveVideoElement();
        const durationSec =
          (liveEl && Number.isFinite(liveEl.duration) && liveEl.duration > 0
            ? liveEl.duration
            : undefined) ?? activeVideo.duration;
        const cachedMats =
          companionMaterialsRef.current?.videoKey === targetKey
            ? companionMaterialsRef.current
            : null;
        const enrichedVideo: VideoInfo =
          !activeVideo.description && cachedMats?.description
            ? { ...activeVideo, description: cachedMats.description }
            : activeVideo;
        const [rawMemory, rawHistory] = await Promise.all([
          loadCompanionMemory().catch(() => ''),
          loadWatchHistory().catch(() => []),
        ]);
        const compactMem = buildCompactMemoryForCompanionPrompt({
          memoryMarkdown: rawMemory,
          recentHistory: rawHistory,
          currentVideoKey: targetKey,
          memoryEnabled: settingsRef.current.companionMemoryEnabled !== false,
        });
        const provider = activeProviderRef.current;
        const cues = await planSubtitleCompanionCues({
          video: enrichedVideo,
          persona,
          density,
          segments,
          hotComments: cachedMats?.hotComments ?? [],
          companionMemory: compactMem.memorySnippet,
          recentWatchHistory: compactMem.recentWatchHistory,
          durationSec,
          generateCues: provider?.model.trim()
            ? async (windows) => {
                const res = await generateCompanionScript({
                  video: enrichedVideo,
                  provider,
                  persona,
                  density,
                  mode: 'subtitle',
                  description: enrichedVideo.description,
                  danmakuHighlights: [],
                  hotComments: cachedMats?.hotComments ?? [],
                  transcriptHighlights: windows,
                  companionMemory: compactMem.memorySnippet,
                  recentWatchHistory: compactMem.recentWatchHistory,
                  durationSec,
                }).catch(() => null);
                return res?.ok && res.cues && res.cues.length > 0 ? res.cues : null;
              }
            : undefined,
        });
        if (!mountedRef.current || gen !== companionGenRef.current) return [];
        if (cues.length > 0) {
          setCompanionCueCount(cues.length);
          const cacheKey = buildCompanionCueCacheKey(
            enrichedVideo.platform,
            targetKey,
            persona,
            density
          );
          void saveCompanionCueCache(cacheKey, cues);
        }
        return cues;
      },
      onStateChange: (st) => {
        if (!mountedRef.current) return;
        setCompanionActiveCue(st.activeCue);
        setCompanionSpeaking(st.isSpeaking);
        setCompanionExternalReading(st.isExternalReading);
      },
      onExpression: (expr) => live2dRef.current?.setExpression(expr),
      onIdlePose: (pose) => live2dRef.current?.setIdlePose(pose),
      onLipSync: (level) => live2dRef.current?.setLipSyncLevel(level),
      onSimulatedSpeaking: (active) => live2dRef.current?.setSimulatedSpeaking(active),
      onTtsError: (msg) => showCompanionNote(`语音合成降级为文字气泡：${msg.slice(0, 38)}`, 4000),
    });
    companionCtrlRef.current = ctrl;
    return () => {
      if (companionNoteTimerRef.current !== null) {
        window.clearTimeout(companionNoteTimerRef.current);
        companionNoteTimerRef.current = null;
      }
      ctrl.destroy();
      companionCtrlRef.current = null;
    };
  }, [showCompanionNote]);

  // Instantiate per-message direct Cloud TTS reader (zero Companion port 18425 dependency)
  useEffect(() => {
    const reader = new MessageTtsReader({
      pauseVideo: () => {
        pauseVideoInDom();
      },
      stopCompanionSpeech: () => {
        companionCtrlRef.current?.stopSpeaking(true);
      },
      canUseTts: () => {
        const s = settingsRef.current;
        return Boolean(resolveEffectiveTtsConfig(s.live2dCompanion, s.stt).apiKey);
      },
      synthesizeTts: async (text) => {
        const s = settingsRef.current;
        const eff = resolveEffectiveTtsConfig(s.live2dCompanion, s.stt);
        if (!eff.apiKey) return null;
        const res = await synthesizeCompanionTts({
          text,
          provider: eff.provider,
          baseUrl: eff.baseUrl,
          apiKey: eff.apiKey,
          model: eff.model,
          voice: eff.voice,
          speed: eff.speed,
        });
        if (!res.ok || !res.audioBase64) {
          throw new Error(res.error || 'TTS 合成失败');
        }
        return {
          audioBase64: res.audioBase64,
          contentType: res.contentType || 'audio/mpeg',
        };
      },
      getVolume: () => 1.0,
      onStateChange: (msgId, loading) => {
        readingMessageIdRef.current = msgId;
        if (!mountedRef.current) return;
        setReadingMessageId(msgId);
        setReadingLoading(loading);
      },
      onChunkStarted: (chunkIndex, totalChunks) => {
        companionCtrlRef.current?.beginExternalSpeech({ chunkIndex, totalChunks });
      },
      onLipSync: (level) => {
        companionCtrlRef.current?.updateExternalLipSync(level);
      },
      onPlaybackEnded: () => {
        companionCtrlRef.current?.endExternalSpeech();
      },
      onNotice: (msg, meta) => {
        showToast(msg, 3200);
        if (meta?.isMissingKey) {
          setShowSettings(true);
        }
      },
    });
    messageTtsReaderRef.current = reader;
    return () => {
      reader.destroy();
      messageTtsReaderRef.current = null;
      readingMessageIdRef.current = null;
    };
  }, [showToast]);

  // Sync enabled / muted / density / TTS config changes into CompanionController & preload system voices
  useEffect(() => {
    const ctrl = companionCtrlRef.current;
    if (!ctrl || !settingsLoaded) return;

    const densityCfg =
      COMPANION_DENSITY_CONFIGS[settings.live2dCompanion.density] ??
      COMPANION_DENSITY_CONFIGS.dense;
    const eff = resolveEffectiveTtsConfig(settings.live2dCompanion, settings.stt);
    const sig = `${eff.provider}|${eff.baseUrl ?? ''}|${eff.model}|${eff.voice}|${eff.speed}|${Boolean(eff.apiKey)}`;
    ctrl.setPrefetchAheadCount(densityCfg.prefetchAheadCount);
    ctrl.setTtsVoiceSignature(sig);
    ctrl.setEnabled(settings.live2dCompanion.enabled);
    ctrl.setMuted(settings.live2dCompanion.muted);

    if (settings.live2dCompanion.enabled && companionPendingReadyGreetingRef.current) {
      companionPendingReadyGreetingRef.current = false;
      void ctrl.notifySystemEvent('companion_ready');
    }
  }, [settingsLoaded, settings.live2dCompanion, settings.stt]);

  // Load/generate companion cues once per (platform, videoKey, persona, density) when enabled
  useEffect(() => {
    if (!settingsLoaded) return;
    const ctrl = companionCtrlRef.current;
    if (!settings.live2dCompanion.enabled) {
      companionGenRef.current += 1;
      companionLoadedKeyRef.current = null;
      setCompanionLoadingScript(false);
      setCompanionCueCount(0);
      ctrl?.setCues([]);
      return;
    }

    const activeVideo = videoRef.current;
    if (!activeVideo) return;
    const persona = settings.live2dCompanion.persona;
    const density = settings.live2dCompanion.density;
    const targetVideoKey = getVideoKey(activeVideo);
    const cacheKey = buildCompanionCueCacheKey(
      activeVideo.platform,
      targetVideoKey,
      persona,
      density
    );
    if (companionLoadedKeyRef.current === cacheKey) {
      return;
    }

    const gen = ++companionGenRef.current;
    companionLoadedKeyRef.current = cacheKey;
    setCompanionLoadingScript(true);
    setCompanionCueCount(0);
    ctrl?.setCues([]);

    void (async () => {
      try {
        const liveElForCache = findActiveVideoElement();
        const durationForCache =
          (liveElForCache && Number.isFinite(liveElForCache.duration) && liveElForCache.duration > 0
            ? liveElForCache.duration
            : undefined) ?? activeVideo.duration;
        const cached = await loadCompanionCueCache(cacheKey);
        if (gen !== companionGenRef.current || !mountedRef.current) return;
        if (cached && cached.length > 0) {
          const looksLikeRichDanmaku =
            activeVideo.platform === 'bilibili' &&
            cached.length >= 2 &&
            cached.some((c) => c.basis === '高能瞬间' || c.basis === '名场面');
          const ensuredCached = ensureOutroCue(cached, {
            video: activeVideo,
            persona,
            durationSec: durationForCache,
            isSubtitleContext: !looksLikeRichDanmaku,
          });
          setCompanionCueCount(ensuredCached.length);
          ctrl?.setCues(ensuredCached, {
            fromRichDanmaku: looksLikeRichDanmaku,
            videoSessionKey: targetVideoKey,
          });
          setCompanionLoadingScript(false);
          return;
        }

        const liveEl = liveElForCache ?? findActiveVideoElement();
        const durationSec =
          (liveEl && Number.isFinite(liveEl.duration) && liveEl.duration > 0
            ? liveEl.duration
            : undefined) ?? activeVideo.duration;
        const budget = resolveCompanionScheduleBudget({ density, persona, durationSec });

        let danmakuItems: DanmakuItem[] = [];
        let hotComments: HotCommentItem[] = [];
        let enrichedDesc = activeVideo.description;

        if (activeVideo.platform === 'bilibili') {
          const mats = await fetchCompanionMaterials(activeVideo).catch(() => null);
          if (gen !== companionGenRef.current || !mountedRef.current) return;
          if (mats?.ok) {
            danmakuItems = mats.danmakuItems ?? [];
            hotComments = mats.hotComments ?? [];
            if (!enrichedDesc && mats.description) {
              enrichedDesc = mats.description;
            }
          }
        } else if (activeVideo.platform === 'youtube') {
          hotComments = extractYouTubeDomComments(document, 10);
        }

        const videoForPlan: VideoInfo =
          enrichedDesc && enrichedDesc !== activeVideo.description
            ? { ...activeVideo, description: enrichedDesc }
            : activeVideo;

        const [rawMemory, rawHistory] = await Promise.all([
          loadCompanionMemory().catch(() => ''),
          loadWatchHistory().catch(() => []),
        ]);
        if (gen !== companionGenRef.current || !mountedRef.current) return;
        const compactMem = buildCompactMemoryForCompanionPrompt({
          memoryMarkdown: rawMemory,
          recentHistory: rawHistory,
          currentVideoKey: targetVideoKey,
          memoryEnabled: settingsRef.current.companionMemoryEnabled !== false,
        });

        const provider = activeProviderRef.current;
        const plan = await planCompanionCues({
          video: videoForPlan,
          persona,
          density,
          danmakuItems,
          hotComments,
          companionMemory: compactMem.memorySnippet,
          recentWatchHistory: compactMem.recentWatchHistory,
          durationSec,
          resolveTranscriptSegments: async () => {
            let currentTranscript =
              transcriptRef.current && transcriptRef.current.videoKey === targetVideoKey
                ? transcriptRef.current
                : null;
            if (!currentTranscript && !transcriptCheckedRef.current) {
              // Proactively fetch official platform subtitles in background (never auto-starts Cloud STT)
              currentTranscript = await loadPlatformSubtitlesForVideo(videoForPlan);
            }
            return currentTranscript?.segments ?? [];
          },
          generateDanmakuCues: provider?.model.trim()
            ? async (danmakuHighlights) => {
                const res = await generateCompanionScript({
                  video: videoForPlan,
                  provider,
                  persona,
                  density,
                  mode: 'danmaku',
                  description: videoForPlan.description,
                  danmakuHighlights,
                  hotComments,
                  transcriptHighlights: [],
                  companionMemory: compactMem.memorySnippet,
                  recentWatchHistory: compactMem.recentWatchHistory,
                  durationSec,
                }).catch(() => null);
                return res?.ok && res.cues && res.cues.length > 0 ? res.cues : null;
              }
            : undefined,
          generateSubtitleCues: provider?.model.trim()
            ? async (subtitleWindows) => {
                const res = await generateCompanionScript({
                  video: videoForPlan,
                  provider,
                  persona,
                  density,
                  mode: 'subtitle',
                  description: videoForPlan.description,
                  danmakuHighlights: [],
                  hotComments,
                  transcriptHighlights: subtitleWindows,
                  companionMemory: compactMem.memorySnippet,
                  recentWatchHistory: compactMem.recentWatchHistory,
                  durationSec,
                }).catch(() => null);
                return res?.ok && res.cues && res.cues.length > 0 ? res.cues : null;
              }
            : undefined,
        });

        if (gen !== companionGenRef.current || !mountedRef.current) return;

        companionMaterialsRef.current = {
          videoKey: targetVideoKey,
          danmaku: selectPeakWindowsFromHistogram(plan.histogram, {
            targetCount: budget.targetCues,
            minGapSec: budget.minGapSec,
            extremeSpikeMinGapSec: budget.extremeSpikeMinGapSec,
          }),
          hotComments,
          ...(enrichedDesc ? { description: enrichedDesc } : {}),
        };

        setCompanionCueCount(plan.cues.length);
        ctrl?.setCues(plan.cues, {
          fromRichDanmaku: plan.source === 'danmaku',
          videoSessionKey: targetVideoKey,
        });
        await saveCompanionCueCache(cacheKey, plan.cues);
      } catch (err) {
        if (gen === companionGenRef.current && mountedRef.current) {
          showCompanionNote(
            err instanceof Error ? err.message : '陪看脚本生成失败',
            3500
          );
        }
      } finally {
        if (gen === companionGenRef.current && mountedRef.current) {
          setCompanionLoadingScript(false);
        }
      }
    })();
  }, [
    settingsLoaded,
    settings.live2dCompanion.enabled,
    settings.live2dCompanion.persona,
    settings.live2dCompanion.density,
    videoIdentityKey,
    video?.videoId,
    loadPlatformSubtitlesForVideo,
    showCompanionNote,
  ]);

  // Real active playback watch history tracking & threshold-triggered background memory updater.
  // Runs cleanly even when the floating card is collapsed, with zero React re-renders per tick.
  useEffect(() => {
    if (!settingsLoaded || !videoIdentityKey) return;

    const tracker = watchTrackerRef.current;
    tracker.reset(0);
    lastWatchFlushAtRef.current = Date.now();
    let boundVideoEl: HTMLVideoElement | null = null;

    const flushWatchProgress = (
      reason: 'interval' | 'pause' | 'ended' | 'pagehide' | 'switch'
    ) => {
      const targetVideo = videoRef.current;
      if (!targetVideo || getVideoKey(targetVideo) !== videoIdentityKey) return;
      const delta = tracker.consumePendingDelta();
      if (reason === 'interval' && delta <= 0) return;
      if (reason !== 'interval' && delta < 0.5) return;

      lastWatchFlushAtRef.current = Date.now();
      const liveEl = findActiveVideoElement();
      const lastPos =
        liveEl && Number.isFinite(liveEl.currentTime)
          ? liveEl.currentTime
          : tracker.getLastPositionSec();
      const durationSec =
        liveEl && Number.isFinite(liveEl.duration) && liveEl.duration > 0
          ? liveEl.duration
          : targetVideo.duration;
      const mats =
        companionMaterialsRef.current?.videoKey === videoIdentityKey
          ? companionMaterialsRef.current
          : null;
      const enrichedVideo: VideoInfo =
        !targetVideo.description && mats?.description
          ? { ...targetVideo, description: mats.description }
          : targetVideo;

      void recordLocalWatchProgress({
        video: enrichedVideo,
        activeDeltaSec: delta,
        lastPositionSec: lastPos,
        durationSec,
      })
        .then((entry) => {
          const s = settingsRef.current;
          const provider = activeProviderRef.current;
          const shouldRun = shouldTriggerCompanionMemoryUpdate({
            enabled: s.companionMemoryEnabled,
            thresholdMinutes: s.memoryWatchThresholdMinutes,
            watchedActiveSec: entry.watchedActiveSec,
            memorySummarized: entry.memorySummarized,
            hasLlmModel: Boolean(provider && provider.model.trim()),
            inFlight: memoryTriggeredKeysRef.current.has(entry.videoKey),
          });
          if (!shouldRun) return;

          memoryTriggeredKeysRef.current.add(entry.videoKey);
          const transcriptSegs =
            transcriptRef.current && transcriptRef.current.videoKey === entry.videoKey
              ? transcriptRef.current.segments
              : undefined;
          const ytComments =
            enrichedVideo.platform === 'youtube' && !(mats?.hotComments?.length)
              ? extractYouTubeDomComments(document, 10)
              : undefined;
          void triggerCompanionMemoryUpdate({
            video: enrichedVideo,
            watchedActiveSec: entry.watchedActiveSec,
            hotComments: mats?.hotComments?.length ? mats.hotComments : ytComments,
            danmakuHighlights: mats?.danmaku,
            transcriptSegments: transcriptSegs,
          }).then((resp) => {
            if (!resp?.ok && !resp?.skipped) {
              memoryTriggeredKeysRef.current.delete(entry.videoKey);
            }
          });
        })
        .catch(() => {});
    };

    const onPause = () => {
      tracker.onPause();
      flushWatchProgress('pause');
    };
    const onEnded = () => {
      tracker.onPause();
      flushWatchProgress('ended');
      companionCtrlRef.current?.onVideoEnded();
    };
    const onSeeked = () => {
      tracker.onSeek();
    };
    const onPageHide = () => {
      tracker.onPause();
      flushWatchProgress('pagehide');
    };

    const detachVideo = () => {
      if (!boundVideoEl) return;
      boundVideoEl.removeEventListener('pause', onPause);
      boundVideoEl.removeEventListener('ended', onEnded);
      boundVideoEl.removeEventListener('seeked', onSeeked);
      boundVideoEl = null;
    };

    const ensureBoundVideo = (): HTMLVideoElement | null => {
      const current = findActiveVideoElement();
      if (current !== boundVideoEl) {
        detachVideo();
        boundVideoEl = current;
        if (boundVideoEl) {
          boundVideoEl.addEventListener('pause', onPause);
          boundVideoEl.addEventListener('ended', onEnded);
          boundVideoEl.addEventListener('seeked', onSeeked);
        }
      }
      return boundVideoEl;
    };

    ensureBoundVideo();
    window.addEventListener('pagehide', onPageHide);

    const tickTimer = window.setInterval(() => {
      const el = ensureBoundVideo();
      if (!el) return;
      tracker.onTick({
        currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
        paused: Boolean(el.paused),
        nowMs: Date.now(),
      });
      if (
        tracker.getPendingDelta() >= 10 &&
        Date.now() - lastWatchFlushAtRef.current >= 15_000
      ) {
        flushWatchProgress('interval');
      }
    }, 2000);

    return () => {
      window.clearInterval(tickTimer);
      window.removeEventListener('pagehide', onPageHide);
      detachVideo();
      tracker.onPause();
      flushWatchProgress('switch');
    };
  }, [settingsLoaded, videoIdentityKey]);

  const handleToggleCompanion = useCallback(() => {
    const nextEnabled = !settingsRef.current.live2dCompanion.enabled;
    companionPendingReadyGreetingRef.current = nextEnabled;
    void handleUpdateCompanion({ enabled: nextEnabled });
    showToast(nextEnabled ? '已召唤 Live2D 陪看伴侣' : '已隐藏 Live2D 陪看伴侣');
  }, [handleUpdateCompanion, showToast]);

  const handleCompanionToggleMute = useCallback(() => {
    const nextMuted = !settingsRef.current.live2dCompanion.muted;
    void handleUpdateCompanion({ muted: nextMuted });
  }, [handleUpdateCompanion]);

  const handleCompanionCycleSize = useCallback(
    (nextSize: CompanionSize) => {
      void handleUpdateCompanion({ size: nextSize });
    },
    [handleUpdateCompanion]
  );

  const handleCompanionUpdatePosition = useCallback(
    (pos: CompanionPosition) => {
      void handleUpdateCompanion({ position: pos });
    },
    [handleUpdateCompanion]
  );

  const handleCompanionSpeakNow = useCallback(async () => {
    const ctrl = companionCtrlRef.current;
    if (!ctrl) return;
    const playedExisting = await ctrl.speakCueNow();
    if (playedExisting) return;

    const activeVideo = videoRef.current;
    if (!activeVideo) return;
    const persona = settingsRef.current.live2dCompanion.persona;
    const liveEl = findActiveVideoElement();
    const nowSec =
      liveEl && Number.isFinite(liveEl.currentTime) ? liveEl.currentTime : 0;
    const durationSec =
      (liveEl && Number.isFinite(liveEl.duration) && liveEl.duration > 0
        ? liveEl.duration
        : undefined) ?? activeVideo.duration;

    setCompanionLoadingScript(true);
    try {
      const cachedMats =
        companionMaterialsRef.current?.videoKey === getVideoKey(activeVideo)
          ? companionMaterialsRef.current
          : null;
      const tSegs = transcriptRef.current?.segments ?? [];
      const localWindow = tSegs
        .filter((s) => Math.abs(s.start - nowSec) <= 25)
        .map((s) => s.text)
        .join(' ')
        .slice(0, 180);
      const transcriptHighlights = localWindow
        ? [{ timeSec: Math.round(nowSec), snippet: localWindow }]
        : [];

      const provider = activeProviderRef.current;
      let adHocCue: CompanionCue | null = null;
      if (provider?.model.trim()) {
        const res = await generateCompanionScript({
          video: activeVideo,
          provider,
          persona,
          density: settingsRef.current.live2dCompanion.density,
          mode: 'danmaku',
          description: activeVideo.description,
          danmakuHighlights: cachedMats?.danmaku ?? [],
          hotComments: cachedMats?.hotComments ?? [],
          transcriptHighlights,
          durationSec,
          singleAdHocAtSec: nowSec,
        }).catch(() => null);
        if (res?.ok && res.cues && res.cues[0]) {
          adHocCue = res.cues[0];
        }
      }
      if (!adHocCue) {
        adHocCue = buildFallbackCompanionCues({
          video: activeVideo,
          persona,
          density: settingsRef.current.live2dCompanion.density,
          durationSec,
          danmakuHighlights: cachedMats?.danmaku ?? [],
          transcriptHighlights,
          singleAdHocAtSec: nowSec,
        })[0];
      }
      if (mountedRef.current && adHocCue) {
        await ctrl.speakCueNow(adHocCue);
      }
    } finally {
      if (mountedRef.current) setCompanionLoadingScript(false);
    }
  }, []);

  const isBilibiliPage =
    video?.platform === 'bilibili' ||
    videoIdentityKey.startsWith('bilibili:') ||
    (typeof window !== 'undefined' && window.location.hostname.endsWith('bilibili.com'));

  const currentPlatform = isBilibiliPage ? 'bilibili' : video?.platform ?? 'youtube';

  const effectiveDisplayMode: CardDisplayMode = useMemo(
    () =>
      resolveEffectiveDisplayMode({
        platform: currentPlatform,
        savedPreference: displayModePreference,
        hasInlineAnchor: inlineAnchorAvailable,
      }),
    [currentPlatform, displayModePreference, inlineAnchorAvailable]
  );

  // Sync Shadow DOM host placement (inline above Danmaku vs floating on documentElement)
  // without ever unmounting React or losing chat/STT/draft state!
  useEffect(() => {
    if (!hostPlacement) return;
    if (effectiveDisplayMode === 'inline') {
      hostPlacement.attachInline();
    } else if (
      !(isBilibiliPage && inlineAnchorPending && (displayModePreference ?? 'inline') === 'inline')
    ) {
      hostPlacement.attachFloating();
    }
  }, [
    effectiveDisplayMode,
    videoIdentityKey,
    inlineAnchorAvailable,
    inlineAnchorPending,
    isBilibiliPage,
    displayModePreference,
    hostPlacement,
  ]);

  const handlePopOutFloating = useCallback(() => {
    setShowModelMenu(false);
    setShowThemeMenu(false);
    setDisplayModePreference('floating');
    hostPlacement?.attachFloating();
    setCardOpen(true);
    void saveDisplayModePreference('floating');
    showToast('已弹出为悬浮窗，可自由拖拽调整');
  }, [hostPlacement, showToast]);

  const handleDockInline = useCallback(() => {
    setShowModelMenu(false);
    setShowThemeMenu(false);
    if (!isBilibiliPage) return;
    const attached = hostPlacement ? hostPlacement.attachInline() : inlineAnchorAvailable;
    if (!attached) {
      showToast('当前页面布局未检测到侧栏，保持浮窗模式');
      return;
    }
    setDisplayModePreference('inline');
    setCardOpen(true);
    void saveDisplayModePreference('inline');
    window.requestAnimationFrame(() => hostPlacement?.scrollIntoView());
    showToast('已嵌入至弹幕列表上方');
  }, [isBilibiliPage, hostPlacement, inlineAnchorAvailable, showToast]);

  const handleChangeDisplayModeFromSettings = useCallback(
    (nextMode: CardDisplayMode) => {
      if (nextMode === 'floating') {
        handlePopOutFloating();
      } else {
        handleDockInline();
      }
    },
    [handlePopOutFloating, handleDockInline]
  );

  const availableBiliPresets = useMemo(() => getAvailableThemePresets(), []);
  const effectiveBiliPreset = resolveEffectiveThemePreset(settings.bilibiliTheme.preset);
  const activeBiliPresetMeta = getBilibiliPresetMeta(effectiveBiliPreset);

  const disableGlassBlur =
    isBilibiliPage &&
    settings.bilibiliTheme.enabled &&
    settings.bilibiliTheme.glassStrength === 'fast';

  const surfaceTone: OverlaySurfaceTone = useMemo(() => {
    if (!isBilibiliPage || !settings.bilibiliTheme.enabled) {
      return 'neutral';
    }
    return activeBiliPresetMeta.tone === 'cream' ? 'eyecare-cream' : 'eyecare-green';
  }, [isBilibiliPage, settings.bilibiliTheme.enabled, activeBiliPresetMeta.tone]);

  const isDockedAtSider = useMemo(
    () => isCardDockedAtSiderPosition(geometry, viewport),
    [geometry, viewport]
  );

  const inlineStatusLabel = useMemo(() => {
    if (transcript && transcript.segments.length > 0) {
      if (transcriptQuality && transcriptQuality.status !== 'ok') {
        return '字幕疑似不全';
      }
      return `字幕就绪 · ${transcript.segments.length}条`;
    }
    if (transcriptLoading) {
      return '检测字幕…';
    }
    return 'AI 总结与对话';
  }, [transcript, transcriptQuality, transcriptLoading]);

  const handleRefreshVideoMetadata = useCallback(async () => {
    const domFallback = extractVideoInfoFromDom();
    const resolved = await resolveTabVideo(window.location.href, {
      title: domFallback?.title,
      author: domFallback?.author,
      description: domFallback?.description,
      duration: domFallback?.duration,
      totalPages: domFallback?.totalPages,
    }).catch(() => domFallback);
    if (mountedRef.current && resolved) {
      setVideo(resolved);
      if (!transcript) {
        void loadPlatformSubtitlesForVideo(resolved);
      }
    }
  }, [transcript, loadPlatformSubtitlesForVideo]);

  const backgroundActivityLabel = useMemo(() => {
    if (sttRunning && sttJob) {
      return `STT ${Math.max(2, Math.min(100, Math.round(sttJob.progress)))}%`;
    }
    if (llmRunning) {
      return 'AI 生成中…';
    }
    return null;
  }, [sttRunning, sttJob, llmRunning]);

  const isInlineMode = effectiveDisplayMode === 'inline';

  const headerBar = (
    <header className="vs-liquid-header relative flex items-center justify-between px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="vs-emblem-badge flex h-6 w-6 shrink-0 items-center justify-center rounded-xl text-white">
          <Sparkles className="h-3.5 w-3.5" />
        </div>
        <span className="truncate text-[13.5px] font-bold tracking-tight text-slate-900 dark:text-white">
          VideoSider
        </span>
        {!isInlineMode && (
          <GripHorizontal
            className="ml-0.5 h-3.5 w-3.5 shrink-0 text-slate-400/70 dark:text-slate-500"
            aria-hidden="true"
          />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1" data-no-drag="true">
        {/* Live2D Watch-Together Companion One-Click Toggle */}
        <button
          type="button"
          onClick={handleToggleCompanion}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10.5px] font-semibold transition ${
            settings.live2dCompanion.enabled
              ? 'border border-pink-400/60 bg-pink-500/15 text-pink-700 dark:border-pink-400/40 dark:bg-pink-500/20 dark:text-pink-200'
              : 'vs-liquid-pill text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white'
          }`}
          title={settings.live2dCompanion.enabled ? '关闭 Live2D 陪看伴侣' : '开启 Live2D 陪看伴侣'}
          aria-label="切换陪看伴侣"
          aria-pressed={settings.live2dCompanion.enabled}
        >
          <Cat className="h-3 w-3 shrink-0" />
          <span>陪看</span>
        </button>

        {/* Seamless Inline <-> Floating Mode Toggle on Bilibili */}
        {isBilibiliPage &&
          (isInlineMode ? (
            <button
              type="button"
              onClick={handlePopOutFloating}
              className="vs-liquid-pill inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10.5px] font-medium text-slate-700 transition hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
              title="弹出为可拖拽悬浮窗（保留当前对话与进度）"
              aria-label="弹出浮窗"
            >
              <ExternalLink className="h-3 w-3 shrink-0" />
              <span>浮窗</span>
            </button>
          ) : inlineAnchorAvailable ? (
            <button
              type="button"
              onClick={handleDockInline}
              className="vs-liquid-pill inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300"
              title="嵌入回 B站弹幕列表上方（保留当前对话与进度）"
              aria-label="嵌入侧栏"
            >
              <LayoutPanelTop className="h-3 w-3 shrink-0" />
              <span>嵌入侧栏</span>
            </button>
          ) : null)}

        {/* One-click Snap Back to Sider Right-Edge Position whenever dragged/resized away (Floating mode only) */}
        {!isInlineMode && !isDockedAtSider && (
          <button
            type="button"
            onClick={() => void handleSnapBackToSider()}
            className="vs-liquid-pill inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300"
            title="一键归位右侧 Sider 停靠位置"
          >
            <PanelRight className="h-3 w-3 shrink-0" />
            <span>归位</span>
          </button>
        )}

        {/* Quick Model Switcher Pill */}
        <button
          type="button"
          onClick={() => {
            setShowThemeMenu(false);
            setShowModelMenu((v) => !v);
          }}
          className="vs-liquid-pill inline-flex max-w-[96px] items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200"
          title={`${activeProvider.name}: ${activeProvider.model || '未选择模型'}`}
        >
          <span className="truncate">{activeProvider.model || activeProvider.name}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </button>

        {/* Bilibili Quick Eye-Care & Liquid Glass Swatch Button */}
        {isBilibiliPage && (
          <button
            type="button"
            onClick={() => {
              setShowModelMenu(false);
              setShowThemeMenu((v) => !v);
            }}
            className={`relative flex h-7 w-7 items-center justify-center rounded-full border transition ${
              showThemeMenu || settings.bilibiliTheme.enabled
                ? 'vs-liquid-pill text-emerald-700 dark:text-emerald-300'
                : 'border-transparent text-slate-500 hover:bg-white/50 dark:text-slate-400 dark:hover:bg-white/10'
            }`}
            title={`B站护眼液态玻璃主题：${
              settings.bilibiliTheme.enabled ? activeBiliPresetMeta.label : '已关闭'
            }`}
            aria-label="B站护眼与液态玻璃主题快捷切换"
          >
            <Palette className="h-3.5 w-3.5" />
            {settings.bilibiliTheme.enabled && (
              <span
                className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full ring-1 ring-white dark:ring-slate-900"
                style={{ backgroundColor: activeBiliPresetMeta.swatchColors[2] }}
              />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => void toggleTheme()}
          className="rounded-full p-1.5 text-slate-600 transition hover:bg-white/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          title="切换浅色/深色玻璃外观"
        >
          {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => {
            setShowModelMenu(false);
            setShowThemeMenu(false);
            setShowSettings((v) => !v);
          }}
          className={`rounded-full p-1.5 transition ${
            showSettings
              ? 'vs-liquid-pill text-brand-700 dark:text-brand-300'
              : 'text-slate-600 hover:bg-white/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white'
          }`}
          title="设置 (大模型 / STT / B站护眼主题)"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setShowModelMenu(false);
            setShowThemeMenu(false);
            setCardOpen(false);
          }}
          className="rounded-full p-1.5 text-slate-600 transition hover:bg-white/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          title={
            isInlineMode
              ? '折叠为紧凑卡片（后台任务不会中断）'
              : '收起至右侧停靠栏（后台任务不会中断）'
          }
          aria-label={isInlineMode ? '折叠嵌入卡片' : '收起悬浮卡片'}
        >
          {isInlineMode ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <Minus className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Quick Model Switcher Popover (Liquid Glass) */}
      {showModelMenu && (
        <div
          data-no-drag="true"
          className="vs-liquid-popover absolute right-3 top-12 z-30 w-64 rounded-2xl p-2"
        >
          <div className="mb-1.5 px-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            切换模型提供商
          </div>
          <div className="vs-scroll max-h-60 space-y-1 overflow-y-auto">
            {settings.providers.map((p) => {
              const isSelected = p.id === activeProvider.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => void handleQuickSwitchProvider(p.id)}
                  className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-[12px] transition ${
                    isSelected
                      ? 'bg-brand-500/15 font-semibold text-brand-700 dark:bg-brand-400/20 dark:text-brand-200'
                      : 'text-slate-700 hover:bg-black/5 dark:text-slate-200 dark:hover:bg-white/10'
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span className="ml-2 max-w-[100px] truncate font-mono text-[10.5px] opacity-70">
                    {p.model || '未设'}
                  </span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              setShowModelMenu(false);
              setShowSettings(true);
            }}
            className="mt-1.5 w-full border-t border-slate-200/60 pt-1.5 text-center text-[11.5px] font-medium text-brand-600 hover:underline dark:border-white/10 dark:text-brand-300"
          >
            管理所有模型与 Magpie 网关 →
          </button>
        </div>
      )}

      {/* Bilibili Quick Eye-Care & Liquid Glass Theme Popover */}
      {showThemeMenu && isBilibiliPage && (
        <div
          data-no-drag="true"
          className="vs-liquid-popover absolute right-3 top-12 z-30 w-72 rounded-2xl p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                B站护眼与液态玻璃
              </div>
              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                实时生效，无需刷新页面
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.bilibiliTheme.enabled}
              onClick={() =>
                void handleUpdateBilibiliTheme({
                  enabled: !settings.bilibiliTheme.enabled,
                })
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                settings.bilibiliTheme.enabled
                  ? 'bg-emerald-600'
                  : 'bg-slate-300 dark:bg-slate-600'
              }`}
              title={settings.bilibiliTheme.enabled ? '关闭B站护眼主题' : '开启B站护眼主题'}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                  settings.bilibiliTheme.enabled ? 'translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            {availableBiliPresets.map((preset) => {
              const selected = effectiveBiliPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    void handleUpdateBilibiliTheme({ enabled: true, preset: preset.id })
                  }
                  className={`flex items-center gap-2 rounded-xl border p-2 text-left transition ${
                    selected && settings.bilibiliTheme.enabled
                      ? 'border-emerald-500/70 bg-emerald-500/10 text-slate-900 dark:text-white'
                      : 'border-slate-200/70 bg-white/55 text-slate-700 hover:bg-white/85 dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10'
                  }`}
                >
                  <span
                    className="h-6 w-6 shrink-0 rounded-lg border border-white/80 shadow-inner"
                    style={{
                      background: `linear-gradient(135deg, ${preset.swatchColors[0]} 0%, ${preset.swatchColors[1]} 55%, ${preset.swatchColors[2]} 100%)`,
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">
                    {preset.shortLabel}
                  </span>
                  {selected && settings.bilibiliTheme.enabled && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="mt-2.5">
            <div className="mb-1 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
              液态玻璃强度与性能（极速关闭模糊）
            </div>
            <div className="vs-liquid-segmented grid grid-cols-4 gap-1 rounded-xl p-0.5">
              {GLASS_STRENGTH_OPTIONS.map((opt) => {
                const active = settings.bilibiliTheme.glassStrength === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      void handleUpdateBilibiliTheme({ enabled: true, glassStrength: opt.id })
                    }
                    title={opt.description}
                    className={`rounded-lg py-1 text-[11px] font-medium transition ${
                      active
                        ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </header>
  );

  return (
    <ErrorBoundary>
      <FloatingCardShell
        mode={effectiveDisplayMode}
        open={cardOpen}
        isDark={isDark}
        surfaceTone={surfaceTone}
        disableBlur={disableGlassBlur}
        geometry={geometry}
        dockLauncherTop={dockLauncherTop}
        toastMessage={toastMessage}
        backgroundActivityLabel={backgroundActivityLabel}
        inlineStatusLabel={inlineStatusLabel}
        suppressCollapsedDock={
          isBilibiliPage && inlineAnchorPending && (displayModePreference ?? 'inline') === 'inline'
        }
        companionEnabled={settings.live2dCompanion.enabled}
        onToggleCompanion={handleToggleCompanion}
        companionOverlay={
          settings.live2dCompanion.enabled ? (
            <Live2DCompanion
              ref={live2dRef}
              settings={settings.live2dCompanion}
              activeCue={companionActiveCue}
              isSpeaking={companionSpeaking}
              isExternalReading={companionExternalReading}
              loadingScript={companionLoadingScript}
              cueCount={companionCueCount}
              statusNote={companionStatusNote}
              onUpdatePosition={handleCompanionUpdatePosition}
              onToggleMute={handleCompanionToggleMute}
              onSpeakNow={() => void handleCompanionSpeakNow()}
              onCycleSize={handleCompanionCycleSize}
              onHide={() => void handleUpdateCompanion({ enabled: false })}
              onDismissCue={() => companionCtrlRef.current?.stopSpeaking()}
            />
          ) : null
        }
        onOpen={() => setCardOpen(true)}
        onPopOutFloating={isBilibiliPage ? handlePopOutFloating : undefined}
        onGeometryChange={handleGeometryChange}
        onDockLauncherTopChange={handleDockLauncherTopChange}
        header={headerBar}
      >
        {showSettings ? (
          <SettingsView
            settings={settings}
            isBilibiliPage={isBilibiliPage}
            displayModePreference={displayModePreference ?? 'inline'}
            onChangeDisplayMode={handleChangeDisplayModeFromSettings}
            onSave={handleSaveSettings}
            onUpdateBilibiliTheme={handleUpdateBilibiliTheme}
            onClearExtensionCache={async () => {
              await clearAllVideoCache();
              setChatHistory([]);
              setTranscript(null);
              transcriptCheckedRef.current = false;
              showToast('已清空本地视频缓存');
            }}
            onResetCardGeometry={handleResetCardGeometry}
            onBack={() => setShowSettings(false)}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Compact Video Context Strip (Liquid Glass) */}
            {video && (
              <div className="vs-liquid-strip shrink-0 px-3 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${
                          video.platform === 'youtube'
                            ? 'bg-red-500/15 text-red-700 dark:bg-red-500/25 dark:text-red-300'
                            : 'bg-pink-500/15 text-pink-700 dark:bg-pink-500/25 dark:text-pink-300'
                        }`}
                      >
                        {video.platform === 'youtube' ? 'YouTube' : 'Bilibili'}
                      </span>
                      {video.page && video.page > 1 && (
                        <span className="rounded-full bg-black/5 px-1.5 py-0.5 text-[9.5px] font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
                          P{video.page}
                        </span>
                      )}
                      {video.author && (
                        <span className="truncate text-[11px] text-slate-600 dark:text-slate-400">
                          {video.author}
                        </span>
                      )}
                    </div>
                    <h1
                      className="mt-0.5 truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100"
                      title={video.title}
                    >
                      {video.title}
                    </h1>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRefreshVideoMetadata()}
                    className="shrink-0 rounded-full p-1 text-slate-500 transition hover:bg-white/60 hover:text-slate-800 dark:hover:bg-white/10 dark:hover:text-slate-100"
                    title="刷新当前视频信息"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Apple Liquid Glass Segmented Tab Navigation: AI 对话 (Default) | 字幕 */}
            <nav className="vs-liquid-strip shrink-0 px-3 py-1.5">
              <div className="vs-liquid-segmented grid grid-cols-2 gap-1 rounded-full p-0.5">
                {(
                  [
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
                      className={`flex items-center justify-center gap-1.5 rounded-full py-1.5 text-[12px] font-semibold transition ${
                        active
                          ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                      {id === 'transcript' && transcript && transcript.segments.length > 0 && (
                        <span className="rounded-full bg-black/5 px-1.5 py-0.2 text-[10px] font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
                          {transcript.segments.length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </nav>

            {/* Main View */}
            <main className="min-h-0 flex-1 overflow-hidden">
              {activeTab === 'chat' ? (
                <ChatTab
                  messages={chatHistory}
                  streamingText={llmRunning ? llmJob?.accumulatedText ?? '' : ''}
                  isStreaming={llmRunning}
                  sttRunning={sttRunning}
                  error={chatError}
                  canRetryTextOnly={Boolean(visionRetryContext)}
                  transcript={transcript}
                  transcriptQuality={transcriptQuality}
                  transcriptLoading={transcriptLoading}
                  sttSettings={settings.stt}
                  hasActiveModel={Boolean(activeProvider.model.trim())}
                  playbackState={playbackState}
                  includePlaybackContext={includePlaybackContext}
                  stagedFrame={manualFrame}
                  capturingFrame={capturingFrame}
                  onTogglePlaybackContext={() => setIncludePlaybackContext((v) => !v)}
                  onManualCaptureFrame={() => void captureAndStageFrame('manual')}
                  onDismissStagedFrame={() => {
                    captureSeqRef.current += 1;
                    setManualFrame(null);
                  }}
                  onBeforeVoiceRecord={() => {
                    messageTtsReaderRef.current?.stop();
                    pauseVideoInDom();
                  }}
                  onTranscribeVoiceAudio={(audioBase64, mimeType) =>
                    transcribeVoiceAudio({
                      audioBase64,
                      mimeType,
                      stt: settings.stt,
                    })
                  }
                  onRetryTextOnly={() => void handleRetryTextOnly()}
                  onTriggerAction={(action, text) => void handleTriggerChatAction(action, text)}
                  onAcceptSttPrompt={(id, pending, reasonKind) =>
                    void handleAcceptSttPrompt(id, pending, reasonKind)
                  }
                  onBypassSttPrompt={(id, pending, reasonKind) =>
                    void handleBypassSttPrompt(id, pending, reasonKind)
                  }
                  onRunSttNow={() => void handleRunManualStt(true)}
                  onSwitchSttEngine={(engine) => void handleSwitchSttEngine(engine)}
                  onCancelStt={handleCancelStt}
                  onRetryStt={(id, pending) => void handleRetryStt(id, pending)}
                  onStopLlm={handleStopLlm}
                  onClear={() => {
                    messageTtsReaderRef.current?.stop();
                    setChatHistory([]);
                    setChatError(null);
                    setLlmJob(null);
                    setVisionRetryContext(null);
                    if (!sttRunning) {
                      setSttJob(null);
                    }
                    if (video) {
                      void clearSettledTabJobs(getVideoKey(video));
                      void persistVideoCache(video, { chatHistory: [] });
                    }
                  }}
                  onSeek={handleSeek}
                  onOpenSettings={() => setShowSettings(true)}
                  readingMessageId={readingMessageId}
                  readingLoading={readingLoading}
                  onToggleReadAloud={(msg) =>
                    void messageTtsReaderRef.current?.toggle(msg.id, msg.content)
                  }
                  inputValue={chatInputDraft}
                  onInputChange={setChatInputDraft}
                />
              ) : (
                <TranscriptTab
                  transcript={transcript}
                  transcriptQuality={transcriptQuality}
                  loading={transcriptLoading}
                  hint={transcriptHint}
                  error={transcriptError}
                  currentTime={playbackState.currentTime}
                  sttRunning={sttRunning}
                  sttJob={sttJob}
                  sttSettings={settings.stt}
                  onRefreshPlatform={() => video && void loadPlatformSubtitlesForVideo(video)}
                  onSelectTrack={(track) => void handleSelectTrack(track)}
                  onRunStt={(force) => void handleRunManualStt(force)}
                  onCancelStt={handleCancelStt}
                  onSeek={handleSeek}
                />
              )}
            </main>
          </div>
        )}
      </FloatingCardShell>
    </ErrorBoundary>
  );
};
