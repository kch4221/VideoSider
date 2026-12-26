import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import {
  clampCardGeometry,
  computeDraggedPosition,
  computeResizedGeometry,
  type ResizeEdge,
} from '../../shared/floatingCard';
import type { FloatingCardGeometry } from '../../shared/types';

interface FloatingCardShellProps {
  open: boolean;
  isDark: boolean;
  geometry: FloatingCardGeometry;
  toastMessage: string | null;
  backgroundActivityLabel: string | null;
  onOpen: () => void;
  onGeometryChange: (next: FloatingCardGeometry, persist: boolean) => void;
  header: React.ReactNode;
  children: React.ReactNode;
}

export const FloatingCardShell: React.FC<FloatingCardShellProps> = ({
  open,
  isDark,
  geometry,
  toastMessage,
  backgroundActivityLabel,
  onOpen,
  onGeometryChange,
  header,
  children,
}) => {
  const [launcherHidden, setLauncherHidden] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);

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

  // Re-clamp geometry smoothly on browser window resize so card never goes off-screen
  useEffect(() => {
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
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [geometry, onGeometryChange]);

  // If user opens via toolbar icon after hiding launcher, make launcher visible again when later minimized
  useEffect(() => {
    if (open && launcherHidden) {
      setLauncherHidden(false);
    }
  }, [open, launcherHidden]);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Do not start drag when clicking interactive controls inside header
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
    onGeometryChange(next, false);
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    dragStateRef.current = null;
    setDragging(false);
    onGeometryChange(st.latestGeom, true);
  };

  const startResize = (edge: ResizeEdge) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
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

  const stopWheelLeak = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
  };

  return (
    <div className={`vs-app-root ${isDark ? 'dark' : ''}`}>
      {/* Non-intrusive toast (e.g., seek feedback) */}
      {toastMessage && (
        <div
          role="status"
          style={{
            position: 'fixed',
            right: '20px',
            bottom: open ? '20px' : '142px',
            zIndex: 2147483645,
          }}
          className="pointer-events-none max-w-[280px] rounded-xl border border-slate-700/60 bg-slate-900/95 px-3 py-2 text-[12px] font-medium text-slate-50 shadow-xl backdrop-blur"
        >
          {toastMessage}
        </div>
      )}

      {/* Collapsed floating launcher pill */}
      {!open && !launcherHidden && (
        <div
          style={{
            position: 'fixed',
            right: '18px',
            bottom: '90px',
            zIndex: 2147483640,
          }}
          className="group flex items-center gap-1.5"
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLauncherHidden(true);
            }}
            className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-slate-200 opacity-0 shadow transition hover:bg-slate-900 group-hover:opacity-100"
            title="本次浏览隐藏快捷按钮（点击浏览器右上角插件图标可随时打开）"
            aria-label="隐藏快捷按钮"
          >
            <X className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onOpen}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-white/25 bg-gradient-to-r from-brand-600 to-violet-600 px-3.5 text-[13px] font-semibold text-white shadow-lg shadow-brand-600/35 transition hover:-translate-y-0.5 hover:shadow-xl hover:brightness-105 active:translate-y-0"
            title="展开 VideoSider AI 悬浮助手"
          >
            {backgroundActivityLabel ? (
              <Loader2 className="h-4 w-4 animate-spin text-amber-200" />
            ) : (
              <Sparkles className="h-4 w-4 text-amber-200" />
            )}
            <span>{backgroundActivityLabel || 'VideoSider'}</span>
          </button>
        </div>
      )}

      {/* Expanded draggable & resizable floating card */}
      {open && (
        <div
          role="dialog"
          aria-label="VideoSider AI 视频助手"
          onWheel={stopWheelLeak}
          style={{
            position: 'fixed',
            left: `${geometry.x}px`,
            top: `${geometry.y}px`,
            width: `${geometry.width}px`,
            height: `${geometry.height}px`,
            zIndex: 2147483640,
          }}
          className={`flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-slate-50 text-slate-900 shadow-[0_20px_60px_-15px_rgba(15,23,42,0.38)] ring-1 ring-black/5 dark:border-slate-700/80 dark:bg-slate-950 dark:text-slate-100 dark:ring-white/10 ${
            dragging || resizing ? 'select-none' : ''
          }`}
        >
          {/* Draggable Header Bar */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            className={`shrink-0 ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
          >
            {header}
          </div>

          {/* Card Content */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>

          {/* Subtle corner resize handles (bottom-left and bottom-right) */}
          <div
            onPointerDown={startResize('bottom-left')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeUp}
            title="拖拽调整卡片大小"
            className="absolute bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize"
          />
          <div
            onPointerDown={startResize('bottom-right')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeUp}
            title="拖拽调整卡片大小"
            className="absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize"
          />
        </div>
      )}
    </div>
  );
};
