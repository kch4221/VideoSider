import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hasPlaybackStateChanged,
  subscribeToVideoPlayback,
  type VideoPlaybackState,
} from '../../overlay/videoDom';

class MockVideoElement {
  currentTime = 0;
  duration = 120;
  paused = false;
  readyState = 4;
  videoWidth = 1920;
  videoHeight = 1080;

  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, fn: () => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string) {
    for (const fn of this.listeners.get(type) ?? []) {
      fn();
    }
  }

  listenerCount(type?: string): number {
    if (type) return this.listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }
}

describe('Idle / Collapsed Playback Subscription Optimization', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('deduplicates playback state changes by integer second to cap updates at <= 1 Hz', () => {
    const base: VideoPlaybackState = {
      hasVideo: true,
      currentTime: 10.1,
      duration: 120.4,
      paused: false,
      readyState: 4,
      videoWidth: 1920,
      videoHeight: 1080,
    };

    // Sub-second progress inside second 10 -> no update needed
    expect(hasPlaybackStateChanged(base, { ...base, currentTime: 10.35 })).toBe(false);
    expect(hasPlaybackStateChanged(base, { ...base, currentTime: 10.89 })).toBe(false);

    // Crossing into second 11 -> triggers update
    expect(hasPlaybackStateChanged(base, { ...base, currentTime: 11.02 })).toBe(true);

    // Pause toggle -> triggers immediate update
    expect(hasPlaybackStateChanged(base, { ...base, paused: true })).toBe(true);
  });

  it('throttles rapid 4-6Hz timeupdate events to <= 1Hz and cleans up all listeners when collapsed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const video = new MockVideoElement();
    const updates: VideoPlaybackState[] = [];
    const pauses: number[] = [];

    const unsubscribe = subscribeToVideoPlayback(
      {
        onUpdate: (st) => updates.push(st),
        onPause: (st) => pauses.push(st.currentTime),
      },
      {
        throttleMs: 1000,
        rebindIntervalMs: 1500,
        resolveVideo: () => video as unknown as HTMLVideoElement,
      }
    );

    // Initial mount emits 1 snapshot
    expect(updates).toHaveLength(1);
    expect(video.listenerCount()).toBeGreaterThan(0);

    // Simulate 5 rapid timeupdate ticks within the same second (10.0s -> 10.8s)
    for (let i = 1; i <= 5; i++) {
      video.currentTime = i * 0.16;
      vi.advanceTimersByTime(160);
      video.dispatch('timeupdate');
    }
    // Still only the initial 1 update! Zero redundant re-renders!
    expect(updates).toHaveLength(1);

    // Cross into second 1 after throttleMs -> emits exactly 1 update
    video.currentTime = 1.2;
    vi.advanceTimersByTime(300);
    video.dispatch('timeupdate');
    expect(updates).toHaveLength(2);
    expect(Math.floor(updates[1].currentTime)).toBe(1);

    // Pause fires immediately
    video.paused = true;
    video.dispatch('pause');
    expect(pauses).toEqual([1.2]);

    // Collapse card -> unsubscribe removes ALL listeners & stops polling interval completely
    unsubscribe();
    expect(video.listenerCount()).toBe(0);

    const countBefore = updates.length;
    const pauseCountBefore = pauses.length;
    video.currentTime = 25;
    vi.advanceTimersByTime(5000);
    video.dispatch('timeupdate');
    video.dispatch('pause');

    expect(updates.length).toBe(countBefore);
    expect(pauses.length).toBe(pauseCountBefore);
  });
});
