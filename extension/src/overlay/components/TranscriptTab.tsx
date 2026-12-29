import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Crosshair,
  FileText,
  Loader2,
  Mic,
  RefreshCw,
  Search,
} from 'lucide-react';
import { scrollChildIntoContainer } from '../../shared/scrollControl';
import { formatTimestamp } from '../../shared/timestamps';
import {
  formatTranscriptPlainText,
  type TranscriptQualityAssessment,
} from '../../shared/transcript';
import {
  getSttEngineDisplayLabel,
  type SttJobSnapshot,
  type SttSettings,
  type SubtitleTrack,
  type TranscriptData,
} from '../../shared/types';
import { SttProgressBanner } from './SttProgressBanner';

interface TranscriptTabProps {
  transcript: TranscriptData | null;
  transcriptQuality?: TranscriptQualityAssessment | null;
  loading: boolean;
  hint: string | null;
  error: string | null;
  currentTime: number;
  sttRunning: boolean;
  sttJob: SttJobSnapshot | null;
  sttSettings: SttSettings;
  onRefreshPlatform: () => void;
  onSelectTrack: (track: SubtitleTrack) => void;
  onRunStt: (force: boolean) => void;
  onCancelStt: () => void;
  onSeek: (seconds: number) => void;
}

export const TranscriptTab: React.FC<TranscriptTabProps> = ({
  transcript,
  transcriptQuality,
  loading,
  hint,
  error,
  currentTime,
  sttRunning,
  sttJob,
  sttSettings,
  onRefreshPlatform,
  onSelectTrack,
  onRunStt,
  onCancelStt,
  onSeek,
}) => {
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  const segments = transcript?.segments ?? [];

  const activeIndex = useMemo(() => {
    if (segments.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].start <= currentTime + 0.35) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [segments, currentTime]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return segments.map((seg, idx) => ({ seg, idx }));
    }
    return segments
      .map((seg, idx) => ({ seg, idx }))
      .filter(
        ({ seg }) =>
          seg.text.toLowerCase().includes(q) || formatTimestamp(seg.start).includes(q)
      );
  }, [segments, query]);

  useEffect(() => {
    if (autoFollow && !query && listContainerRef.current && activeItemRef.current) {
      scrollChildIntoContainer(listContainerRef.current, activeItemRef.current, {
        behavior: 'smooth',
        paddingPx: 8,
      });
    }
  }, [activeIndex, autoFollow, query]);

  const handleCopyAll = async () => {
    if (segments.length === 0) return;
    try {
      await navigator.clipboard.writeText(formatTranscriptPlainText(segments));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Live STT banner mirrored on Subtitle tab */}
      {sttRunning && sttJob && (
        <SttProgressBanner
          status={sttJob.status}
          progress={sttJob.progress}
          message={sttJob.message}
          chunkCurrent={sttJob.chunkCurrent}
          chunkTotal={sttJob.chunkTotal}
          concurrency={sttJob.concurrency}
          elapsedSec={sttJob.elapsedSec}
          engine={sttJob.engine}
          engineLabel={getSttEngineDisplayLabel(sttSettings, sttJob.engine)}
          onCancel={onCancelStt}
        />
      )}

      {/* Toolbar (Liquid Glass) */}
      <div className="vs-liquid-strip shrink-0 space-y-2 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            {transcript ? (
              <span className="inline-flex items-center rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700 ring-1 ring-inset ring-brand-200 dark:bg-brand-500/15 dark:text-brand-200 dark:ring-brand-500/30">
                {transcript.sourceLabel}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                未加载字幕
              </span>
            )}
            {segments.length > 0 && (
              <span className="text-[11px] text-slate-400">{segments.length} 行</span>
            )}
            {transcript &&
              transcriptQuality &&
              transcriptQuality.status !== 'ok' &&
              !sttRunning && (
                <button
                  type="button"
                  onClick={() => onRunStt(true)}
                  title={`${transcriptQuality.reason} — 点击改用语音转文字 (STT) 提取完整字幕`}
                  className="inline-flex items-center gap-1 rounded-full border border-amber-300/80 bg-amber-50/90 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25"
                >
                  <span>⚠️ 字幕疑似不全 · 改用 STT</span>
                </button>
              )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setAutoFollow((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                autoFollow
                  ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/20 dark:text-brand-200'
                  : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title="自动跟随视频播放进度"
            >
              <Crosshair className="h-3 w-3" />
              <span>跟随</span>
            </button>
            <button
              type="button"
              onClick={onRefreshPlatform}
              disabled={loading || sttRunning}
              className="rounded-md p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              title="重新拉取平台字幕"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleCopyAll}
              disabled={segments.length === 0}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? '已复制' : '复制全文'}</span>
            </button>
          </div>
        </div>

        {/* Track selector if multiple platform tracks exist */}
        {transcript?.tracks && transcript.tracks.length > 1 && (
          <div className="flex items-center gap-2">
            <label className="shrink-0 text-[11.5px] text-slate-500 dark:text-slate-400">字幕轨</label>
            <select
              value={transcript.activeTrackId ?? ''}
              onChange={(e) => {
                const found = transcript.tracks?.find((t) => t.id === e.target.value);
                if (found) onSelectTrack(found);
              }}
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[12px] text-slate-700 outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {transcript.tracks.map((track) => (
                <option key={track.id} value={track.id}>
                  {track.label} ({track.languageCode})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Search & STT action */}
        <div className="flex items-center gap-1.5">
          <div className="vs-liquid-input relative flex-1 rounded-full">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索字幕关键词或时间..."
              className="w-full rounded-full bg-transparent py-1.5 pl-8 pr-3 text-[12px] text-slate-800 outline-none placeholder:text-slate-500/70 dark:text-slate-100"
            />
          </div>
          <button
            type="button"
            onClick={() => onRunStt(Boolean(transcript))}
            disabled={sttRunning}
            className="vs-user-bubble inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-medium text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
            title="调用本地 mlx-whisper 或云端 STT 重新识别音频"
          >
            {sttRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Mic className="h-3.5 w-3.5" />
            )}
            <span>STT 提取</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div
        ref={listContainerRef}
        className="vs-scroll min-h-0 flex-1 overflow-y-auto px-2.5 py-2"
      >
        {error && (
          <div className="mb-2.5 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {hint && segments.length === 0 && !loading && (
          <div className="mb-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[12px] leading-relaxed text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <p>{hint}</p>
            <button
              type="button"
              onClick={() => onRunStt(false)}
              disabled={sttRunning}
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              <Mic className="h-3.5 w-3.5" />
              <span>使用语音转文字 (STT) 提取字幕</span>
            </button>
          </div>
        )}

        {loading && segments.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin text-brand-500" />
            <p className="mt-2 text-[12.5px]">正在读取平台字幕...</p>
          </div>
        )}

        {!loading && segments.length === 0 && !hint && !sttRunning && (
          <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400">
            <FileText className="h-7 w-7 opacity-60" />
            <p className="mt-2 text-[12.5px]">暂无字幕内容</p>
          </div>
        )}

        {filtered.length > 0 && (
          <div className="space-y-1">
            {filtered.map(({ seg, idx }) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={`${seg.start}-${idx}`}
                  ref={isActive ? activeItemRef : undefined}
                  type="button"
                  onClick={() => onSeek(seg.start)}
                  className={`group flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                    isActive
                      ? 'vs-liquid-card'
                      : 'hover:bg-white/60 dark:hover:bg-white/10'
                  }`}
                >
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                      isActive
                        ? 'bg-brand-600 text-white'
                        : 'bg-slate-200/70 text-slate-600 group-hover:bg-brand-100 group-hover:text-brand-700 dark:bg-slate-800 dark:text-slate-400 dark:group-hover:bg-brand-500/20 dark:group-hover:text-brand-200'
                    }`}
                  >
                    {formatTimestamp(seg.start)}
                  </span>
                  <span
                    className={`flex-1 text-[12.5px] leading-relaxed ${
                      isActive
                        ? 'font-medium text-slate-900 dark:text-white'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {seg.text}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {segments.length > 0 && filtered.length === 0 && (
          <p className="py-8 text-center text-[12.5px] text-slate-400">
            未找到匹配「{query}」的字幕
          </p>
        )}
      </div>
    </div>
  );
};
