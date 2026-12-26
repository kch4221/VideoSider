import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ListTree,
  Loader2,
  MessageSquare,
  Mic,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { CHAT_QUICK_ACTIONS, QUICK_ASK_CHIPS } from '../../shared/prompts';
import {
  getSttEngineDisplayLabel,
  type ChatActionKind,
  type ChatMessage,
  type PendingChatAction,
  type SttEngine,
  type SttSettings,
  type TranscriptData,
} from '../../shared/types';
import { MarkdownWithTimestamps } from './MarkdownWithTimestamps';
import { formatSttElapsed, STT_STAGE_LABELS } from './SttProgressBanner';

interface ChatTabProps {
  messages: ChatMessage[];
  streamingText: string;
  isStreaming: boolean;
  sttRunning: boolean;
  error: string | null;
  transcript: TranscriptData | null;
  transcriptLoading: boolean;
  sttSettings: SttSettings;
  hasActiveModel: boolean;
  onTriggerAction: (action: ChatActionKind, customText?: string) => void;
  onAcceptSttPrompt: (promptMessageId: string, pendingAction: PendingChatAction) => void;
  onBypassSttPrompt: (promptMessageId: string, pendingAction: PendingChatAction) => void;
  onSwitchSttEngine: (engine: SttEngine) => void;
  onCancelStt: () => void;
  onRetryStt: (progressMessageId: string, pendingAction?: PendingChatAction) => void;
  onStopLlm: () => void;
  onClear: () => void;
  onSeek: (seconds: number) => void;
  onOpenSettings: () => void;
}

