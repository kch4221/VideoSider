import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import {
  clampCardGeometry,
  clampDockLauncherTop,
  computeDraggedPosition,
  computeResizedGeometry,
  type ResizeEdge,
} from '../../shared/floatingCard';
import type { FloatingCardGeometry } from '../../shared/types';

export type OverlaySurfaceTone = 'neutral' | 'eyecare-green' | 'eyecare-cream';

interface FloatingCardShellProps {
  open: boolean;
  isDark: boolean;
  surfaceTone: OverlaySurfaceTone;
  geometry: FloatingCardGeometry;
  dockLauncherTop: number;
  toastMessage: string | null;
  backgroundActivityLabel: string | null;
  onOpen: () => void;
  onGeometryChange: (next: FloatingCardGeometry, persist: boolean) => void;
  onDockLauncherTopChange: (top: number, persist: boolean) => void;
  header: React.ReactNode;
  children: React.ReactNode;
}

export const FloatingCardShell: React.FC<FloatingCardShellProps> = ({
  open,
  isDark,
  surfaceTone,
  geometry,
  dockLauncherTop,
  toastMessage,
  backgroundActivityLabel,
  onOpen,
  onGeometryChange,
  onDockLauncherTopChange,
  header,
  children,
}) => {
  const [launcherHidden, setLauncherHidden] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [dockDragging, setDockDragging] = useState(false);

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

  // Re-clamp card & dock launcher smoothly on browser window resize so neither goes off-screen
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

      const clampedDockTop = clampDockLauncherTop(dockLauncherTop, window.innerHeight);
      if (clampedDockTop !== dockLauncherTop) {
        onDockLauncherTopChange(clampedDockTop, false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [geometry, dockLauncherTop, onGeometryChange, onDockLauncherTopChange]);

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

  // Sider-style right-edge dock pill: click to open, drag vertically to reposition along right edge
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
    }
    if (st.moved) {
      const nextTop = clampDockLauncherTop(st.origTop + dy, window.innerHeight);
      st.latestTop = nextTop;
      onDockLauncherTopChange(nextTop, false);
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
    setDockDragging(false);

    if (wasDrag) {
      onDockLauncherTopChange(finalTop, true);
    } else {
      onOpen();
    }
  };

  const stopWheelLeak = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
  };

  return (
    <div
      className={`vs-app-root ${isDark ? 'dark' : ''}`}
      data-vs-surface={surfaceTone}
    >
      {/* Non-intrusive Liquid Glass toast (e.g., seek or snap-back feedback) */}
      {toastMessage && (
        <div
          role="status"
          style={{
            position: 'fixed',
            right: open ? '24px' : '20px',
            bottom: '22px',
            zIndex: 2147483645,
          }}
          className="vs-liquid-popover pointer-events-none max-w-[290px] rounded-2xl px-3.5 py-2 text-[12px] font-medium text-slate-800 dark:text-slate-100"
        >
          {toastMessage}
        </div>
      )}

      {/* Sider-Style Right-Edge Liquid Glass Dock Launcher Pill (Collapsed State) */}
      {!open && !launcherHidden && (
        <div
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
              dockDragging
                ? 'cursor-grabbing'
                : 'cursor-pointer hover:pr-4'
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

      {/* Expanded Draggable & Resizable Apple Liquid Glass Floating Card (Sider-Positioned) */}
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
          className={`vs-liquid-shell flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 ${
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

          {/* Left-edge resize handle (natural Sider-like width dragging from left border) */}
          <div
            onPointerDown={startResize('left')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeUp}
            title="拖拽左边缘调整宽度"
            className="absolute bottom-4 left-0 top-12 w-1.5 cursor-ew-resize"
          />

          {/* Bottom-edge resize handle */}
          <div
            onPointerDown={startResize('bottom')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeUp}
            title="拖拽底边缘调整高度"
            className="absolute bottom-0 left-4 right-4 h-1.5 cursor-ns-resize"
          />

          {/* Corner resize handles (bottom-left and bottom-right) */}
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
        </div>
      )}
    </div>
  );
};
