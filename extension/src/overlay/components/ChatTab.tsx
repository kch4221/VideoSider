import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  History,
  ListTree,
  Loader2,
  MapPin,
  MessageSquare,
  Mic,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { getVisibleImageAttachments } from '../../shared/frameCapture';
import { isVisionUnsupportedError } from '../../shared/llm';
import type { TranscribeVoiceAudioResponse } from '../../shared/messages';
import { CHAT_QUICK_ACTIONS, QUICK_ASK_CHIPS } from '../../shared/prompts';
import {
  computeChatScrollTriggerKey,
  isNearScrollBottom,
  scrollContainerToBottom,
} from '../../shared/scrollControl';
import { formatTimestamp } from '../../shared/timestamps';
import type { TranscriptQualityAssessment } from '../../shared/transcript';
import {
  getSttEngineDisplayLabel,
  type ChatActionKind,
  type ChatImageAttachment,
  type ChatMessage,
  type PendingChatAction,
  type SttEngine,
  type SttPromptReasonKind,
  type SttSettings,
  type TranscriptData,
} from '../../shared/types';
import {
  arrayBufferToBase64,
  formatRecordingDuration,
  INITIAL_VOICE_INPUT_STATE,
  insertTranscriptIntoInput,
  mapMicrophoneErrorToMessage,
  pickSupportedAudioMimeType,
  voiceInputReducer,
} from '../../shared/voiceInput';
import type { VideoPlaybackState } from '../videoDom';
import { MarkdownWithTimestamps } from './MarkdownWithTimestamps';
import { formatSttElapsed, STT_STAGE_LABELS } from './SttProgressBanner';

interface ChatTabProps {
  messages: ChatMessage[];
  streamingText: string;
  isStreaming: boolean;
  sttRunning: boolean;
  error: string | null;
  canRetryTextOnly: boolean;
  transcript: TranscriptData | null;
  transcriptQuality?: TranscriptQualityAssessment | null;
  transcriptLoading: boolean;
  sttSettings: SttSettings;
  hasActiveModel: boolean;
  playbackState: VideoPlaybackState;
  includePlaybackContext: boolean;
  stagedFrame: ChatImageAttachment | null;
  capturingFrame: boolean;
  onTogglePlaybackContext: () => void;
  onManualCaptureFrame: () => void;
  onDismissStagedFrame: () => void;
  onBeforeVoiceRecord: () => void;
  onTranscribeVoiceAudio: (
    audioBase64: string,
    mimeType: string
  ) => Promise<TranscribeVoiceAudioResponse>;
  onRetryTextOnly: () => void;
  onTriggerAction: (action: ChatActionKind, customText?: string) => void;
  onAcceptSttPrompt: (
    promptMessageId: string,
    pendingAction: PendingChatAction,
    reasonKind?: SttPromptReasonKind
  ) => void;
  onBypassSttPrompt: (
    promptMessageId: string,
    pendingAction: PendingChatAction,
    reasonKind?: SttPromptReasonKind
  ) => void;
  onRunSttNow?: () => void;
  onSwitchSttEngine: (engine: SttEngine) => void;
  onCancelStt: () => void;
  onRetryStt: (progressMessageId: string, pendingAction?: PendingChatAction) => void;
  onStopLlm: () => void;
  onClear: () => void;
  onSeek: (seconds: number) => void;
  onOpenSettings: () => void;
  readingMessageId?: string | null;
  readingLoading?: boolean;
  onToggleReadAloud?: (msg: ChatMessage) => void;
  inputValue?: string;
  onInputChange?: (next: string | ((prev: string) => string)) => void;
}

