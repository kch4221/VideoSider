import { parseVideoUrl } from './transcript';
import type { FloatingCardGeometry } from './types';

export const DEFAULT_CARD_WIDTH = 408;
export const DEFAULT_CARD_HEIGHT = 640;
export const MIN_CARD_WIDTH = 340;
export const MIN_CARD_HEIGHT = 420;
export const MAX_CARD_WIDTH = 720;
export const MAX_CARD_HEIGHT = 960;
export const VIEWPORT_EDGE_MARGIN = 12;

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

export function getDefaultCardGeometry(viewport: ViewportSize): FloatingCardGeometry {
  const vw = Math.max(320, Math.floor(viewport.width || 1280));
  const vh = Math.max(320, Math.floor(viewport.height || 800));
  const width = Math.min(DEFAULT_CARD_WIDTH, vw - VIEWPORT_EDGE_MARGIN * 2);
  const height = Math.min(DEFAULT_CARD_HEIGHT, vh - VIEWPORT_EDGE_MARGIN * 2 - 48);
  const x = vw - width - 20;
  const y = Math.max(VIEWPORT_EDGE_MARGIN, Math.min(72, vh - height - VIEWPORT_EDGE_MARGIN));
  return clampCardGeometry({ x, y, width, height }, viewport);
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
