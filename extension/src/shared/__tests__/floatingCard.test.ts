import { describe, expect, it } from 'vitest';
import {
  clampCardGeometry,
  computeDraggedPosition,
  computeResizedGeometry,
  getDefaultCardGeometry,
  isSupportedVideoUrl,
  VIEWPORT_EDGE_MARGIN,
} from '../floatingCard';

describe('Video-only Route Gating (never mounts on non-video pages)', () => {
  it('allows supported YouTube and Bilibili video playback URLs', () => {
    expect(isSupportedVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
    expect(isSupportedVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')).toBe(true);
    expect(isSupportedVideoUrl('https://www.youtube.com/shorts/abc123XYZ')).toBe(true);
    expect(isSupportedVideoUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(true);
    expect(isSupportedVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD')).toBe(true);
    expect(isSupportedVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2')).toBe(true);
    expect(isSupportedVideoUrl('https://www.bilibili.com/bangumi/play/ep123456')).toBe(true);
  });

  it('rejects YouTube/Bilibili non-video pages and unrelated websites', () => {
    expect(isSupportedVideoUrl('https://www.youtube.com/')).toBe(false);
    expect(isSupportedVideoUrl('https://www.youtube.com/results?search_query=ai')).toBe(false);
    expect(isSupportedVideoUrl('https://www.youtube.com/@Google')).toBe(false);
    expect(isSupportedVideoUrl('https://www.bilibili.com/')).toBe(false);
    expect(isSupportedVideoUrl('https://search.bilibili.com/all?keyword=test')).toBe(false);
    expect(isSupportedVideoUrl('https://space.bilibili.com/123456')).toBe(false);
    expect(isSupportedVideoUrl('https://github.com/')).toBe(false);
    expect(isSupportedVideoUrl('chrome://extensions/')).toBe(false);
    expect(isSupportedVideoUrl('not-a-url')).toBe(false);
  });
});

describe('Floating Card Geometry Clamping & Dragging', () => {
  it('places default card cleanly inside viewport bounds', () => {
    const viewport = { width: 1440, height: 900 };
    const def = getDefaultCardGeometry(viewport);

    expect(def.x).toBeGreaterThanOrEqual(VIEWPORT_EDGE_MARGIN);
    expect(def.y).toBeGreaterThanOrEqual(VIEWPORT_EDGE_MARGIN);
    expect(def.x + def.width).toBeLessThanOrEqual(viewport.width - VIEWPORT_EDGE_MARGIN);
    expect(def.y + def.height).toBeLessThanOrEqual(viewport.height - VIEWPORT_EDGE_MARGIN);
  });

  it('clamps dragged card positions so it can never be lost off-screen', () => {
    const viewport = { width: 1280, height: 760 };
    const size = { width: 408, height: 600 };

    // Drag far off top-left
    const topLeft = computeDraggedPosition({ x: 400, y: 100 }, -2000, -2000, size, viewport);
    expect(topLeft.x).toBe(VIEWPORT_EDGE_MARGIN);
    expect(topLeft.y).toBe(VIEWPORT_EDGE_MARGIN);

    // Drag far off bottom-right
    const bottomRight = computeDraggedPosition({ x: 400, y: 100 }, 5000, 5000, size, viewport);
    expect(bottomRight.x).toBe(viewport.width - size.width - VIEWPORT_EDGE_MARGIN);
    expect(bottomRight.y).toBe(viewport.height - size.height - VIEWPORT_EDGE_MARGIN);
  });

  it('clamps card dimensions and position when the browser window shrinks', () => {
    const saved = { x: 1000, y: 300, width: 420, height: 660 };
    const smallViewport = { width: 700, height: 500 };

    const clamped = clampCardGeometry(saved, smallViewport);
    expect(clamped.width).toBeLessThanOrEqual(smallViewport.width - VIEWPORT_EDGE_MARGIN * 2);
    expect(clamped.height).toBeLessThanOrEqual(smallViewport.height - VIEWPORT_EDGE_MARGIN * 2);
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(
      smallViewport.width - VIEWPORT_EDGE_MARGIN
    );
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(
      smallViewport.height - VIEWPORT_EDGE_MARGIN
    );
  });

  it('respects min/max bounds when resizing from bottom-left corner', () => {
    const viewport = { width: 1440, height: 900 };
    const start = { x: 900, y: 80, width: 408, height: 600 };

    // Drag bottom-left handle 100px left and 80px down -> grows wider & taller while keeping right edge anchored
    const grown = computeResizedGeometry(start, -100, 80, 'bottom-left', viewport);
    expect(grown.width).toBe(508);
    expect(grown.x).toBe(800);
    expect(grown.height).toBe(680);

    // Try shrinking past minimum -> clamps cleanly at min width & height
    const shrunk = computeResizedGeometry(start, 500, -500, 'bottom-left', viewport);
    expect(shrunk.width).toBe(340);
    expect(shrunk.height).toBe(420);
  });
});
