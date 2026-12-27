import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  Loader2,
  Maximize2,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { CompanionCue } from '../../shared/companionPlanner';
import {
  clampCompanionPosition,
  COMPANION_SIZE_DIMENSIONS,
  getDefaultCompanionPosition,
  getNextCompanionSize,
  type CompanionPosition,
  type CompanionSize,
  type Live2DCompanionSettings,
  type NekoExpression,
} from '../../shared/live2dSettings';
import { NekoEngine, type IdleAttentionPose } from '../live2d/nekoEngine';

export interface Live2DCompanionHandle {
  setExpression: (expr: NekoExpression) => void;
  setIdlePose: (pose: IdleAttentionPose | null) => void;
  setLipSyncLevel: (level: number) => void;
  setSimulatedSpeaking: (active: boolean) => void;
  triggerHeadpat: () => void;
}

interface Live2DCompanionProps {
  settings: Live2DCompanionSettings;
  activeCue: CompanionCue | null;
  isSpeaking: boolean;
  loadingScript: boolean;
  cueCount: number;
  statusNote?: string | null;
  onUpdatePosition: (pos: CompanionPosition) => void;
  onToggleMute: () => void;
  onSpeakNow: () => void;
  onCycleSize: (next: CompanionSize) => void;
  onHide: () => void;
  onDismissCue: () => void;
}

const HEADPAT_LINES = [
  '摸头好舒服喵，星光能量充满啦！',
  '呼噜呼噜～再陪你继续看下去喵！',
  '猫耳都被你摸动啦，专心看视频吧～',
];

