import { parseVideoUrl } from './transcript';
import type { FloatingCardGeometry } from './types';

export const DEFAULT_CARD_WIDTH = 408;
export const DEFAULT_CARD_HEIGHT = 760;
export const MIN_CARD_WIDTH = 340;
export const MIN_CARD_HEIGHT = 420;
export const MAX_CARD_WIDTH = 720;
export const MAX_CARD_HEIGHT = 1200;
export const VIEWPORT_EDGE_MARGIN = 12;

// Sider-style right-edge docked overlay defaults (never squeezes host page)
export const SIDER_DOCK_RIGHT_GAP = 16;
export const SIDER_DOCK_TOP_GAP = 68;
export const SIDER_DOCK_BOTTOM_GAP = 16;

// Right-edge collapsed dock launcher tab bounds
export const DEFAULT_DOCK_LAUNCHER_TOP_RATIO = 0.44;
export const DOCK_LAUNCHER_HEIGHT = 52;
export const DOCK_LAUNCHER_EDGE_PADDING = 72;

export interface ViewportSize {
  width: number;
  height: number;
}

export type ResizeEdge = 'left' | 'bottom' | 'bottom-left' | 'right' | 'bottom-right';

/**
 * Returns true ONLY for supported YouTube and Bilibili video playback pages.
 * Home pages, search pages, channel/space pages, and all other websites return false.
 */
export function isSupportedVideoUrl(url: string): boolean {
  return parseVideoUrl(url) !== null;
}

export function clampCardGeometry(
  geometry: FloatingCardGeometry,
  viewport: ViewportSize
): FloatingCardGeometry {
  const vw = Math.max(320, Math.floor(viewport.width || 1280));
  const vh = Math.max(320, Math.floor(viewport.height || 800));
  const margin = VIEWPORT_EDGE_MARGIN;

  const maxAllowedWidth = Math.max(280, Math.min(MAX_CARD_WIDTH, vw - margin * 2));
  const maxAllowedHeight = Math.max(280, Math.min(MAX_CARD_HEIGHT, vh - margin * 2));

  const minWidth = Math.min(MIN_CARD_WIDTH, maxAllowedWidth);
  const minHeight = Math.min(MIN_CARD_HEIGHT, maxAllowedHeight);

  const width = Math.round(Math.max(minWidth, Math.min(maxAllowedWidth, geometry.width)));
  const height = Math.round(Math.max(minHeight, Math.min(maxAllowedHeight, geometry.height)));

  const maxX = Math.max(margin, vw - width - margin);
  const maxY = Math.max(margin, vh - height - margin);

  const x = Math.round(Math.max(margin, Math.min(maxX, geometry.x)));
  const y = Math.round(Math.max(margin, Math.min(maxY, geometry.y)));

  return { x, y, width, height };
}

/**
 * Computes the Sider-like right-edge docked floating card geometry:
 * right: 16px, top: 68px, bottom: 16px (height = calc(100vh - 84px), clamped sensibly).
 */
export function getSiderDockedGeometry(
  viewport: ViewportSize,
  preferredWidth = DEFAULT_CARD_WIDTH
): FloatingCardGeometry {
  const vw = Math.max(320, Math.floor(viewport.width || 1280));
  const vh = Math.max(320, Math.floor(viewport.height || 800));

  const width = Math.min(
    Math.max(MIN_CARD_WIDTH, Math.min(MAX_CARD_WIDTH, preferredWidth)),
    vw - VIEWPORT_EDGE_MARGIN * 2
  );
  const targetHeight = Math.max(
    MIN_CARD_HEIGHT,
    Math.min(MAX_CARD_HEIGHT, vh - SIDER_DOCK_TOP_GAP - SIDER_DOCK_BOTTOM_GAP)
  );
  const height = Math.min(targetHeight, vh - VIEWPORT_EDGE_MARGIN * 2);
  const x = vw - width - SIDER_DOCK_RIGHT_GAP;
  const y = Math.min(SIDER_DOCK_TOP_GAP, Math.max(VIEWPORT_EDGE_MARGIN, vh - height - SIDER_DOCK_BOTTOM_GAP));

  return clampCardGeometry({ x, y, width, height }, viewport);
}

export function getDefaultCardGeometry(viewport: ViewportSize): FloatingCardGeometry {
  return getSiderDockedGeometry(viewport, DEFAULT_CARD_WIDTH);
}

/**
 * Returns true when the floating card is currently docked at the Sider right-edge position
 * (within tolerance), allowing the UI to surface a one-click "归位右侧" snap-back button
 * whenever the user has dragged or resized the card away.
 */
export function isCardDockedAtSiderPosition(
  geometry: FloatingCardGeometry,
  viewport: ViewportSize,
  tolerancePx = 14
): boolean {
  const docked = getSiderDockedGeometry(viewport, geometry.width);
  const currentRight = geometry.x + geometry.width;
  const dockedRight = docked.x + docked.width;
  return (
    Math.abs(currentRight - dockedRight) <= tolerancePx &&
    Math.abs(geometry.y - docked.y) <= tolerancePx &&
    Math.abs(geometry.height - docked.height) <= Math.max(24, tolerancePx * 2)
  );
}

export function clampDockLauncherTop(
  top: number,
  viewportHeight: number,
  launcherHeight = DOCK_LAUNCHER_HEIGHT
): number {
  const vh = Math.max(320, Math.floor(viewportHeight || 800));
  const minTop = Math.min(DOCK_LAUNCHER_EDGE_PADDING, Math.max(16, vh - launcherHeight - 16));
  const maxTop = Math.max(minTop, vh - launcherHeight - DOCK_LAUNCHER_EDGE_PADDING);
  return Math.round(Math.max(minTop, Math.min(maxTop, top)));
}

export function getDefaultDockLauncherTop(viewportHeight: number): number {
  const vh = Math.max(320, Math.floor(viewportHeight || 800));
  return clampDockLauncherTop(Math.round(vh * DEFAULT_DOCK_LAUNCHER_TOP_RATIO), vh);
}

export function computeDraggedPosition(
  start: Pick<FloatingCardGeometry, 'x' | 'y'>,
  deltaX: number,
  deltaY: number,
  size: Pick<FloatingCardGeometry, 'width' | 'height'>,
  viewport: ViewportSize
): FloatingCardGeometry {
  return clampCardGeometry(
    {
      x: start.x + deltaX,
      y: start.y + deltaY,
      width: size.width,
      height: size.height,
    },
    viewport
  );
}

export function computeResizedGeometry(
  start: FloatingCardGeometry,
  deltaX: number,
  deltaY: number,
  edge: ResizeEdge,
  viewport: ViewportSize
): FloatingCardGeometry {
  let { x, y, width, height } = start;

  if (edge === 'left' || edge === 'bottom-left') {
    const rightEdge = start.x + start.width;
    const nextWidth = Math.max(
      MIN_CARD_WIDTH,
      Math.min(MAX_CARD_WIDTH, start.width - deltaX)
    );
    width = nextWidth;
    x = rightEdge - nextWidth;
  }

  if (edge === 'right' || edge === 'bottom-right') {
    width = start.width + deltaX;
  }

  if (edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right') {
    height = start.height + deltaY;
  }

  return clampCardGeometry({ x, y, width, height }, viewport);
}
