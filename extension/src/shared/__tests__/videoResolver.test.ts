import { describe, expect, it, vi } from 'vitest';
import { parseVideoUrl } from '../transcript';
import {
  buildCanonicalVideoUrl,
  extractVerifiedBilibiliInitialState,
  extractVerifiedYouTubePlayerResponse,
  resolveBilibiliVideoMetadata,
  shouldApplyAsyncVideoResult,
} from '../videoResolver';

describe('Bilibili SPA stale __INITIAL_STATE__ protection & canonical resolution', () => {
  it('rejects stale __INITIAL_STATE__ from Video A when URL navigated to Video B and fetches Video B atomically', async () => {
    const parsedVideoB = parseVideoUrl(
      'https://www.bilibili.com/video/BV1CalisthenicsB/?spm_id_from=333.788.recommend_more_video.1'
    );
    expect(parsedVideoB).not.toBeNull();

    // Simulate stale window.__INITIAL_STATE__ still holding Video A (BLG vs LCK)
    const staleInitialState = {
      bvid: 'BV1EsportsMatchA',
      aid: 111111,
      cid: 900001,
      videoData: {
        bvid: 'BV1EsportsMatchA',
        aid: 111111,
        cid: 900001,
        title: 'BLG vs LCK 赛后采访与比赛复盘',
        duration: 1200,
        owner: { name: 'LPL赛事官方' },
        pages: [{ cid: 900001, page: 1, part: '全场回放', duration: 1200 }],
      },
    };

    // Strict validator MUST reject stale state
    expect(extractVerifiedBilibiliInitialState(staleInitialState, parsedVideoB!)).toBeNull();

    // Mock Bilibili view API returning authoritative metadata for Video B
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe('https://api.bilibili.com/x/web-interface/view?bvid=BV1CalisthenicsB');
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            bvid: 'BV1CalisthenicsB',
            aid: 222222,
            cid: 900002,
            title: '街健需要负重吗？练了12年 我给你一个明确答案',
            desc: '分享12年街头健身经验与负重训练干货。',
            duration: 485,
            owner: { name: 'Super小武_' },
            pages: [{ cid: 900002, page: 1, part: 'P1', duration: 485 }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const resolved = await resolveBilibiliVideoMetadata(parsedVideoB!, {
      initialState: staleInitialState,
      // Even if DOM still had stale/wrong metadata, API overrides it atomically
      domFallback: { title: 'BLG vs LCK 赛后采访', author: 'LPL赛事官方' },
      tabId: 42,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resolved.bvid).toBe('BV1CalisthenicsB');
    expect(resolved.aid).toBe('222222');
    expect(resolved.cid).toBe(900002);
    expect(resolved.title).toBe('街健需要负重吗？练了12年 我给你一个明确答案');
    expect(resolved.author).toBe('Super小武_');
    expect(resolved.description).toBe('分享12年街头健身经验与负重训练干货。');
    expect(resolved.url).toBe('https://www.bilibili.com/video/BV1CalisthenicsB');
    expect(resolved.tabId).toBe(42);
  });

  it('uses __INITIAL_STATE__ directly when bvid and multi-P page strictly match', async () => {
    const parsedP2 = parseVideoUrl('https://www.bilibili.com/video/BV1MultiPart99?p=2');
    expect(parsedP2).not.toBeNull();

    const matchingState = {
      bvid: 'BV1MultiPart99',
      videoData: {
        bvid: 'BV1MultiPart99',
        aid: 333333,
        cid: 7001,
        title: '多P教程合集',
        duration: 900,
        owner: { name: '技术UP主' },
        pages: [
          { cid: 7001, page: 1, part: '第一讲', duration: 400 },
          { cid: 7002, page: 2, part: '第二讲', duration: 500 },
        ],
      },
    };

    const fetchMock = vi.fn();
    const resolved = await resolveBilibiliVideoMetadata(parsedP2!, {
      initialState: matchingState,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(resolved.videoId).toBe('BV1MultiPart99_p2');
    expect(resolved.cid).toBe(7002);
    expect(resolved.totalPages).toBe(2);
    expect(resolved.url).toBe('https://www.bilibili.com/video/BV1MultiPart99?p=2');
  });

  it('falls back to /x/player/pagelist when view response omits multi-P pages', async () => {
    const parsedP2 = parseVideoUrl('https://www.bilibili.com/list/watchlater?bvid=BV1ListVideo2&p=2');
    expect(parsedP2).not.toBeNull();
    expect(parsedP2!.videoId).toBe('BV1ListVideo2_p2');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/web-interface/view')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              bvid: 'BV1ListVideo2',
              aid: 444444,
              cid: 8001,
              title: '稍后再看合集视频',
              owner: { name: '合集作者' },
              pages: [{ cid: 8001, page: 1, duration: 100 }],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/x/player/pagelist')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: [
              { cid: 8001, page: 1, duration: 100 },
              { cid: 8002, page: 2, duration: 240 },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const resolved = await resolveBilibiliVideoMetadata(parsedP2!, {
      initialState: null,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(resolved.cid).toBe(8002);
    expect(resolved.url).toBe('https://www.bilibili.com/video/BV1ListVideo2?p=2');
  });

  it('builds canonical URLs cleanly for YouTube and Bilibili variants', () => {
    expect(
      buildCanonicalVideoUrl({ platform: 'youtube', rawId: 'dQw4w9WgXcQ' })
    ).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(
      buildCanonicalVideoUrl({ platform: 'bilibili', rawId: 'BV1xx', bvid: 'BV1xx', page: 1 })
    ).toBe('https://www.bilibili.com/video/BV1xx');
    expect(
      buildCanonicalVideoUrl({ platform: 'bilibili', rawId: 'BV1xx', bvid: 'BV1xx', page: 3 })
    ).toBe('https://www.bilibili.com/video/BV1xx?p=3');
    expect(
      buildCanonicalVideoUrl({ platform: 'bilibili', rawId: 'ep12345', page: 1 })
    ).toBe('https://www.bilibili.com/bangumi/play/ep12345');
  });
});

describe('YouTube SPA stale ytInitialPlayerResponse protection', () => {
  it('rejects stale ytInitialPlayerResponse whose videoId does not match current URL', () => {
    const staleYtResp = {
      videoDetails: {
        videoId: 'OLD_VIDEO_1',
        title: 'Old Video Title',
        author: 'Old Channel',
        shortDescription: 'Detailed YouTube description line.',
        lengthSeconds: '300',
      },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            {
              baseUrl: 'https://www.youtube.com/api/timedtext?v=OLD_VIDEO_1',
              languageCode: 'en',
              name: { simpleText: 'English' },
            },
          ],
        },
      },
    };

    expect(extractVerifiedYouTubePlayerResponse(staleYtResp, 'NEW_VIDEO_2')).toBeNull();

    const verified = extractVerifiedYouTubePlayerResponse(staleYtResp, 'OLD_VIDEO_1');
    expect(verified).not.toBeNull();
    expect(verified!.videoId).toBe('OLD_VIDEO_1');
    expect(verified!.description).toBe('Detailed YouTube description line.');
    expect(verified!.tracks).toHaveLength(1);
  });
});

describe('Async race-condition guard for in-flight transcript/STT results', () => {
  it('ignores stale in-flight results after switching to another video or generation', () => {
    // Active video switched from Video A to Video B while Video A's STT was still running
    expect(
      shouldApplyAsyncVideoResult({
        currentKey: 'bilibili:BV1CalisthenicsB',
        currentGeneration: 2,
        targetKey: 'bilibili:BV1EsportsMatchA',
        targetGeneration: 1,
        resultVideoKey: 'bilibili:BV1EsportsMatchA',
      })
    ).toBe(false);

    // User switched A -> B -> back to A (generation advanced from 1 to 3): stale gen-1 result MUST be ignored
    expect(
      shouldApplyAsyncVideoResult({
        currentKey: 'bilibili:BV1EsportsMatchA',
        currentGeneration: 3,
        targetKey: 'bilibili:BV1EsportsMatchA',
        targetGeneration: 1,
        resultVideoKey: 'bilibili:BV1EsportsMatchA',
      })
    ).toBe(false);

    // Payload videoKey mismatch MUST be ignored even if generation matches
    expect(
      shouldApplyAsyncVideoResult({
        currentKey: 'bilibili:BV1CalisthenicsB',
        currentGeneration: 2,
        targetKey: 'bilibili:BV1CalisthenicsB',
        targetGeneration: 2,
        resultVideoKey: 'bilibili:BV1EsportsMatchA',
      })
    ).toBe(false);

    // Exact match passes
    expect(
      shouldApplyAsyncVideoResult({
        currentKey: 'bilibili:BV1CalisthenicsB',
        currentGeneration: 2,
        targetKey: 'bilibili:BV1CalisthenicsB',
        targetGeneration: 2,
        resultVideoKey: 'bilibili:BV1CalisthenicsB',
      })
    ).toBe(true);
  });
});