export const Live2DCompanion = forwardRef<Live2DCompanionHandle, Live2DCompanionProps>(
  function Live2DCompanion(
    {
      settings,
      activeCue,
      isSpeaking,
      loadingScript,
      cueCount,
      statusNote,
      onUpdatePosition,
      onToggleMute,
      onSpeakNow,
      onCycleSize,
      onHide,
      onDismissCue,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const engineRef = useRef<NekoEngine | null>(null);

    const [ready, setReady] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [dragging, setDragging] = useState(false);
    const [headpatNote, setHeadpatNote] = useState<string | null>(null);
    const headpatTimerRef = useRef<number | null>(null);

    const [viewport, setViewport] = useState(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));

    const dims = COMPANION_SIZE_DIMENSIONS[settings.size];
    const resolvedPos = settings.position
      ? clampCompanionPosition(settings.position, settings.size, viewport)
      : getDefaultCompanionPosition(settings.size, viewport);

    const dragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      startTime: number;
      origPos: CompanionPosition;
      latestPos: CompanionPosition;
      moved: boolean;
    } | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        setExpression: (expr) => engineRef.current?.setExpression(expr),
        setIdlePose: (pose) => engineRef.current?.setIdlePose(pose),
        setLipSyncLevel: (level) => engineRef.current?.setLipSyncLevel(level),
        setSimulatedSpeaking: (active) => engineRef.current?.setSimulatedSpeaking(active),
        triggerHeadpat: () => engineRef.current?.triggerHeadpat(),
      }),
      []
    );

    // Mount WebGL2 Live2D engine once when component mounts; clean up all GPU resources on unmount
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      let engine: NekoEngine | null = null;
      try {
        const assetBaseUrl = chrome.runtime.getURL('live2d/gemini-neko');
        engine = new NekoEngine(canvas, {
          assetBaseUrl,
          fxCanvas: fxCanvasRef.current,
          onReady: () => {
            setReady(true);
            setLoadError(null);
          },
          onError: (err) => {
            setLoadError(err.message || 'Live2D 资源加载失败');
          },
        });
        engineRef.current = engine;
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : '浏览器不支持 WebGL2');
      }

      return () => {
        if (headpatTimerRef.current !== null) {
          window.clearTimeout(headpatTimerRef.current);
          headpatTimerRef.current = null;
        }
        engine?.destroy();
        engineRef.current = null;
      };
    }, []);

    // Keep canvas resolution crisp whenever size S/M/L changes
    useEffect(() => {
      engineRef.current?.resize();
    }, [dims.width, dims.height]);

    // Re-clamp on browser resize
    useEffect(() => {
      const onResize = () => {
        setViewport({ width: window.innerWidth, height: window.innerHeight });
      };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }, []);

    const triggerHeadpatInteraction = () => {
      engineRef.current?.triggerHeadpat();
      if (!activeCue) {
        const line = HEADPAT_LINES[Math.floor(Math.random() * HEADPAT_LINES.length)];
        setHeadpatNote(line);
        if (headpatTimerRef.current !== null) {
          window.clearTimeout(headpatTimerRef.current);
        }
        headpatTimerRef.current = window.setTimeout(() => {
          setHeadpatNote(null);
          headpatTimerRef.current = null;
        }, 2500);
      }
    };

    // GPU-promoted drag (translate3d on DOM ref during pointermove, zero React re-renders!)
    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, [data-companion-control="true"]')) return;

      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        origPos: resolvedPos,
        latestPos: resolvedPos,
        moved: false,
      };
      if (containerRef.current) {
        containerRef.current.style.willChange = 'transform';
      }
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      if (!st.moved && Math.hypot(dx, dy) >= 6) {
        st.moved = true;
        setDragging(true);
      }
      if (!st.moved) return;
      const next = clampCompanionPosition(
        { x: st.origPos.x + dx, y: st.origPos.y + dy },
        settings.size,
        viewport
      );
      st.latestPos = next;
      if (containerRef.current) {
        containerRef.current.style.transform = `translate3d(${next.x - st.origPos.x}px, ${next.y - st.origPos.y}px, 0)`;
      }
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      const elapsed = performance.now() - st.startTime;
      const moved = st.moved;
      const finalPos = st.latestPos;
      dragRef.current = null;
      if (containerRef.current) {
        containerRef.current.style.transform = '';
        containerRef.current.style.willChange = '';
      }
      setDragging(false);

      if (moved) {
        onUpdatePosition(finalPos);
      } else if (elapsed < 320) {
        // Short click on head / upper half triggers cute head-pat reaction + sparkle burst
        const rect = e.currentTarget.getBoundingClientRect();
        const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.3;
        if (relY <= 0.68) {
          triggerHeadpatInteraction();
        }
      }
    };

    const showBubbleBelow = resolvedPos.y < 130;
    const alignBubbleRight = resolvedPos.x + dims.width * 0.5 > viewport.width * 0.45;
    const displayText = activeCue?.text ?? headpatNote ?? statusNote ?? null;
    const displayBasis = activeCue?.basis ?? (headpatNote ? '摸头互动' : loadingScript ? '生成台词' : null);

    return (
      <div
        ref={containerRef}
        style={{
          position: 'fixed',
          left: `${resolvedPos.x}px`,
          top: `${resolvedPos.y}px`,
          width: `${dims.width}px`,
          height: `${dims.height}px`,
          zIndex: 2147483638,
        }}
        className={`group select-none ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        title="拖拽移动陪看伴侣，轻点头部可以摸头互动"
        aria-label="Live2D AI 陪看伴侣"
      >
        {/* Apple Liquid Glass Speech Bubble */}
        {(displayText || loadingScript) && (
          <div
            data-companion-control="true"
            style={{
              position: 'absolute',
              ...(showBubbleBelow ? { top: `${dims.height - 6}px` } : { bottom: `${dims.height - 14}px` }),
              ...(alignBubbleRight ? { right: '0px' } : { left: '0px' }),
              width: '236px',
            }}
            className="vs-liquid-popover vs-bubble-in pointer-events-auto rounded-2xl px-3 py-2 text-[12px] leading-relaxed text-slate-800 dark:text-slate-100"
          >
            <div className="mb-1 flex items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                {loadingScript && !activeCue ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-pink-500" />
                ) : isSpeaking && activeCue ? (
                  <span className="inline-flex h-3 items-end gap-[2px]" aria-hidden="true">
                    <span className="vs-speak-bar h-2 w-[2.5px] rounded-full bg-pink-500" />
                    <span className="vs-speak-bar vs-speak-bar-2 h-3 w-[2.5px] rounded-full bg-violet-500" />
                    <span className="vs-speak-bar vs-speak-bar-3 h-2 w-[2.5px] rounded-full bg-sky-500" />
                  </span>
                ) : (
                  <Sparkles className="h-3 w-3 shrink-0 text-pink-500" />
                )}
                <span className="truncate text-[10px] font-semibold text-pink-600 dark:text-pink-300">
                  {displayBasis || '星光猫娘'}
                </span>
                {settings.muted && activeCue && (
                  <span className="rounded-full bg-black/5 px-1.5 py-0 text-[9.5px] text-slate-500 dark:bg-white/10 dark:text-slate-300">
                    静音
                  </span>
                )}
              </div>
              {activeCue && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDismissCue();
                  }}
                  className="rounded-full p-0.5 text-slate-400 transition hover:bg-black/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
                  title="收起气泡"
                  aria-label="收起气泡"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <p className="break-words text-[12px] font-medium">
              {displayText || '正在抓取弹幕与亮点，准备陪你吐槽喵…'}
            </p>
          </div>
        )}

        {/* Transparent WebGL2 Character Canvas */}
        <canvas
          ref={canvasRef}
          className="pointer-events-none block h-full w-full"
          style={{ width: '100%', height: '100%' }}
        />

        {/* 2D Head-Pat Sparkle Particle Overlay */}
        <canvas
          ref={fxCanvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
        />

        {/* Loading or WebGL Error Pill */}
        {(!ready || loadError) && (
          <div
            data-companion-control="true"
            className="vs-liquid-popover pointer-events-auto absolute inset-x-2 top-1/2 flex -translate-y-1/2 items-center justify-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200"
          >
            {loadError ? (
              <span className="truncate text-rose-600 dark:text-rose-300" title={loadError}>
                {loadError}
              </span>
            ) : (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-pink-500" />
                <span>唤醒猫娘中…</span>
              </>
            )}
          </div>
        )}

        {/* Subtle Hover Mini-Toolbar */}
        <div
          data-companion-control="true"
          className={`vs-liquid-popover pointer-events-auto absolute bottom-1 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full px-1.5 py-1 transition-all duration-150 ${
            loadingScript
              ? 'opacity-100'
              : 'translate-y-1 opacity-0 group-hover:translate-y-0 group-hover:opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMute();
            }}
            className={`flex h-6 w-6 items-center justify-center rounded-full transition ${
              settings.muted
                ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                : 'text-slate-700 hover:bg-black/5 dark:text-slate-200 dark:hover:bg-white/10'
            }`}
            title={settings.muted ? '取消静音' : '静音陪看语音'}
            aria-label={settings.muted ? '取消静音' : '静音'}
          >
            {settings.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSpeakNow();
            }}
            disabled={loadingScript}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10.5px] font-semibold text-pink-700 transition hover:bg-pink-500/15 disabled:opacity-50 dark:text-pink-300"
            title={cueCount > 0 ? `立刻吐槽（当前脚本 ${cueCount} 条）` : '立刻生成一句即时吐槽'}
            aria-label="立刻吐槽"
          >
            {loadingScript ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            <span>吐槽</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCycleSize(getNextCompanionSize(settings.size));
            }}
            className="inline-flex h-6 items-center gap-0.5 rounded-full px-1.5 text-[10.5px] font-medium text-slate-700 transition hover:bg-black/5 dark:text-slate-200 dark:hover:bg-white/10"
            title="切换伴侣尺寸（小 / 中 / 大）"
            aria-label="切换尺寸"
          >
            <Maximize2 className="h-2.5 w-2.5" />
            <span>{dims.label}</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onHide();
            }}
            className="flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-300"
            title="隐藏 Live2D 陪看伴侣"
            aria-label="隐藏伴侣"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }
);
