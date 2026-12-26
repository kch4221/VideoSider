import React, { useState } from 'react';
import {
  Check,
  Copy,
  Loader2,
  Mic,
  RefreshCw,
  Settings,
  Sparkles,
  Square,
  AlertCircle,
} from 'lucide-react';
import { SUMMARY_PRESET_META } from '../../shared/prompts';
import type { SummaryPreset, SummaryRecord, TranscriptData } from '../../shared/types';
import { MarkdownWithTimestamps } from './MarkdownWithTimestamps';

interface SummaryTabProps {
  preset: SummaryPreset;
  onPresetChange: (preset: SummaryPreset) => void;
  summary?: SummaryRecord;
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  transcript: TranscriptData | null;
  transcriptLoading: boolean;
  transcriptHint: string | null;
  sttRunning: boolean;
  sttMessage: string | null;
  sttProgress: number;
  hasActiveModel: boolean;
  onGenerate: (preset: SummaryPreset) => void;
  onStop: () => void;
  onRunSttAndSummarize: () => void;
  onSeek: (seconds: number) => void;
  onOpenSettings: () => void;
}

const PRESETS: SummaryPreset[] = ['concise', 'detailed', 'takeaways'];

export const SummaryTab: React.FC<SummaryTabProps> = ({
  preset,
  onPresetChange,
  summary,
  streamingText,
  isStreaming,
  error,
  transcript,
  transcriptLoading,
  transcriptHint,
  sttRunning,
  sttMessage,
  sttProgress,
  hasActiveModel,
  onGenerate,
  onStop,
  onRunSttAndSummarize,
  onSeek,
  onOpenSettings,
}) => {
  const [copied, setCopied] = useState(false);

  const displayedContent = isStreaming ? streamingText : (summary?.content ?? '');

  const handleCopy = async () => {
    if (!displayedContent) return;
    try {
      await navigator.clipboard.writeText(displayedContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Preset Bar & Action Row */}
      <div className="shrink-0 space-y-2 border-b border-slate-200/80 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/70">
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800/80">
          {PRESETS.map((p) => {
            const active = p === preset;
            return (
              <button
                key={p}
                type="button"
                onClick={() => onPresetChange(p)}
                className={`rounded-md px-2 py-1.5 text-[12px] font-medium transition ${
                  active
                    ? 'bg-white text-brand-700 shadow-sm dark:bg-slate-700 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
                title={SUMMARY_PRESET_META[p].description}
              >
                {SUMMARY_PRESET_META[p].shortLabel}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 text-[12.5px] font-medium text-white shadow-sm transition hover:bg-rose-600"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>停止生成</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onGenerate(preset)}
              disabled={transcriptLoading || sttRunning}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-[12.5px] font-medium text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {transcriptLoading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>正在获取字幕...</span>
                </>
              ) : summary?.content ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>重新生成 ({SUMMARY_PRESET_META[preset].shortLabel})</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>一键生成{SUMMARY_PRESET_META[preset].shortLabel}</span>
                </>
              )}
            </button>
          )}

          {displayedContent && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              title="复制 Markdown 总结"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>复制</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3">
        {!hasActiveModel && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[12px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1 space-y-1.5">
              <p>尚未选择大模型，请先前往设置测试连接（如本机 Magpie 网关）并选择模型。</p>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-amber-700"
              >
                <Settings className="h-3 w-3" />
                <span>打开设置</span>
              </button>
            </div>
          </div>
        )}

        {sttRunning && (
          <div className="mb-3 rounded-xl border border-brand-200 bg-brand-50/70 p-3 dark:border-brand-500/30 dark:bg-brand-500/10">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-brand-700 dark:text-brand-200">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{sttMessage || '正在执行语音转文字 (STT)...'}</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-brand-200/70 dark:bg-slate-800">
              <div
                className="h-full rounded-full bg-brand-600 transition-all duration-300"
                style={{ width: `${Math.max(8, Math.min(100, sttProgress))}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1 break-words">{error}</div>
          </div>
        )}

        {!transcript && !transcriptLoading && !sttRunning && transcriptHint && !displayedContent && (
          <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              {transcriptHint}
            </p>
            <button
              type="button"
              onClick={onRunSttAndSummarize}
              className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-[12.5px] font-medium text-white transition hover:bg-slate-800 dark:bg-brand-600 dark:hover:bg-brand-500"
            >
              <Mic className="h-3.5 w-3.5" />
              <span>使用语音转文字 (STT) 提取字幕并总结</span>
            </button>
          </div>
        )}

        {displayedContent ? (
          <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <MarkdownWithTimestamps content={displayedContent} onSeek={onSeek} />
            {isStreaming && (
              <span className="mt-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-brand-500 align-middle" />
            )}
            {!isStreaming && summary?.model && (
              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-400 dark:border-slate-800">
                <span>模型：{summary.model}</span>
                <span>点击时间戳可跳转播放</span>
              </div>
            )}
          </div>
        ) : (
          !transcriptHint &&
          !sttRunning && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
                <Sparkles className="h-5 w-5" />
              </div>
              <p className="text-[13.5px] font-medium text-slate-800 dark:text-slate-100">
                {SUMMARY_PRESET_META[preset].label}
              </p>
              <p className="mt-1 max-w-[260px] text-[12px] text-slate-500 dark:text-slate-400">
                {SUMMARY_PRESET_META[preset].description}。点击上方按钮即可自动读取字幕并生成带可点击时间戳的中文总结。
              </p>
            </div>
          )
        )}
      </div>
    </div>
  );
};