export const ChatTab: React.FC<ChatTabProps> = ({
  messages,
  streamingText,
  isStreaming,
  sttRunning,
  error,
  transcript,
  transcriptLoading,
  sttSettings,
  hasActiveModel,
  onTriggerAction,
  onAcceptSttPrompt,
  onBypassSttPrompt,
  onSwitchSttEngine,
  onCancelStt,
  onRetryStt,
  onStopLlm,
  onClear,
  onSeek,
  onOpenSettings,
}) => {
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [messages, streamingText, isStreaming]);

  const submitCustom = (text?: string) => {
    const q = (text ?? input).trim();
    if (!q || isStreaming || sttRunning) return;
    setInput('');
    onTriggerAction('custom', q);
  };

  const currentEngineLabel = getSttEngineDisplayLabel(sttSettings);
  const altEngine: SttEngine = sttSettings.engine === 'cloud' ? 'local' : 'cloud';
  const altEngineLabel = getSttEngineDisplayLabel(sttSettings, altEngine);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top context bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-white/95 px-3 py-1.5 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400">
        <span className="truncate">
          {transcript
            ? `已关联 ${transcript.segments.length} 条字幕 (${transcript.sourceLabel})`
            : transcriptLoading
              ? '正在检测视频字幕…'
              : '暂无平台字幕 · 对话时可一键启动语音转文字'}
        </span>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            disabled={isStreaming || sttRunning}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-slate-500 transition hover:bg-slate-100 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-slate-800"
            title="清空当前视频对话"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空</span>
          </button>
        )}
      </div>

      {/* Missing model warning banner */}
      {!hasActiveModel && (
        <div className="mx-3 mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <span>请先在设置中配置并选择 AI 模型</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="shrink-0 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-700"
          >
            前往设置
          </button>
        </div>
      )}

      {/* Messages scroll area */}
      <div className="vs-scroll flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {messages.length === 0 && !isStreaming && (
          <div className="space-y-3 py-2">
            <div className="text-center">
              <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
                <MessageSquare className="h-5 w-5" />
              </div>
              <p className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                AI 视频对话与总结助手
              </p>
              <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                点击下方快捷指令总结视频，或直接提问；回答中的时间戳可一键跳转
              </p>
            </div>

            {/* Primary quick actions: 总结这个视频 / 生成章节大纲 */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              {CHAT_QUICK_ACTIONS.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={sttRunning}
                  onClick={() => onTriggerAction(action.id)}
                  className="group flex flex-col items-start gap-1 rounded-xl border border-brand-200/90 bg-gradient-to-br from-brand-50/80 to-white p-2.5 text-left transition hover:border-brand-400 hover:shadow-sm disabled:opacity-50 dark:border-brand-500/30 dark:from-brand-500/15 dark:to-slate-900 dark:hover:border-brand-400"
                >
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-brand-700 dark:text-brand-200">
                    {action.id === 'summarize_video' ? (
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand-600 dark:text-brand-300" />
                    ) : (
                      <ListTree className="h-3.5 w-3.5 shrink-0 text-brand-600 dark:text-brand-300" />
                    )}
                    <span>{action.label}</span>
                  </div>
                  <span className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    {action.description}
                  </span>
                </button>
              ))}
            </div>

            {/* Secondary quick ask chips */}
            <div className="space-y-1.5 pt-0.5">
              {QUICK_ASK_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={sttRunning}
                  onClick={() => submitCustom(chip)}
                  className="flex w-full items-center gap-2 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-left text-[12px] text-slate-700 transition hover:border-brand-300 hover:bg-brand-50/40 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-brand-500/40 dark:hover:bg-brand-500/10"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                  <span>{chip}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          if (msg.kind === 'stt_prompt' && msg.sttPrompt) {
            const { pendingAction, resolution, hint } = msg.sttPrompt;
            if (resolution) {
              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-100/80 px-2.5 py-1.5 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400">
                    <Mic className="h-3.5 w-3.5 text-brand-500" />
                    <span>
                      {resolution === 'accepted_stt'
                        ? '已确认使用语音转文字 (STT) 提取字幕'
                        : '已选择仅直接对话（不使用字幕）'}
                    </span>
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="flex justify-start">
                <div className="w-full rounded-2xl rounded-bl-sm border border-amber-200/90 bg-gradient-to-br from-amber-50/90 via-white to-indigo-50/50 p-3 shadow-sm dark:border-amber-500/30 dark:from-amber-950/30 dark:via-slate-900 dark:to-indigo-950/20">
                  <div className="flex items-start gap-2">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                      <Mic className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] font-medium leading-relaxed text-slate-800 dark:text-slate-100">
                        当前视频暂无官方/AI 字幕，无法基于视频内容生成准确总结或时间戳。是否使用语音转文字（STT）提取字幕？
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
                      onClick={() => onAcceptSttPrompt(msg.id, pendingAction)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-[12.5px] font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      <span>使用语音转文字 (STT) 并继续</span>
                    </button>
                    <button
                      type="button"
                      disabled={sttRunning || isStreaming}
                      onClick={() => onBypassSttPrompt(msg.id, pendingAction)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <span>仅直接对话（不提取字幕）</span>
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
              p.chunkTotal && p.chunkTotal > 1 && p.chunkCurrent && p.chunkCurrent > 0
            );

            return (
              <div key={msg.id} className="flex justify-start" role="status" aria-live="polite">
                <div className="w-full rounded-2xl rounded-bl-sm border border-brand-200/90 bg-gradient-to-br from-brand-50/90 via-white to-violet-50/80 p-3 shadow-sm dark:border-brand-500/30 dark:from-brand-950/40 dark:via-slate-900 dark:to-violet-950/30">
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
                      {showChunks && (
                        <span className="shrink-0 rounded bg-brand-600/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-brand-700 dark:bg-brand-400/15 dark:text-brand-200">
                          第 {p.chunkCurrent}/{p.chunkTotal} 段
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

          // Standard text chat bubble
          return (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-2xl px-3 py-2 text-[13px] ${
                  msg.role === 'user'
                    ? 'rounded-br-sm bg-brand-600 text-white shadow-sm'
                    : 'rounded-bl-sm border border-slate-200/80 bg-white text-slate-800 shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100'
                }`}
              >
                {msg.role === 'user' ? (
                  <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</p>
                ) : (
                  <MarkdownWithTimestamps content={msg.content} onSeek={onSeek} />
                )}
              </div>
            </div>
          );
        })}

        {isStreaming && (
          <div className="flex justify-start">
            <div className="max-w-[92%] rounded-2xl rounded-bl-sm border border-slate-200/80 bg-white px-3 py-2 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              {streamingText ? (
                <MarkdownWithTimestamps content={streamingText} onSeek={onSeek} />
              ) : (
                <span className="text-[12.5px] text-slate-400">正在生成回答...</span>
              )}
              <span className="mt-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-brand-500 align-middle" />
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Compact Quick-Action Pill Bar + Composer */}
      <div className="shrink-0 border-t border-slate-200/80 bg-white px-2.5 pb-2.5 pt-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-1.5 flex items-center gap-1.5 overflow-x-auto">
          {CHAT_QUICK_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={isStreaming || sttRunning}
              onClick={() => onTriggerAction(action.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-brand-200/90 bg-brand-50/70 px-2.5 py-1 text-[11.5px] font-medium text-brand-700 transition hover:bg-brand-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-200 dark:hover:bg-brand-500/25"
            >
              {action.id === 'summarize_video' ? (
                <Sparkles className="h-3 w-3" />
              ) : (
                <ListTree className="h-3 w-3" />
              )}
              <span>{action.label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 focus-within:border-brand-500 focus-within:bg-white dark:border-slate-700 dark:bg-slate-800/80 dark:focus-within:border-brand-400 dark:focus-within:bg-slate-900">
          <textarea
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
            className="max-h-28 flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={onStopLlm}
              className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500 text-white transition hover:bg-rose-600"
              title="停止生成"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => submitCustom()}
              disabled={!input.trim() || sttRunning}
              className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
              title="发送"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
