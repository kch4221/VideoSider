import { describe, expect, it } from 'vitest';
import { pruneVideoCacheMap } from '../storage';
import type { VideoCacheEntry } from '../types';

function makeEntry(id: string, updatedAt: number, textSize = 50): VideoCacheEntry {
  return {
    videoInfo: {
      platform: 'youtube',
      videoId: id,
      rawId: id,
      title: `Video ${id}`,
      author: 'Author',
      url: `https://www.youtube.com/watch?v=${id}`,
    },
    transcript: {
      videoKey: `youtube:${id}`,
      segments: [{ start: 0, end: 5, text: 'x'.repeat(textSize) }],
      source: 'youtube-official',
      sourceLabel: 'YouTube 官方字幕',
      fetchedAt: updatedAt,
    },
    updatedAt,
  };
}

describe('pruneVideoCacheMap', () => {
  it('evicts oldest entries when exceeding maxEntries while preserving protectedKey', () => {
    const map: Record<string, VideoCacheEntry> = {
      a: makeEntry('a', 100),
      b: makeEntry('b', 200),
      c: makeEntry('c', 300),
      d: makeEntry('d', 400),
    };

    const pruned = pruneVideoCacheMap(map, 'a', 2, 1024 * 1024);
    expect(Object.keys(pruned).sort()).toEqual(['a', 'd']);
  });

  it('evicts oldest entries when serialized cache exceeds maxBytes budget', () => {
    const map: Record<string, VideoCacheEntry> = {
      old1: makeEntry('old1', 100, 2000),
      old2: makeEntry('old2', 200, 2000),
      newest: makeEntry('newest', 300, 2000),
    };

    const pruned = pruneVideoCacheMap(map, 'newest', 25, 3500);
    expect(Object.keys(pruned)).toEqual(['newest']);
  });
});
