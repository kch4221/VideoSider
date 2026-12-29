import type { ChatImageAttachment } from './types';

export const MAX_FRAME_WIDTH = 1280;
export const FRAME_JPEG_QUALITY = 0.82;

export function isAutoCapturedFrame(img: ChatImageAttachment): boolean {
  return Boolean(img.isAutoCaptured ?? img.source === 'auto_pause');
}

export function isVisibleImageAttachment(img: ChatImageAttachment): boolean {
  return !isAutoCapturedFrame(img);
}

export function getVisibleImageAttachments(
  images?: ChatImageAttachment[]
): ChatImageAttachment[] {
  if (!Array.isArray(images) || images.length === 0) return [];
  return images.filter(isVisibleImageAttachment);
}

export function hasOnlyAutoCapturedImages(images?: ChatImageAttachment[]): boolean {
  if (!Array.isArray(images) || images.length === 0) return false;
  return images.every(isAutoCapturedFrame);
}

export interface CapturedFrameResult {
  dataUrl: string;
  width: number;
  height: number;
  timestampSec: number;
  method: 'canvas' | 'tab_capture';
}

export interface VideoLikeElement {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    width: number;
    height: number;
  };
}

export interface Canvas2DContextLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawImage: (...args: any[]) => void;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext: (type: '2d') => Canvas2DContextLike | null;
  toDataURL: (type?: string, quality?: number) => string;
}

export interface ImageLike {
  naturalWidth: number;
  naturalHeight: number;
}

export interface FrameCaptureDeps {
  createCanvas: (width: number, height: number) => CanvasLike;
  captureVisibleTab?: () => Promise<string | null>;
  loadImage?: (dataUrl: string) => Promise<ImageLike>;
  devicePixelRatio?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  maxWidth?: number;
  jpegQuality?: number;
}

/**
 * Compute output dimensions preserving aspect ratio while bounding width to `maxWidth`.
 */
export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth = MAX_FRAME_WIDTH
): { width: number; height: number } {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = srcWidth > maxWidth ? maxWidth / srcWidth : 1;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function isValidJpegDataUrl(dataUrl: unknown): dataUrl is string {
  return (
    typeof dataUrl === 'string' &&
    dataUrl.startsWith('data:image/jpeg;base64,') &&
    dataUrl.length > 64
  );
}

/**
 * Capture the current video frame with a two-tier strategy:
 * 1. Primary fast path: draw `<video>` directly onto an offscreen canvas (max 1280px, JPEG 0.82).
 * 2. Fallback path: if canvas is tainted (`SecurityError`) or yields empty dimensions while `<video>`
 *    is visible in the viewport, call `captureVisibleTab` and crop to the video's bounding rect.
 */
export async function captureVideoFrameWithFallback(
  video: VideoLikeElement,
  deps: FrameCaptureDeps
): Promise<CapturedFrameResult | null> {
  const maxWidth = deps.maxWidth ?? MAX_FRAME_WIDTH;
  const quality = deps.jpegQuality ?? FRAME_JPEG_QUALITY;
  const timestampSec =
    Number.isFinite(video.currentTime) && video.currentTime >= 0
      ? Number(video.currentTime.toFixed(2))
      : 0;

  // Tier 1: Direct Canvas draw (fast, never captures floating overlays)
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    const { width, height } = computeScaledDimensions(video.videoWidth, video.videoHeight, maxWidth);
    if (width > 0 && height > 0) {
      try {
        const canvas = deps.createCanvas(width, height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          if (isValidJpegDataUrl(dataUrl)) {
            return {
              dataUrl,
              width,
              height,
              timestampSec,
              method: 'canvas',
            };
          }
        }
      } catch {
        // SecurityError (tainted canvas) or transient draw failure -> fall through to Tier 2
      }
    }
  }

  // Tier 2: Background `chrome.tabs.captureVisibleTab` + bounding-rect crop
  if (!deps.captureVisibleTab || !deps.loadImage) {
    return null;
  }

  const rect = video.getBoundingClientRect();
  const vpW = deps.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1920);
  const vpH = deps.viewportHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 1080);

  const visibleLeft = Math.max(0, rect.left);
  const visibleTop = Math.max(0, rect.top);
  const visibleRight = Math.min(vpW, rect.left + rect.width);
  const visibleBottom = Math.min(vpH, rect.top + rect.height);
  const visibleWidth = visibleRight - visibleLeft;
  const visibleHeight = visibleBottom - visibleTop;

  if (visibleWidth < 16 || visibleHeight < 16) {
    return null;
  }

  try {
    const tabDataUrl = await deps.captureVisibleTab();
    if (!tabDataUrl) return null;

    const img = await deps.loadImage(tabDataUrl);
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      return null;
    }

    const dpr =
      deps.devicePixelRatio && Number.isFinite(deps.devicePixelRatio) && deps.devicePixelRatio > 0
        ? deps.devicePixelRatio
        : img.naturalWidth / Math.max(1, vpW);

    const sx = Math.max(0, Math.min(img.naturalWidth - 1, Math.round(visibleLeft * dpr)));
    const sy = Math.max(0, Math.min(img.naturalHeight - 1, Math.round(visibleTop * dpr)));
    const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(visibleWidth * dpr)));
    const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(visibleHeight * dpr)));

    const { width: outW, height: outH } = computeScaledDimensions(sw, sh, maxWidth);
    if (outW <= 0 || outH <= 0) return null;

    const canvas = deps.createCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    const croppedUrl = canvas.toDataURL('image/jpeg', quality);
    if (!isValidJpegDataUrl(croppedUrl)) {
      return null;
    }

    return {
      dataUrl: croppedUrl,
      width: outW,
      height: outH,
      timestampSec,
      method: 'tab_capture',
    };
  } catch {
    return null;
  }
}
