import React, { useEffect, useRef, useState } from 'react';
import { Cat, ChevronDown, ExternalLink, Loader2, Sparkles, X } from 'lucide-react';
import type { CardDisplayMode } from '../../shared/bilibiliAnchor';
import {
  clampCardGeometry,
  clampDockLauncherTop,
  computeDraggedPosition,
  computeResizedGeometry,
  type ResizeEdge,
} from '../../shared/floatingCard';
import { getInlineExpandedCardStyle } from '../../shared/scrollControl';
import type { FloatingCardGeometry } from '../../shared/types';

export type OverlaySurfaceTone = 'neutral' | 'eyecare-green' | 'eyecare-cream';

interface FloatingCardShellProps {
  mode: CardDisplayMode;
  open: boolean;
  isDark: boolean;
  surfaceTone: OverlaySurfaceTone;
  disableBlur?: boolean;
  geometry: FloatingCardGeometry;
  dockLauncherTop: number;
  toastMessage: string | null;
  backgroundActivityLabel: string | null;
  inlineStatusLabel?: string | null;
  suppressCollapsedDock?: boolean;
  companionEnabled?: boolean;
  onToggleCompanion?: () => void;
  companionOverlay?: React.ReactNode;
  onOpen: () => void;
  onPopOutFloating?: () => void;
  onGeometryChange: (next: FloatingCardGeometry, persist: boolean) => void;
  onDockLauncherTopChange: (top: number, persist: boolean) => void;
  header: React.ReactNode;
  children: React.ReactNode;
}

