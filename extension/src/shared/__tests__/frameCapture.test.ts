import { describe, expect, it, vi } from 'vitest';
import {
  captureVideoFrameWithFallback,
  computeScaledDimensions,
  type CanvasLike,
  type VideoLikeElement,
} from '../frameCapture';

const FAKE_JPEG = 'data:image/jpeg;base64,' + 'A'.repeat(120);

function makeMockVideo(overrides: Partial<VideoLikeElement> = {}): VideoLikeElement {
  return {
    readyState: 4,
    videoWidth: 1920,
    videoHeight: 1080,
    currentTime: 755.4,
    getBoundingClientRect: () => ({ left: 100, top: 80, width: 960, height: 540 }),
    ...overrides,
  };
}

describe('computeScaledDimensions', () => {
  it('scales down wide frames to maxWidth while preserving aspect ratio', () => {
    expect(computeScaledDimensions(1920, 1080, 1280)).toEqual({ width: 1280, height: 720 });
    expect(computeScaledDimensions(2560, 1440, 1280)).toEqual({ width: 1280, height: 720 });
  });

  it('preserves original dimensions when width is already <= maxWidth', () => {
    expect(computeScaledDimensions(854, 480, 1280)).toEqual({ width: 854, height: 480 });
  });
});

describe('captureVideoFrameWithFallback', () => {
  it('captures via offscreen Canvas fast path and scales 1080p down to 1280x720', async () => {
    const drawImage = vi.fn();
    const toDataURL = vi.fn().mockReturnValue(FAKE_JPEG);
    const captureVisibleTab = vi.fn();

    const result = await captureVideoFrameWithFallback(makeMockVideo(), {
      createCanvas: (width, height): CanvasLike => ({
        width,
        height,
        getContext: () => ({ drawImage }),
        toDataURL,
      }),
      captureVisibleTab,
    });

    expect(result).toEqual({
      dataUrl: FAKE_JPEG,
      width: 1280,
      height: 720,
      timestampSec: 755.4,
      method: 'canvas',
    });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1280, 720);
    expect(toDataURL).toHaveBeenCalledWith('image/jpeg', 0.82);
    expect(captureVisibleTab).not.toHaveBeenCalled();
  });

  it('falls back to captureVisibleTab + bounding-rect crop when Canvas throws SecurityError', async () => {
    const drawCalls: unknown[][] = [];
    let callCount = 0;

    const createCanvas = (width: number, height: number): CanvasLike => {
      callCount += 1;
      const isFirstCanvas = callCount === 1;
      return {
        width,
        height,
        getContext: () => ({
          drawImage: (...args: unknown[]) => drawCalls.push(args),
        }),
        toDataURL: () => {
          if (isFirstCanvas) {
            const err = new Error('Tainted canvases may not be exported.');
            err.name = 'SecurityError';
            throw err;
          }
          return FAKE_JPEG;
        },
      };
    };

    const fakeTabImg = { naturalWidth: 2880, naturalHeight: 1800 };
    const captureVisibleTab = vi.fn().mockResolvedValue('data:image/jpeg;base64,TABSHOT');
    const loadImage = vi.fn().mockResolvedValue(fakeTabImg);

    const result = await captureVideoFrameWithFallback(
      makeMockVideo({
        currentTime: 90.25,
        getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 450 }),
      }),
      {
        createCanvas,
        captureVisibleTab,
        loadImage,
        devicePixelRatio: 2,
        viewportWidth: 1440,
        viewportHeight: 900,
      }
    );

    expect(captureVisibleTab).toHaveBeenCalledTimes(1);
    expect(loadImage).toHaveBeenCalledWith('data:image/jpeg;base64,TABSHOT');
    expect(result).toEqual({
      dataUrl: FAKE_JPEG,
      width: 1280,
      height: 720,
      timestampSec: 90.25,
      method: 'tab_capture',
    });
    // Cropped source rect = (100*2, 50*2, 800*2, 450*2) = (200, 100, 1600, 900) -> scaled to (1280, 720)
    expect(drawCalls[1]).toEqual([fakeTabImg, 200, 100, 1600, 900, 0, 0, 1280, 720]);
  });

  it('uses tab_capture fallback when custom video element has 0 intrinsic dimensions but visible bounding rect', async () => {
    const captureVisibleTab = vi.fn().mockResolvedValue('data:image/jpeg;base64,BWP');
    const loadImage = vi.fn().mockResolvedValue({ naturalWidth: 1280, naturalHeight: 720 });

    const result = await captureVideoFrameWithFallback(
      makeMockVideo({
        readyState: 0,
        videoWidth: 0,
        videoHeight: 0,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360 }),
      }),
      {
        createCanvas: (width, height): CanvasLike => ({
          width,
          height,
          getContext: () => ({ drawImage: vi.fn() }),
          toDataURL: () => FAKE_JPEG,
        }),
        captureVisibleTab,
        loadImage,
        devicePixelRatio: 1,
        viewportWidth: 1280,
        viewportHeight: 720,
      }
    );

    expect(result?.method).toBe('tab_capture');
    expect(result?.width).toBe(640);
    expect(result?.height).toBe(360);
  });
});