export const ChatTab: React.FC<ChatTabProps> = ({
  messages,
  streamingText,
  isStreaming,
  sttRunning,
  error,
  canRetryTextOnly,
  transcript,
  transcriptQuality,
  transcriptLoading,
  sttSettings,
  hasActiveModel,
  playbackState,
  includePlaybackContext,
  stagedFrame,
  capturingFrame,
  onTogglePlaybackContext,
  onManualCaptureFrame,
  onDismissStagedFrame,
  onBeforeVoiceRecord,
  onTranscribeVoiceAudio,
  onRetryTextOnly,
  onTriggerAction,
  onAcceptSttPrompt,
  onBypassSttPrompt,
  onRunSttNow,
  onSwitchSttEngine,
  onCancelStt,
  onRetryStt,
  onStopLlm,
  onClear,
  onSeek,
  onOpenSettings,
  readingMessageId = null,
  readingLoading = false,
  onToggleReadAloud,
  inputValue,
  onInputChange,
}) => {
  const [localInput, setLocalInput] = useState('');
  const input = inputValue !== undefined ? inputValue : localInput;
  const setInput = onInputChange ?? setLocalInput;
  const [lightboxImage, setLightboxImage] = useState<ChatImageAttachment | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [voiceState, dispatchVoice] = useReducer(voiceInputReducer, INITIAL_VOICE_INPUT_STATE);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const forceScrollToBottomRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef<number>(0);
  const cancelRecordingRef = useRef(false);
  const mountedRef = useRef(true);

  const stopMediaTracks = useCallback(() => {
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      cancelRecordingRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopMediaTracks();
    };
  }, [stopMediaTracks]);

  // Close image lightbox on Escape
  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxImage(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage]);

  const handleMessagesScroll = useCallback(() => {
    isNearBottomRef.current = isNearScrollBottom(scrollContainerRef.current);
  }, []);

  const scrollTriggerKey = computeChatScrollTriggerKey({
    messages,
    streamingText,
    isStreaming,
    error,
  });

  useEffect(() => {
    if (messages.length === 0 && !isStreaming) {
      isNearBottomRef.current = true;
      forceScrollToBottomRef.current = false;
      return;
    }

    const force = forceScrollToBottomRef.current;
    forceScrollToBottomRef.current = false;
    scrollContainerToBottom(scrollContainerRef.current, {
      nearBottom: isNearBottomRef.current,
      force,
    });
  }, [scrollTriggerKey]);

  const triggerActionWithAutoScroll = useCallback(
    (action: ChatActionKind, customText?: string) => {
      isNearBottomRef.current = true;
      forceScrollToBottomRef.current = true;
      onTriggerAction(action, customText);
    },
    [onTriggerAction]
  );

  const submitCustom = (text?: string) => {
    const q = (text ?? input).trim();
    if (!q || isStreaming || sttRunning) return;
    setInput('');
    triggerActionWithAutoScroll('custom', q);
  };

  const startVoiceRecording = useCallback(async () => {
    if (voiceState.phase === 'recording' || voiceState.phase === 'transcribing') return;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      dispatchVoice({
        type: 'FAIL',
        error: '当前浏览器环境不支持麦克风录音，请确认在 HTTPS 页面使用最新版 Chrome。',
      });
      return;
    }

    // Smart ergonomics: pause playing video so playback audio doesn't bleed into the mic
    onBeforeVoiceRecord();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const preferredMime = pickSupportedAudioMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      recordedChunksRef.current = [];
      cancelRecordingRef.current = false;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        stopMediaTracks();
        if (mountedRef.current) {
          dispatchVoice({ type: 'FAIL', error: '录音过程中发生错误，请重试。' });
        }
      };

      recorder.onstop = () => {
        const wasCancelled = cancelRecordingRef.current;
        const chunks = recordedChunksRef.current;
        const mimeType = recorder.mimeType || preferredMime || 'audio/webm';
        recordedChunksRef.current = [];
        stopMediaTracks();

        if (wasCancelled || !mountedRef.current) {
          if (mountedRef.current) {
            dispatchVoice({ type: 'CANCEL' });
          }
          return;
        }

        const blob = new Blob(chunks, { type: mimeType });
        if (blob.size < 200) {
          dispatchVoice({ type: 'FAIL', error: '录音时间过短或未采集到声音，请重试。' });
          return;
        }

        dispatchVoice({ type: 'START_TRANSCRIBING' });

        void (async () => {
          try {
            const buffer = await blob.arrayBuffer();
            const audioBase64 = arrayBufferToBase64(buffer);
            const res = await onTranscribeVoiceAudio(audioBase64, mimeType);
            if (!mountedRef.current) return;

            if (!res.ok) {
              dispatchVoice({
                type: 'FAIL',
                error: res.error || '语音识别失败，请检查 Companion 服务与 STT 设置。',
              });
              return;
            }

            const recognized = (res.text ?? '').trim();
            if (!recognized) {
              dispatchVoice({
                type: 'FAIL',
                error: '未识别到有效语音内容，请靠近麦克风重试。',
              });
              return;
            }

            const el = textareaRef.current;
            const selStart = el ? el.selectionStart : null;
            const selEnd = el ? el.selectionEnd : null;

            let nextCaret = 0;
            setInput((prev) => {
              const inserted = insertTranscriptIntoInput(prev, recognized, selStart, selEnd);
              nextCaret = inserted.nextCaretPos;
              return inserted.nextValue;
            });

            dispatchVoice({ type: 'TRANSCRIBE_SUCCESS' });

            // Focus textarea and place caret right after inserted speech text without scrolling host page
            window.requestAnimationFrame(() => {
              const target = textareaRef.current;
              if (!target) return;
              target.focus({ preventScroll: true });
              try {
                target.setSelectionRange(nextCaret, nextCaret);
              } catch {
                // ignore
              }
            });
          } catch (err) {
            if (!mountedRef.current) return;
            dispatchVoice({
              type: 'FAIL',
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })();
      };

      recordingStartedAtRef.current = Date.now();
      dispatchVoice({ type: 'START_RECORDING' });
      recorder.start(250);

      recordingTimerRef.current = window.setInterval(() => {
        if (!mountedRef.current) return;
        const sec = Math.floor((Date.now() - recordingStartedAtRef.current) / 1000);
        dispatchVoice({ type: 'TICK', elapsedSec: sec });
      }, 250);
    } catch (err) {
      stopMediaTracks();
      if (mountedRef.current) {
        dispatchVoice({ type: 'FAIL', error: mapMicrophoneErrorToMessage(err) });
      }
    }
  }, [voiceState.phase, onBeforeVoiceRecord, onTranscribeVoiceAudio, stopMediaTracks]);

  const stopAndTranscribeVoice = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    cancelRecordingRef.current = false;
    try {
      rec.stop();
    } catch {
      stopMediaTracks();
      dispatchVoice({ type: 'CANCEL' });
    }
  }, [stopMediaTracks]);

  const cancelVoiceRecording = useCallback(() => {
    cancelRecordingRef.current = true;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        stopMediaTracks();
      }
    } else {
      stopMediaTracks();
    }
    dispatchVoice({ type: 'CANCEL' });
  }, [stopMediaTracks]);

  const handleCopyMessage = useCallback(async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedMessageId(msg.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedMessageId(null);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard API may be unavailable on non-secure test contexts
    }
  }, []);

  const currentEngineLabel = getSttEngineDisplayLabel(sttSettings);
  const altEngine: SttEngine = sttSettings.engine === 'cloud' ? 'local' : 'cloud';
  const altEngineLabel = getSttEngineDisplayLabel(sttSettings, altEngine);

  const isVisionErr = Boolean(error && isVisionUnsupportedError(error));
  const showPlaybackBadge = playbackState.hasVideo && (playbackState.currentTime > 0 || playbackState.duration > 0);
  const formattedCurrentTime = formatTimestamp(playbackState.currentTime);
  const isVoiceRecording = voiceState.phase === 'recording';
  const isVoiceTranscribing = voiceState.phase === 'transcribing';

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Top context bar (Liquid Glass) */}
      <div className="vs-liquid-strip flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11.5px] text-slate-600 dark:text-slate-300">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate">
            {transcript
              ? `已关联 ${transcript.segments.length} 条字幕 (${transcript.sourceLabel})`
              : transcriptLoading
                ? '正在检测视频字幕…'
                : '暂无平台字幕 · 对话时可一键启动语音转文字'}
          </span>
          {transcript &&
            transcriptQuality &&
            transcriptQuality.status !== 'ok' &&
            !sttRunning &&
            onRunSttNow && (
              <button
                type="button"
                onClick={onRunSttNow}
                title={`${transcriptQuality.reason} — 点击改用语音转文字 (STT) 提取完整字幕`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-300/80 bg-amber-50/90 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25"
              >
                <span>⚠️ 字幕疑似不全 · 改用 STT</span>
              </button>
            )}
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            disabled={isStreaming || sttRunning}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-slate-500 transition hover:bg-white/60 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-white/10"
            title="清空当前视频对话"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空</span>
          </button>
        )}
      </div>

      {/* Missing model warning banner */}
      {!hasActiveModel && (
        <div className="mx-3 mt-2.5 flex shrink-0 items-center justify-between gap-2 rounded-2xl border border-amber-300/60 bg-amber-50/80 px-3 py-2 text-[12px] text-amber-800 backdrop-blur-md dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
          <span>请先在设置中配置并选择 AI 模型</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="shrink-0 rounded-full bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-700"
          >
            前往设置
          </button>
        </div>
      )}

      {/* Messages scroll area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleMessagesScroll}
        className="vs-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
      >
        {messages.length === 0 && !isStreaming && (
          <div className="space-y-3 py-2">
            <div className="text-center">
              <div className="vs-emblem-badge mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl text-white">
                <MessageSquare className="h-5 w-5" />
              </div>
              <p className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                AI 视频对话与总结助手
              </p>
              <p className="mt-0.5 text-[11.5px] text-slate-600 dark:text-slate-400">
                暂停视频自动截帧 · 实时感知观看进度 · 支持语音提问
              </p>
            </div>

            {/* Primary quick actions: 总结这个视频 / 生成章节大纲 */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              {CHAT_QUICK_ACTIONS.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={sttRunning}
                  onClick={() => triggerActionWithAutoScroll(action.id)}
                  className="vs-liquid-card group flex flex-col items-start gap-1 rounded-2xl p-2.5 text-left transition hover:-translate-y-0.5 disabled:opacity-50"
                >
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                    {action.id === 'summarize_video' ? (
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-300" />
                    ) : (
                      <ListTree className="h-3.5 w-3.5 shrink-0 text-brand-600 dark:text-brand-300" />
                    )}
                    <span>{action.label}</span>
                  </div>
                  <span className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                    {action.description}
                  </span>
                </button>
              ))}
            </div>

            {/* Prominent playback-aware quick action: 解释刚才这段 */}
            <button
              type="button"
              disabled={sttRunning}
              onClick={() => triggerActionWithAutoScroll('explain_recent')}
              className="vs-liquid-card flex w-full items-center justify-between gap-2 rounded-2xl px-3 py-2.5 text-left transition hover:-translate-y-0.5 disabled:opacity-50"
            >
              <div className="flex min-w-0 items-center gap-2">
                <History className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-emerald-800 dark:text-emerald-200">
                    解释刚才这段
                    {playbackState.currentTime > 0 ? ` (${formattedCurrentTime})` : ''}
                  </div>
                  <div className="truncate text-[11px] text-slate-600 dark:text-slate-400">
                    结合当前播放位置附近字幕{stagedFrame ? '与已截取画面' : ''}讲解，不剧透后续内容
                  </div>
                </div>
              </div>
              {stagedFrame && (
                <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/25 dark:text-emerald-200">
                  含画面
                </span>
              )}
            </button>

            {/* Secondary quick ask chips */}
            <div className="space-y-1.5 pt-0.5">
              {QUICK_ASK_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={sttRunning}
                  onClick={() => submitCustom(chip)}
                  className="vs-liquid-card-soft flex w-full items-center gap-2 rounded-2xl px-3 py-2 text-left text-[12px] text-slate-700 transition hover:bg-white/80 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-white/10"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-300" />
                  <span>{chip}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          if (msg.kind === 'stt_prompt' && msg.sttPrompt) {
            const {
              pendingAction,
              resolution,
              hint,
              reasonKind,
              qualityReason,
              sourceLabel,
            } = msg.sttPrompt;
            const isIncomplete = reasonKind === 'incomplete_subtitles';

            if (resolution) {
              const resolvedText =
                resolution === 'accepted_stt'
                  ? isIncomplete
                    ? '已确认使用语音转文字 (STT) 提取完整字幕'
                    : '已确认使用语音转文字 (STT) 提取字幕'
                  : resolution === 'bypassed_existing_subtitles'
                    ? '已选择仍按现有字幕继续'
                    : '已选择仅直接对话（不使用字幕）';

              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-100/80 px-2.5 py-1.5 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400">
                    <Mic className="h-3.5 w-3.5 text-brand-500" />
                    <span>{resolvedText}</span>
                  </div>
                </div>
              );
            }

            const promptHeadline = isIncomplete
              ? `检测到当前字幕（${sourceLabel || '平台字幕'}）疑似不全${
                  qualityReason ? `（${qualityReason}）` : ''
                }。直接总结可能会缺失视频主体内容，是否改用语音转文字（STT）提取完整字幕？`
              : '当前视频暂无官方/AI 字幕，无法基于视频内容生成准确总结或时间戳。是否使用语音转文字（STT）提取字幕？';

            const primaryButtonLabel = isIncomplete
              ? '使用 STT 提取完整字幕并继续'
              : '使用语音转文字 (STT) 并继续';

            const secondaryButtonLabel = isIncomplete
              ? '仍按现有字幕继续'
              : '仅直接对话（不提取字幕）';

            return (
              <div key={msg.id} className="flex justify-start">
                <div className="w-full rounded-2xl rounded-bl-sm border border-amber-200/90 bg-gradient-to-br from-amber-50/90 via-white to-indigo-50/50 p-3 shadow-sm dark:border-amber-500/30 dark:from-amber-950/30 dark:via-slate-900 dark:to-indigo-950/20">
                  <div className="flex items-start gap-2">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                      <Mic className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] font-medium leading-relaxed text-slate-800 dark:text-slate-100">
                        {promptHeadline}
                      </p>
                      {hint && (
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          {hint}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Engine badge + quick switch */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 rounded-xl bg-white/80 px-2.5 py-1.5 ring-1 ring-inset ring-slate-200/80 dark:bg-slate-950/60 dark:ring-slate-800">
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-slate-500 dark:text-slate-400">当前引擎</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-semibold ${
                          sttSettings.engine === 'cloud'
                            ? 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200'
                            : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200'
                        }`}
                      >
                        {currentEngineLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={sttRunning}
                      onClick={() => onSwitchSttEngine(altEngine)}
                      className="text-[11px] font-medium text-brand-600 transition hover:text-brand-700 hover:underline disabled:opacity-40 dark:text-brand-400"
                    >
                      切换为 {altEngineLabel}
                    </button>
                  </div>

                  {/* Interactive Action Buttons */}
                  <div className="mt-2.5 flex flex-col gap-1.5">
                    <button
                      type="button"
                      disabled={sttRunning || isStreaming}
                      onClick={() => {
                        isNearBottomRef.current = true;
                        forceScrollToBottomRef.current = true;
                        onAcceptSttPrompt(msg.id, pendingAction, reasonKind);
                      }}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-[12.5px] font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      <span>{primaryButtonLabel}</span>
                    </button>
                    <button
                      type="button"
                      disabled={sttRunning || isStreaming}
                      onClick={() => {
                        isNearBottomRef.current = true;
                        forceScrollToBottomRef.current = true;
                        onBypassSttPrompt(msg.id, pendingAction, reasonKind);
                      }}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <span>{secondaryButtonLabel}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          }

          if (msg.kind === 'stt_progress' && msg.sttProgress) {
            const p = msg.sttProgress;
            const engineLabel = getSttEngineDisplayLabel(sttSettings, p.engine);
            const pct = Math.max(2, Math.min(100, Math.round(p.progress)));
            const isActive =
              p.status === 'submitting' ||
              p.status === 'queued' ||
              p.status === 'resolving' ||
              p.status === 'downloading' ||
              p.status === 'converting' ||
              p.status === 'transcribing';

            if (p.status === 'completed') {
              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="inline-flex max-w-full items-center gap-2 rounded-xl border border-emerald-200/90 bg-emerald-50/90 px-3 py-2 text-[12px] font-medium text-emerald-800 shadow-sm dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="truncate">
                      语音转文字完成（共 {p.segmentCount ?? 0} 条字幕 · {p.sourceLabel || engineLabel}）
                    </span>
                  </div>
                </div>
              );
            }

            if (p.status === 'failed') {
              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="w-full rounded-2xl rounded-bl-sm border border-rose-200 bg-rose-50/90 p-3 text-[12px] text-rose-800 shadow-sm dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">语音转文字失败</div>
                        <p className="mt-1 break-words text-[11.5px] leading-relaxed opacity-90">
                          {p.error || p.message || '请检查本地 Companion 服务及 STT 配置'}
                        </p>
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={sttRunning}
                        onClick={() => onRetryStt(msg.id, p.pendingAction)}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11.5px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>重试 STT</span>
                      </button>
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-rose-700 transition hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-200"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        <span>打开设置</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            if (p.status === 'cancelled') {
              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-100/80 px-3 py-2 text-[12px] text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                    <span>已取消语音转文字</span>
                    <button
                      type="button"
                      disabled={sttRunning}
                      onClick={() => onRetryStt(msg.id, p.pendingAction)}
                      className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-medium text-brand-600 ring-1 ring-inset ring-slate-200 hover:bg-brand-50 dark:bg-slate-800 dark:text-brand-300 dark:ring-slate-700"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>重新提取</span>
                    </button>
                  </div>
                </div>
              );
            }

            // Live running in-chat STT progress bar
            const stageLabel = STT_STAGE_LABELS[p.status] ?? '处理中';
            const showChunks = Boolean(
              p.chunkTotal &&
                p.chunkTotal > 1 &&
                p.chunkCurrent !== null &&
                p.chunkCurrent !== undefined
            );
            const chunkBadgeText =
              p.concurrency && p.concurrency > 1
                ? `已完成 ${p.chunkCurrent}/${p.chunkTotal} 段 · ${p.concurrency}并发`
                : p.chunkCurrent && p.chunkCurrent > 0
                  ? `第 ${p.chunkCurrent}/${p.chunkTotal} 段`
                  : '';

            return (
              <div key={msg.id} className="flex justify-start" role="status" aria-live="polite">
                <div className="vs-liquid-card w-full rounded-2xl rounded-bl-sm p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-600 dark:text-brand-400" />
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          p.engine === 'cloud'
                            ? 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200'
                            : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200'
                        }`}
                      >
                        {engineLabel}
                      </span>
                      <span className="shrink-0 rounded bg-white/90 px-1.5 py-0.5 text-[10px] font-medium text-brand-700 ring-1 ring-inset ring-brand-200 dark:bg-slate-800 dark:text-brand-200 dark:ring-brand-500/30">
                        {stageLabel}
                      </span>
                      {showChunks && chunkBadgeText && (
                        <span className="shrink-0 rounded bg-brand-600/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-brand-700 dark:bg-brand-400/15 dark:text-brand-200">
                          {chunkBadgeText}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                        {formatSttElapsed(p.elapsedSec)}
                      </span>
                      <span className="font-mono text-[11.5px] font-bold text-brand-700 dark:text-brand-300">
                        {pct}%
                      </span>
                    </div>
                  </div>

                  {/* Animated Progress Bar */}
                  <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-brand-200/70 dark:bg-slate-800">
                    <div
                      className="vs-progress-animated h-full rounded-full bg-gradient-to-r from-brand-600 via-violet-500 to-brand-600 transition-all duration-300 ease-out"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2">
                    <p
                      className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-slate-700 dark:text-slate-200"
                      title={p.message}
                    >
                      {p.message || '正在执行语音转文字…'}
                    </p>
                    {isActive && (
                      <button
                        type="button"
                        onClick={onCancelStt}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                      >
                        <X className="h-3 w-3" />
                        <span>取消</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          }

          // Standard text (and optional visible manual image) chat bubble
          const visibleBubbleImages =
            msg.role === 'user' ? getVisibleImageAttachments(msg.images) : [];
          return (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-2xl px-3.5 py-2 text-[13px] ${
                  msg.role === 'user'
                    ? 'vs-user-bubble rounded-br-md text-white'
                    : 'vs-liquid-card rounded-bl-md text-slate-800 dark:text-slate-100'
                }`}
              >
                {msg.role === 'user' ? (
                  <div className="space-y-1.5">
                    {visibleBubbleImages.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {visibleBubbleImages.map((img, idx) => (
                          <button
                            key={`${msg.id}_img_${idx}`}
                            type="button"
                            onClick={() => setLightboxImage(img)}
                            className="group relative overflow-hidden rounded-lg border border-white/25 bg-black/20 text-left transition hover:opacity-95"
                            title="点击放大查看视频画面"
                          >
                            <img
                              src={img.dataUrl}
                              alt={`视频画面 ${img.timestampSec !== undefined ? formatTimestamp(img.timestampSec) : ''}`}
                              className="h-16 max-w-[140px] object-cover"
                            />
                            {typeof img.timestampSec === 'number' && (
                              <span className="absolute bottom-1 right-1 rounded bg-black/65 px-1 py-0.2 font-mono text-[9.5px] text-white">
                                {formatTimestamp(img.timestampSec)}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</p>
                  </div>
                ) : (
                  <div>
                    <MarkdownWithTimestamps content={msg.content} onSeek={onSeek} />
                    {msg.content.trim().length > 0 && (
                      <div className="mt-1.5 flex items-center gap-1 border-t border-slate-200/50 pt-1 dark:border-white/10">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg)}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 transition hover:bg-black/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100"
                          title={copiedMessageId === msg.id ? '已复制' : '复制回答'}
                          aria-label={copiedMessageId === msg.id ? '已复制' : '复制'}
                        >
                          {copiedMessageId === msg.id ? (
                            <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedMessageId === msg.id ? '已复制' : '复制'}</span>
                        </button>
                        {onToggleReadAloud && (
                          <button
                            type="button"
                            onClick={() => onToggleReadAloud(msg)}
                            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition ${
                              readingMessageId === msg.id
                                ? 'bg-pink-500/15 text-pink-700 hover:bg-pink-500/25 dark:bg-pink-500/20 dark:text-pink-200'
                                : 'text-slate-500 hover:bg-black/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100'
                            }`}
                            title={
                              readingMessageId === msg.id
                                ? readingLoading
                                  ? '取消合成'
                                  : '停止朗读'
                                : '朗读这条回答（自动暂停视频）'
                            }
                            aria-label={
                              readingMessageId === msg.id
                                ? readingLoading
                                  ? '取消合成'
                                  : '停止朗读'
                                : '朗读'
                            }
                          >
                            {readingMessageId === msg.id ? (
                              readingLoading ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Square className="h-2.5 w-2.5 fill-current" />
                              )
                            ) : (
                              <Volume2 className="h-3 w-3" />
                            )}
                            <span>
                              {readingMessageId === msg.id
                                ? readingLoading
                                  ? '合成中'
                                  : '停止'
                                : '朗读'}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {isStreaming && (
          <div className="flex justify-start">
            <div className="vs-liquid-card max-w-[92%] rounded-2xl rounded-bl-md px-3.5 py-2">
              {streamingText ? (
                <MarkdownWithTimestamps content={streamingText} onSeek={onSeek} />
              ) : (
                <span className="text-[12.5px] text-slate-500 dark:text-slate-400">正在生成回答...</span>
              )}
              <span className="mt-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-emerald-500 align-middle" />
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                {isVisionErr ? (
                  <>
                    <p className="font-medium leading-snug">
                      当前模型不支持图片输入，可切换多模态模型，或点击下方仅用文字重发
                    </p>
                    <p className="break-words text-[11px] opacity-80">{error}</p>
                  </>
                ) : (
                  <p className="break-words">{error}</p>
                )}
              </div>
            </div>

            {(isVisionErr || canRetryTextOnly) && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6">
                {canRetryTextOnly && (
                  <button
                    type="button"
                    disabled={isStreaming || sttRunning}
                    onClick={onRetryTextOnly}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11.5px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>仅用文字重发</span>
                  </button>
                )}
                {isVisionErr && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-rose-700 transition hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-200"
                  >
                    <Settings className="h-3 w-3" />
                    <span>切换模型</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Compact Quick-Action Pill Bar + Context/Attachments + Composer (Liquid Glass) */}
      <div className="vs-liquid-footer shrink-0 px-2.5 pb-2.5 pt-2">
        {/* Quick-action pills including 「解释刚才这段」 */}
        <div className="mb-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {CHAT_QUICK_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={isStreaming || sttRunning}
              onClick={() => triggerActionWithAutoScroll(action.id)}
              className="vs-liquid-pill inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium text-slate-700 disabled:cursor-not-allowed disabled:opacity-45 dark:text-slate-200"
            >
              {action.id === 'summarize_video' ? (
                <Sparkles className="h-3 w-3 text-emerald-600 dark:text-emerald-300" />
              ) : (
                <ListTree className="h-3 w-3 text-brand-600 dark:text-brand-300" />
              )}
              <span>{action.label}</span>
            </button>
          ))}
          <button
            type="button"
            disabled={isStreaming || sttRunning}
            onClick={() => triggerActionWithAutoScroll('explain_recent')}
            className="vs-liquid-pill inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium text-emerald-800 disabled:cursor-not-allowed disabled:opacity-45 dark:text-emerald-200"
            title="询问当前播放进度附近的视频内容（附带已截取画面）"
          >
            <History className="h-3 w-3 text-emerald-600 dark:text-emerald-300" />
            <span>解释刚才这段</span>
          </button>
        </div>

        {/* Live Playback Awareness Badge + Staged Video Frame Attachment */}
        {(showPlaybackBadge || stagedFrame) && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            {showPlaybackBadge && (
              <button
                type="button"
                onClick={onTogglePlaybackContext}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  includePlaybackContext
                    ? 'vs-liquid-pill text-emerald-800 dark:text-emerald-200'
                    : 'border-slate-300/50 bg-black/5 text-slate-400 line-through hover:text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-500'
                }`}
                title={
                  includePlaybackContext
                    ? '已开启实时进度感知：发送问题时将附带当前播放位置及附近字幕（点击关闭）'
                    : '已关闭进度感知（点击重新开启）'
                }
              >
                <MapPin className="h-3 w-3 shrink-0" />
                <span className="font-mono">进度 {formattedCurrentTime}</span>
              </button>
            )}

            {stagedFrame && getVisibleImageAttachments([stagedFrame]).length > 0 && (
              <div className="vs-liquid-pill inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-500/10 py-0.5 pl-2.5 pr-1 text-[11px] font-medium text-emerald-800 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-200">
                <button
                  type="button"
                  onClick={() => setLightboxImage(stagedFrame)}
                  className="inline-flex items-center gap-1 truncate hover:underline"
                  title="点击预览已附带的画面截图"
                >
                  <Camera className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    已附带当前画面{' '}
                    <span className="font-mono">
                      {formatTimestamp(stagedFrame.timestampSec ?? playbackState.currentTime)}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={onDismissStagedFrame}
                  className="rounded-full p-0.5 text-emerald-700/75 transition hover:bg-black/10 hover:text-emerald-950 dark:text-emerald-200/80 dark:hover:bg-white/15 dark:hover:text-white"
                  title="移除画面附件"
                  aria-label="移除画面附件"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Voice Recording / Transcribing / Error Inline Banner */}
        {isVoiceRecording && (
          <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/95 px-2.5 py-1.5 text-[11.5px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
              </span>
              <span className="font-medium">正在录音</span>
              <span className="font-mono font-semibold">
                {formatRecordingDuration(voiceState.elapsedSec)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={stopAndTranscribeVoice}
                className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-700"
              >
                停止并转文字
              </button>
              <button
                type="button"
                onClick={cancelVoiceRecording}
                className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-200"
              >
                取消
              </button>
            </div>
          </div>
        )}

        {isVoiceTranscribing && (
          <div className="mb-1.5 flex items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/90 px-2.5 py-1.5 text-[11.5px] text-brand-700 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-200">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="font-medium">正在识别语音…</span>
            <span className="truncate text-[10.5px] opacity-75">({currentEngineLabel})</span>
          </div>
        )}

        {voiceState.phase === 'error' && voiceState.error && (
          <div className="mb-1.5 flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/95 px-2.5 py-1.5 text-[11.5px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
            <div className="flex min-w-0 items-start gap-1.5">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words leading-snug">{voiceState.error}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 ring-1 ring-inset ring-amber-300 hover:bg-amber-100 dark:bg-slate-900 dark:text-amber-200 dark:ring-amber-500/40"
              >
                设置
              </button>
              <button
                type="button"
                onClick={() => dispatchVoice({ type: 'CLEAR_ERROR' })}
                className="rounded p-0.5 text-amber-600 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-500/20"
                aria-label="关闭语音提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Chat Input Composer + Frame Snap + Voice Mic + Send (Liquid Glass) */}
        <div className="vs-liquid-input flex items-end gap-1.5 rounded-2xl px-3 py-1.5">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitCustom();
              }
            }}
            rows={2}
            placeholder="就这个视频提问… (Enter 发送，Shift+Enter 换行)"
            className="max-h-28 flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-slate-800 outline-none placeholder:text-slate-500/75 dark:text-slate-100 dark:placeholder:text-slate-400"
          />

          <div className="mb-0.5 flex shrink-0 items-center gap-1">
            {/* Manual Frame Capture Button */}
            <button
              type="button"
              disabled={capturingFrame || !playbackState.hasVideo}
              onClick={onManualCaptureFrame}
              className={`flex h-8 w-8 items-center justify-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40 ${
                stagedFrame?.source === 'manual'
                  ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-700 dark:border-emerald-400/40 dark:bg-emerald-500/20 dark:text-emerald-200'
                  : 'border-transparent text-slate-500 hover:bg-black/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100'
              }`}
              title="截取当前视频画面（附带给多模态模型）"
              aria-label="截取当前视频画面"
            >
              {capturingFrame ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
            </button>

            {/* Voice Input Microphone Button */}
            <button
              type="button"
              disabled={isVoiceTranscribing}
              onClick={() => {
                if (isVoiceRecording) {
                  stopAndTranscribeVoice();
                } else {
                  void startVoiceRecording();
                }
              }}
              className={`flex h-8 w-8 items-center justify-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40 ${
                isVoiceRecording
                  ? 'border-rose-400 bg-rose-500 text-white shadow-sm hover:bg-rose-600'
                  : 'border-transparent text-slate-500 hover:bg-black/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100'
              }`}
              title={
                isVoiceRecording
                  ? '停止录音并转为文字'
                  : `语音输入（使用 ${currentEngineLabel}，自动暂停视频）`
              }
              aria-label={isVoiceRecording ? '停止录音并转为文字' : '语音输入'}
            >
              {isVoiceTranscribing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Mic className={`h-4 w-4 ${isVoiceRecording ? 'animate-pulse' : ''}`} />
              )}
            </button>

            {/* Send / Stop LLM Button */}
            {isStreaming ? (
              <button
                type="button"
                onClick={onStopLlm}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-500 text-white shadow-sm transition hover:bg-rose-600"
                title="停止生成"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => submitCustom()}
                disabled={!input.trim() || sttRunning}
                className="vs-user-bubble flex h-8 w-8 items-center justify-center rounded-full text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
                title="发送"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Image Preview Lightbox Modal */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxImage(null)}
          className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full max-w-full flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-900 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2 text-[12px] text-slate-200">
              <div className="flex items-center gap-2">
                <span className="font-medium">视频画面预览</span>
                {typeof lightboxImage.timestampSec === 'number' && (
                  <button
                    type="button"
                    onClick={() => {
                      onSeek(lightboxImage.timestampSec!);
                      setLightboxImage(null);
                    }}
                    className="rounded-md bg-brand-600/80 px-1.5 py-0.5 font-mono text-[11px] text-white transition hover:bg-brand-500"
                    title="点击跳转到该时间点"
                  >
                    {formatTimestamp(lightboxImage.timestampSec)}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
                aria-label="关闭预览"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="vs-scroll flex items-center justify-center overflow-auto bg-black p-2">
              <img
                src={lightboxImage.dataUrl}
                alt="视频画面大图预览"
                className="max-h-[65vh] max-w-full rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