export const FloatingCardShell: React.FC<FloatingCardShellProps> = ({
  mode,
  open,
  isDark,
  surfaceTone,
  disableBlur = false,
  geometry,
  dockLauncherTop,
  toastMessage,
  backgroundActivityLabel,
  inlineStatusLabel,
  suppressCollapsedDock = false,
  companionEnabled = false,
  onToggleCompanion,
  companionOverlay,
  onOpen,
  onPopOutFloating,
  onGeometryChange,
  onDockLauncherTopChange,
  header,
  children,
}) => {
  const [launcherHidden, setLauncherHidden] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [dockDragging, setDockDragging] = useState(false);

  const floatingCardRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origGeom: FloatingCardGeometry;
    latestGeom: FloatingCardGeometry;
  } | null>(null);

  const resizeStateRef = useRef<{
    pointerId: number;
    edge: ResizeEdge;
    startX: number;
    startY: number;
    origGeom: FloatingCardGeometry;
    latestGeom: FloatingCardGeometry;
  } | null>(null);

  const dockDragRef = useRef<{
    pointerId: number;
    startY: number;
    origTop: number;
    latestTop: number;
    moved: boolean;
  } | null>(null);

  // Re-clamp floating card & dock launcher smoothly on browser window resize
  useEffect(() => {
    if (mode !== 'floating') return;
    const onResize = () => {
      const clamped = clampCardGeometry(geometry, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (
        clamped.x !== geometry.x ||
        clamped.y !== geometry.y ||
        clamped.width !== geometry.width ||
        clamped.height !== geometry.height
      ) {
        onGeometryChange(clamped, false);
      }

      const clampedDockTop = clampDockLauncherTop(dockLauncherTop, window.innerHeight);
      if (clampedDockTop !== dockLauncherTop) {
        onDockLauncherTopChange(clampedDockTop, false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [mode, geometry, dockLauncherTop, onGeometryChange, onDockLauncherTopChange]);

  // If user opens via toolbar icon after hiding launcher, make launcher visible again when later minimized
  useEffect(() => {
    if (open && launcherHidden) {
      setLauncherHidden(false);
    }
  }, [open, launcherHidden]);

  // GPU-promoted floating card drag: translate3d on DOM ref during pointermove (0 React re-renders!)
  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'floating' || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a, [data-no-drag="true"]')) {
      return;
    }

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origGeom: geometry,
      latestGeom: geometry,
    };
    if (floatingCardRef.current) {
      floatingCardRef.current.style.willChange = 'transform';
    }
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const next = computeDraggedPosition(
      st.origGeom,
      e.clientX - st.startX,
      e.clientY - st.startY,
      st.origGeom,
      { width: window.innerWidth, height: window.innerHeight }
    );
    st.latestGeom = next;
    const dx = next.x - st.origGeom.x;
    const dy = next.y - st.origGeom.y;
    if (floatingCardRef.current) {
      floatingCardRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const finalGeom = st.latestGeom;
    dragStateRef.current = null;
    if (floatingCardRef.current) {
      floatingCardRef.current.style.transform = '';
      floatingCardRef.current.style.willChange = '';
    }
    setDragging(false);
    onGeometryChange(finalGeom, true);
  };

  const startResize = (edge: ResizeEdge) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'floating' || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizing(true);
    resizeStateRef.current = {
      pointerId: e.pointerId,
      edge,
      startX: e.clientX,
      startY: e.clientY,
      origGeom: geometry,
      latestGeom: geometry,
    };
  };

  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const next = computeResizedGeometry(
      st.origGeom,
      e.clientX - st.startX,
      e.clientY - st.startY,
      st.edge,
      { width: window.innerWidth, height: window.innerHeight }
    );
    st.latestGeom = next;
    onGeometryChange(next, false);
  };

  const handleResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    resizeStateRef.current = null;
    setResizing(false);
    onGeometryChange(st.latestGeom, true);
  };

  // GPU-promoted dock launcher vertical drag
  const handleDockPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dockDragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      origTop: dockLauncherTop,
      latestTop: dockLauncherTop,
      moved: false,
    };
  };

  const handleDockPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const st = dockDragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const dy = e.clientY - st.startY;
    if (!st.moved && Math.abs(dy) >= 5) {
      st.moved = true;
      setDockDragging(true);
      if (dockRef.current) {
        dockRef.current.style.willChange = 'transform';
      }
    }
    if (st.moved) {
      const nextTop = clampDockLauncherTop(st.origTop + dy, window.innerHeight);
      st.latestTop = nextTop;
      if (dockRef.current) {
        dockRef.current.style.transform = `translate3d(0, ${nextTop - st.origTop}px, 0)`;
      }
    }
  };

  const handleDockPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const st = dockDragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const wasDrag = st.moved;
    const finalTop = st.latestTop;
    dockDragRef.current = null;
    if (dockRef.current) {
      dockRef.current.style.transform = '';
      dockRef.current.style.willChange = '';
    }
    setDockDragging(false);

    if (wasDrag) {
      onDockLauncherTopChange(finalTop, true);
    } else {
      onOpen();
    }
  };

  const isInline = mode === 'inline';

  return (
    <div
      className={`vs-app-root ${isDark ? 'dark' : ''}`}
      data-vs-surface={surfaceTone}
      data-vs-blur={disableBlur ? 'off' : 'on'}
      data-vs-mode={mode}
    >
      {/* Non-intrusive Liquid Glass toast (viewport-fixed in both inline and floating modes) */}
      {toastMessage && (
        <div
          role="status"
          style={{
            position: 'fixed',
            right: open && !isInline ? '24px' : '20px',
            bottom: '22px',
            zIndex: 2147483645,
          }}
          className="vs-liquid-popover pointer-events-none max-w-[290px] rounded-2xl px-3.5 py-2 text-[12px] font-medium text-slate-800 dark:text-slate-100"
        >
          {toastMessage}
        </div>
      )}

      {/* Bilibili Inline Collapsed Card (Default above Danmaku list) */}
      {isInline && !open && (
        <div
          role="button"
          tabIndex={0}
          onClick={onOpen}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpen();
            }
          }}
          className="vs-inline-collapsed group flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-slate-900 dark:text-slate-100"
          title="点击纵向展开 VideoSider AI 视频助手"
          aria-expanded="false"
          aria-label="展开 VideoSider AI 视频助手"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="vs-emblem-badge flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-white">
              {backgroundActivityLabel ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[13.5px] font-bold tracking-tight text-slate-900 dark:text-white">
                  VideoSider
                </span>
                <span
                  className={`inline-flex max-w-[136px] items-center truncate rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    backgroundActivityLabel
                      ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300'
                      : 'bg-black/[0.05] text-slate-600 dark:bg-white/10 dark:text-slate-300'
                  }`}
                >
                  {backgroundActivityLabel || inlineStatusLabel || 'AI 总结与对话'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onToggleCompanion && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCompanion();
                }}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium transition ${
                  companionEnabled
                    ? 'border border-pink-400/60 bg-pink-500/15 text-pink-700 dark:border-pink-400/40 dark:bg-pink-500/20 dark:text-pink-200'
                    : 'vs-liquid-pill text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white'
                }`}
                title={companionEnabled ? '关闭 Live2D 陪看伴侣' : '开启 Live2D 陪看伴侣'}
                aria-label="切换陪看伴侣"
                aria-pressed={companionEnabled}
              >
                <Cat className="h-3 w-3 shrink-0" />
                <span>陪看</span>
              </button>
            )}
            {onPopOutFloating && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPopOutFloating();
                }}
                className="vs-liquid-pill inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
                title="弹出为可拖拽悬浮窗"
                aria-label="弹出浮窗"
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span>浮窗</span>
              </button>
            )}
            <span className="vs-liquid-pill inline-flex items-center gap-0.5 rounded-full px-2 py-1 text-[11px] font-semibold text-emerald-700 transition group-hover:brightness-95 dark:text-emerald-300">
              <span>展开</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform duration-200 group-hover:translate-y-0.5" />
            </span>
          </div>
        </div>
      )}

      {/* Floating Mode Sider-Style Right-Edge Dock Launcher Pill (Collapsed State) */}
      {!isInline && !open && !launcherHidden && !suppressCollapsedDock && (
        <div
          ref={dockRef}
          style={{
            position: 'fixed',
            right: '0px',
            top: `${dockLauncherTop}px`,
            zIndex: 2147483640,
          }}
          className={`group flex items-center ${dockDragging ? 'select-none' : ''}`}
        >
          {/* Hover-reveal subtle dismiss button */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLauncherHidden(true);
            }}
            className="vs-liquid-popover mr-1.5 flex h-6 w-6 items-center justify-center rounded-full text-slate-500 opacity-0 transition duration-200 hover:scale-105 hover:text-slate-800 group-hover:opacity-100 dark:text-slate-300 dark:hover:text-white"
            title="本次浏览隐藏右侧停靠按钮（点击浏览器插件图标可随时重新打开）"
            aria-label="隐藏快捷按钮"
          >
            <X className="h-3.5 w-3.5" />
          </button>

          {/* Right-edge docked Apple Liquid Glass tab */}
          <button
            type="button"
            onPointerDown={handleDockPointerDown}
            onPointerMove={handleDockPointerMove}
            onPointerUp={handleDockPointerUp}
            onPointerCancel={handleDockPointerUp}
            className={`vs-liquid-dock flex items-center gap-2 py-2.5 pl-2.5 pr-3 text-[12.5px] font-semibold text-slate-800 transition-all duration-200 ease-out dark:text-slate-100 ${
              dockDragging ? 'cursor-grabbing' : 'cursor-pointer hover:pr-4'
            }`}
            title="点击展开 VideoSider 液态玻璃助手（可上下拖动调整停靠高度）"
            aria-label="展开 VideoSider AI 视频助手"
          >
            <span className="vs-emblem-badge flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-white">
              {backgroundActivityLabel ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
            </span>

            <span
              className={`overflow-hidden whitespace-nowrap transition-all duration-200 ease-out ${
                backgroundActivityLabel
                  ? 'max-w-[110px] opacity-100'
                  : 'max-w-0 opacity-0 group-hover:max-w-[92px] group-hover:opacity-100'
              }`}
            >
              {backgroundActivityLabel || 'VideoSider'}
            </span>
          </button>
        </div>
      )}

      {/* Expanded Card — Unified React Slot for Inline & Floating so toggling modes NEVER unmounts children! */}
      {open && (
        <div
          ref={floatingCardRef}
          role={isInline ? 'region' : 'dialog'}
          aria-label="VideoSider AI 视频助手"
          style={
            isInline
              ? getInlineExpandedCardStyle()
              : {
                  position: 'fixed',
                  left: `${geometry.x}px`,
                  top: `${geometry.y}px`,
                  width: `${geometry.width}px`,
                  height: `${geometry.height}px`,
                  zIndex: 2147483640,
                }
          }
          className={`${
            isInline ? 'vs-inline-shell vs-inline-expanded-anim' : 'vs-liquid-shell'
          } flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 ${
            dragging || resizing ? 'select-none' : ''
          }`}
        >
          {/* Header Bar (Draggable in Floating Mode) */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            className={`shrink-0 ${
              isInline ? '' : dragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            {header}
          </div>

          {/* Card Content (preserved intact across inline <-> floating switches) */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>

          {/* Resize handles (Floating Mode only) */}
          {!isInline && (
            <>
              <div
                onPointerDown={startResize('left')}
                onPointerMove={handleResizeMove}
                onPointerUp={handleResizeUp}
                onPointerCancel={handleResizeUp}
                title="拖拽左边缘调整宽度"
                className="absolute bottom-4 left-0 top-12 w-1.5 cursor-ew-resize"
              />
              <div
                onPointerDown={startResize('bottom')}
                onPointerMove={handleResizeMove}
                onPointerUp={handleResizeUp}
                onPointerCancel={handleResizeUp}
                title="拖拽底边缘调整高度"
                className="absolute bottom-0 left-4 right-4 h-1.5 cursor-ns-resize"
              />
              <div
                onPointerDown={startResize('bottom-left')}
                onPointerMove={handleResizeMove}
                onPointerUp={handleResizeUp}
                onPointerCancel={handleResizeUp}
                title="拖拽调整卡片大小"
                className="absolute bottom-0 left-0 h-4 w-4 cursor-nesw-resize"
              />
              <div
                onPointerDown={startResize('bottom-right')}
                onPointerMove={handleResizeMove}
                onPointerUp={handleResizeUp}
                onPointerCancel={handleResizeUp}
                title="拖拽调整卡片大小"
                className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize"
              />
            </>
          )}
        </div>
      )}

      {/* Draggable Live2D Watch-Together Companion (persists across collapsed/expanded & inline/floating) */}
      {companionOverlay}
    </div>
  );
};
