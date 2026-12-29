import React from 'react';
import { Loader2, X } from 'lucide-react';
import type { SttEngine, SttJobLifecycleStatus } from '../../shared/types';

export interface SttProgressBannerProps {
  status: SttJobLifecycleStatus;
  progress: number;
  message: string | null;
  chunkCurrent?: number | null;
  chunkTotal?: number | null;
  concurrency?: number | null;
  elapsedSec: number;
  engineLabel: string;
  engine: SttEngine;
  onCancel: () => void;
}

export const STT_STAGE_LABELS: Record<SttJobLifecycleStatus, string> = {
  submitting: '提交中',
  queued: '排队中',
  resolving: '解析地址',
  downloading: '下载音频',
  converting: '格式转换',
  transcribing: '语音转写',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function formatSttElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}

export const SttProgressBanner: React.FC<SttProgressBannerProps> = ({
  status,
  progress,
  message,
  chunkCurrent,
  chunkTotal,
  concurrency,
  elapsedSec,
  engineLabel,
  engine,
  onCancel,
}) => {
  const clampedPct = Math.max(2, Math.min(100, Math.round(progress)));
  const stageLabel = STT_STAGE_LABELS[status] ?? '处理中';
  const showChunks = Boolean(
    chunkTotal && chunkTotal > 1 && chunkCurrent !== null && chunkCurrent !== undefined
  );
  const chunkBadgeText =
    concurrency && concurrency > 1
      ? `已完成 ${chunkCurrent}/${chunkTotal} 段 · ${concurrency}并发`
      : chunkCurrent && chunkCurrent > 0
        ? `第 ${chunkCurrent}/${chunkTotal} 段`
        : '';

  return (
    <div
      role="status"
      aria-live="polite"
      className="vs-liquid-strip shrink-0 px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-600 dark:text-brand-400" />
          <span
            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
              engine === 'cloud'
                ? 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200'
            }`}
          >
            {engineLabel}
          </span>
          <span className="shrink-0 rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-medium text-brand-700 ring-1 ring-inset ring-brand-200/80 dark:bg-slate-800/90 dark:text-brand-200 dark:ring-brand-500/30">
            {stageLabel}
          </span>
          {showChunks && chunkBadgeText && (
            <span className="shrink-0 rounded bg-brand-600/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-brand-700 dark:bg-brand-400/15 dark:text-brand-200">
              {chunkBadgeText}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
            {formatSttElapsed(elapsedSec)}
          </span>
          <span className="font-mono text-[11.5px] font-bold text-brand-700 dark:text-brand-300">
            {clampedPct}%
          </span>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200/90 bg-white/90 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
            title="取消当前语音转文字"
          >
            <X className="h-3 w-3" />
            <span>取消</span>
          </button>
        </div>
      </div>

      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-brand-200/70 dark:bg-slate-800">
        <div
          className="vs-progress-animated h-full rounded-full bg-gradient-to-r from-brand-600 via-violet-500 to-brand-600 transition-all duration-300 ease-out"
          style={{ width: `${clampedPct}%` }}
        />
      </div>

      <p
        className="mt-1.5 truncate text-[11.5px] font-medium text-slate-700 dark:text-slate-200"
        title={message || undefined}
      >
        {message || '正在执行语音转文字…'}
      </p>
    </div>
  );
};
