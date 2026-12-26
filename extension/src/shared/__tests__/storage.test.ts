import { describe, expect, it } from 'vitest';
import { pruneVideoCacheMap, sanitizeVideoCacheEntryForStorage } from '../storage';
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

  it('caps persisted image attachments per video and drops oversized data URLs', () => {
    const entry = makeEntry('imgvid', 500);
    const smallImg = 'data:image/jpeg;base64,' + 'A'.repeat(200);
    const hugeImg = 'data:image/jpeg;base64,' + 'B'.repeat(500_000);

    entry.chatHistory = [
      { id: 'u1', role: 'user', content: 'msg 1', createdAt: 1, images: [{ dataUrl: smallImg, timestampSec: 10 }] },
      { id: 'u2', role: 'user', content: 'msg 2', createdAt: 2, images: [{ dataUrl: smallImg, timestampSec: 20 }] },
      { id: 'u3', role: 'user', content: 'msg 3', createdAt: 3, images: [{ dataUrl: hugeImg, timestampSec: 30 }] },
      { id: 'u4', role: 'user', content: 'msg 4', createdAt: 4, images: [{ dataUrl: smallImg, timestampSec: 40 }] },
      { id: 'u5', role: 'user', content: 'msg 5', createdAt: 5, images: [{ dataUrl: smallImg, timestampSec: 50 }] },
    ];

    const sanitized = sanitizeVideoCacheEntryForStorage(entry, {
      maxImagesPerVideo: 2,
      maxImageDataUrlChars: 1000,
    });

    // Only the 2 newest valid compact images (u5 and u4) are kept; hugeImg (u3) and older (u1, u2) are stripped
    expect(sanitized.chatHistory?.map((m) => Boolean(m.images?.length))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it('strips persisted images under tight byte quota pressure to protect chrome.storage.local', () => {
    const imgData = 'data:image/jpeg;base64,' + 'C'.repeat(4000);
    const protectedEntry = makeEntry('cur', 500, 50);
    protectedEntry.chatHistory = [
      { id: 'u1', role: 'user', content: '看图', createdAt: 1, images: [{ dataUrl: imgData, timestampSec: 12 }] },
    ];

    const pruned = pruneVideoCacheMap({ cur: protectedEntry }, 'cur', 25, 2000);
    expect(pruned.cur.chatHistory?.[0].content).toBe('看图');
    expect(pruned.cur.chatHistory?.[0].images).toBeUndefined();
  });
});
