import { describe, expect, it, vi } from 'vitest';
import type { VideoInfo } from '../types';
import {
  fetchYouTubeSubtitlesWithFallback,
  fetchYouTubeTrackSegmentsWithFallback,
} from '../youtubeSubtitles';

const YT_VIDEO: VideoInfo = {
  platform: 'youtube',
  videoId: 'aircAruvnKk',
  rawId: 'aircAruvnKk',
  title: 'But what is a neural network?',
  author: '3Blue1Brown',
  url: 'https://www.youtube.com/watch?v=aircAruvnKk',
  tabId: 42,
};

describe('YouTube caption fetch & Tier 1.5 Companion subtitle fallback', () => {
  it('prefers page-context MAIN-world fetch (preserving pot params) and falls back json3 -> XML -> vtt', async () => {
    const seenUrls: string[][] = [];
    const directSpy = vi.fn(async () => '');

    const segments = await fetchYouTubeTrackSegmentsWithFallback(
      'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en&pot=LIVE_POT_123',
      {
        tabId: 42,
        fetchTrackBodyInTab: async (_tabId, candidateUrls) => {
          seenUrls.push(candidateUrls);
          // Simulate json3/xml empty and vtt succeeding in page context
          return `WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nNeural networks explained\n`;
        },
        fetchTrackBodyDirect: directSpy,
      }
    );

    expect(segments).toEqual([{ start: 2, end: 5, text: 'Neural networks explained' }]);
    expect(seenUrls).toHaveLength(1);
    expect(seenUrls[0][0]).toContain('fmt=json3');
    expect(seenUrls[0][0]).toContain('pot=LIVE_POT_123');
    expect(seenUrls[0].some((u) => u.includes('fmt=vtt'))).toBe(true);
    // Background direct fetch should NOT be needed when page-context fetch succeeds
    expect(directSpy).not.toHaveBeenCalled();
  });

  it('automatically falls back to Companion /api/subtitles (Tier 1.5) when browser timedtext returns empty body', async () => {
    const companionSpy = vi.fn(async () => ({
      found: true,
      segments: [
        { start: 0.5, end: 3.5, text: 'Companion extracted official caption' },
      ],
      language: 'en',
      is_auto: false,
      source_label: 'YouTube 字幕 (Companion)',
    }));

    const res = await fetchYouTubeSubtitlesWithFallback(YT_VIDEO, {
      readPlayerResponseFromTab: async () => ({
        videoDetails: { videoId: 'aircAruvnKk', title: 'Neural net' },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [
              {
                baseUrl: 'https://www.youtube.com/api/timedtext?v=aircAruvnKk&lang=en&pot=EXPIRED',
                languageCode: 'en',
                name: { simpleText: 'English' },
              },
            ],
          },
        },
      }),
      // Both page context and direct fetch return empty 200 body
      fetchTrackBodyInTab: async () => '',
      fetchTrackBodyDirect: async () => '',
      fetchCompanionSubtitles: companionSpy,
      now: () => 1700000000000,
    });

    expect(companionSpy).toHaveBeenCalledTimes(1);
    expect(res.transcript).toBeDefined();
    expect(res.transcript?.source).toBe('youtube-official');
    expect(res.transcript?.sourceLabel).toBe('YouTube 字幕 (Companion)');
    expect(res.transcript?.segments).toEqual([
      { start: 0.5, end: 3.5, text: 'Companion extracted official caption' },
    ]);
  });

  it('uses Companion auto-caption sourceLabel when no browser tracks exist at all', async () => {
    const res = await fetchYouTubeSubtitlesWithFallback(YT_VIDEO, {
      readPlayerResponseFromTab: async () => null,
      fetchWatchHtml: async () => '<html>no captions</html>',
      fetchCompanionSubtitles: async () => ({
        found: true,
        segments: [{ start: 1.0, end: 4.0, text: 'Auto generated via Companion' }],
        language: 'en',
        is_auto: true,
        source_label: 'YouTube 自动字幕 (Companion)',
      }),
    });

    expect(res.transcript?.source).toBe('youtube-auto');
    expect(res.transcript?.sourceLabel).toBe('YouTube 自动字幕 (Companion)');
    expect(res.transcript?.segments).toHaveLength(1);
  });

  it('gracefully returns STT fallback hint when Companion returns found: false or is unreachable', async () => {
    const miss = await fetchYouTubeSubtitlesWithFallback(YT_VIDEO, {
      readPlayerResponseFromTab: async () => null,
      fetchWatchHtml: async () => '<html></html>',
      fetchCompanionSubtitles: async () => ({ found: false, segments: [] }),
    });
    expect(miss.transcript).toBeUndefined();
    expect(miss.hint).toContain('STT');

    const offline = await fetchYouTubeSubtitlesWithFallback(YT_VIDEO, {
      readPlayerResponseFromTab: async () => null,
      fetchWatchHtml: async () => '<html></html>',
      fetchCompanionSubtitles: async () => {
        throw new Error('Failed to fetch');
      },
    });
    expect(offline.transcript).toBeUndefined();
    expect(offline.hint).toContain('STT');
  });
});
