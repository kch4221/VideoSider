import { describe, expect, it } from 'vitest';
import { md5 } from '../md5';
import {
  assessTranscriptQuality,
  buildTranscriptPromptContext,
  buildYouTubeTimedtextCandidates,
  buildYouTubeTimedtextUrl,
  extractTracksFromYtPlayerResponse,
  extractWbiKeyFromUrl,
  extractYouTubePlayerResponseFromHtml,
  getBilibiliMixinKey,
  parseBilibiliSubtitleBody,
  parseBilibiliTrackList,
  parseVideoUrl,
  parseYouTubeCaptionPayload,
  parseYouTubeJson3,
  parseYouTubeVtt,
  parseYouTubeXml,
  pickPreferredSubtitleTrack,
  signBilibiliWbiParams,
} from '../transcript';

describe('parseVideoUrl', () => {
  it('detects YouTube watch, shorts, and youtu.be URLs', () => {
    expect(parseVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')).toEqual({
      platform: 'youtube',
      videoId: 'dQw4w9WgXcQ',
      rawId: 'dQw4w9WgXcQ',
    });
    expect(parseVideoUrl('https://www.youtube.com/shorts/abcDEF12345')).toEqual({
      platform: 'youtube',
      videoId: 'abcDEF12345',
      rawId: 'abcDEF12345',
    });
    expect(parseVideoUrl('https://youtu.be/dQw4w9WgXcQ')).toEqual({
      platform: 'youtube',
      videoId: 'dQw4w9WgXcQ',
      rawId: 'dQw4w9WgXcQ',
    });
    expect(parseVideoUrl('https://www.youtube.com/results?search_query=ai')).toBeNull();
  });

  it('detects Bilibili BV, multi-P, av, and bangumi URLs', () => {
    expect(parseVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD/')).toEqual({
      platform: 'bilibili',
      videoId: 'BV1xx411c7mD',
      rawId: 'BV1xx411c7mD',
      bvid: 'BV1xx411c7mD',
      page: 1,
    });
    expect(parseVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD/?p=3')).toEqual({
      platform: 'bilibili',
      videoId: 'BV1xx411c7mD_p3',
      rawId: 'BV1xx411c7mD',
      bvid: 'BV1xx411c7mD',
      page: 3,
    });
    expect(parseVideoUrl('https://www.bilibili.com/video/av170001?p=2')).toEqual({
      platform: 'bilibili',
      videoId: 'av170001_p2',
      rawId: 'av170001',
      aid: '170001',
      page: 2,
    });
    expect(parseVideoUrl('https://www.bilibili.com/bangumi/play/ep12345')).toEqual({
      platform: 'bilibili',
      videoId: 'ep12345',
      rawId: 'ep12345',
      page: 1,
    });
  });
});

describe('YouTube caption extraction & parsing', () => {
  it('parses YouTube JSON3 events and deduplicates rolling ASR duplicates', () => {
    const json3 = {
      events: [
        { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello ' }, { utf8: 'world &amp; AI' }] },
        { tStartMs: 1400, dDurationMs: 2500, segs: [{ utf8: 'Hello world &amp; AI' }] },
        { tStartMs: 5000, dDurationMs: 3000, segs: [{ utf8: '\n' }] },
        { tStartMs: 6200, dDurationMs: 2000, segs: [{ utf8: '第二句字幕' }] },
      ],
    };
    const segments = parseYouTubeJson3(json3);
    expect(segments).toEqual([
      { start: 1, end: 3.9, text: 'Hello world & AI' },
      { start: 6.2, end: 8.2, text: '第二句字幕' },
    ]);
  });

  it('parses both YouTube XML <text> and <p> timedtext formats', () => {
    const xml1 = `<transcript><text start="0.5" dur="2.1">First &quot;line&quot;</text><text start="3.0" dur="1.5">Second &#39;line&#39;</text></transcript>`;
    expect(parseYouTubeXml(xml1)).toEqual([
      { start: 0.5, end: 2.6, text: 'First "line"' },
      { start: 3, end: 4.5, text: "Second 'line'" },
    ]);

    const xml2 = `<timedtext><body><p t="2500" d="1500"><s>Timed</s> <s>text</s></p></body></timedtext>`;
    expect(parseYouTubeXml(xml2)).toEqual([{ start: 2.5, end: 4, text: 'Timed text' }]);

    const malformed = `<transcript><text start="1.0" dur="2.0">Bad &#99999999; and &#xFFFFFF; entities</text></transcript>`;
    expect(parseYouTubeXml(malformed)).toEqual([
      { start: 1, end: 3, text: 'Bad &#99999999; and &#xFFFFFF; entities' },
    ]);
  });

  it('extracts ytInitialPlayerResponse from watch HTML and prefers Chinese official track', () => {
    const html = `<html><script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc12345678","title":"Test {Braces}"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://yt/en-asr","languageCode":"en","kind":"asr","name":{"simpleText":"English"}},{"baseUrl":"https://yt/zh","languageCode":"zh-Hans","name":{"simpleText":"中文（简体）"}}]}}};</script></html>`;
    const parsed = extractYouTubePlayerResponseFromHtml(html);
    expect(parsed).not.toBeNull();
    const { tracks, videoId, title } = extractTracksFromYtPlayerResponse(parsed);
    expect(videoId).toBe('abc12345678');
    expect(title).toBe('Test {Braces}');
    expect(tracks).toHaveLength(2);
    const best = pickPreferredSubtitleTrack(tracks);
    expect(best?.languageCode).toBe('zh-Hans');
    expect(best?.source).toBe('youtube-official');
  });

  it('parses WebVTT captions with inline tags and rolling ASR deduplication', () => {
    const vtt = `WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.200 align:start position:0%
Hello <00:00:01.500><c>world</c>

00:00:03.200 --> 00:00:05.800
Hello world
Next spoken sentence &amp; more
`;
    expect(parseYouTubeVtt(vtt)).toEqual([
      { start: 1, end: 3.2, text: 'Hello world' },
      { start: 3.2, end: 5.8, text: 'Next spoken sentence & more' },
    ]);
    expect(parseYouTubeCaptionPayload(vtt)).toHaveLength(2);
  });

  it('preserves pot and all query params when building timedtext format candidate URLs', () => {
    const base = 'https://www.youtube.com/api/timedtext?v=abc12345678&lang=en&pot=TOKEN_XYZ_99&expire=1900000000';
    const json3Url = buildYouTubeTimedtextUrl(base, 'json3');
    expect(json3Url).toContain('pot=TOKEN_XYZ_99');
    expect(json3Url).toContain('expire=1900000000');
    expect(json3Url).toContain('fmt=json3');

    const candidates = buildYouTubeTimedtextCandidates(base);
    expect(candidates.some((u) => u.includes('fmt=json3') && u.includes('pot=TOKEN_XYZ_99'))).toBe(true);
    expect(candidates.some((u) => u.includes('fmt=vtt') && u.includes('pot=TOKEN_XYZ_99'))).toBe(true);
    expect(candidates.some((u) => u.includes('fmt=srv3') && u.includes('pot=TOKEN_XYZ_99'))).toBe(true);
  });
});

describe('Bilibili WBI signing & subtitle parsing', () => {
  it('computes standard RFC 1321 MD5 hashes', () => {
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5('hello')).toBe('5d41402abc4b2a76b9719d911017c592');
    expect(md5('The quick brown fox jumps over the lazy dog')).toBe(
      '9e107d9d372bb6826bd81d3542a419d6'
    );
  });

  it('computes deterministic WBI mixin key and w_rid signature', () => {
    const imgKey = extractWbiKeyFromUrl(
      'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png'
    );
    const subKey = extractWbiKeyFromUrl(
      'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
    );
    expect(imgKey).toBe('7cd084941338484aae1ad9425b84077c');
    expect(subKey).toBe('4932caff0ff746eab6f01bf08b70ac45');

    const mixin = getBilibiliMixinKey(imgKey, subKey);
    expect(mixin).toBe('ea1db124af3c7062474693fa704f4ff8');

    const signed = signBilibiliWbiParams(
      { bvid: 'BV1xx411c7mD', cid: 123456 },
      imgKey,
      subKey,
      1700000000
    );
    expect(signed).toContain('bvid=BV1xx411c7mD&cid=123456&wts=1700000000&w_rid=');
    const expectedRid = md5(`bvid=BV1xx411c7mD&cid=123456&wts=1700000000${mixin}`);
    expect(signed.endsWith(`w_rid=${expectedRid}`)).toBe(true);
  });

  it('parses Bilibili track list and subtitle body JSON', () => {
    const tracks = parseBilibiliTrackList([
      {
        id_str: '101',
        lan: 'ai-zh',
        lan_doc: '中文（自动生成）',
        subtitle_url: '//aisubtitle.hdslb.com/bfs/ai_subtitle/test.json',
        ai_type: 1,
      },
      {
        id_str: '102',
        lan: 'zh-CN',
        lan_doc: '中文',
        subtitle_url: 'https://i0.hdslb.com/bfs/subtitle/test.json',
      },
    ]);
    expect(tracks).toHaveLength(2);
    expect(tracks[0].url).toBe('https://aisubtitle.hdslb.com/bfs/ai_subtitle/test.json');
    expect(tracks[0].source).toBe('bilibili-ai');
    expect(tracks[1].source).toBe('bilibili-cc');

    const segments = parseBilibiliSubtitleBody({
      body: [
        { from: 1.25, to: 3.5, content: '大家好，欢迎来到本期视频' },
        { from: 4.0, to: 6.2, content: '今天我们聊 AI 视频总结' },
      ],
    });
    expect(segments).toEqual([
      { start: 1.25, end: 3.5, text: '大家好，欢迎来到本期视频' },
      { start: 4, end: 6.2, text: '今天我们聊 AI 视频总结' },
    ]);
  });
});

describe('buildTranscriptPromptContext', () => {
  it('keeps short transcripts intact without truncation', () => {
    const res = buildTranscriptPromptContext(
      [
        { start: 0, end: 5, text: '开场白' },
        { start: 30, end: 35, text: '第二段' },
      ],
      { maxChars: 1000 }
    );
    expect(res.truncated).toBe(false);
    expect(res.text).toContain('[00:00] 开场白');
    expect(res.text).toContain('[00:30] 第二段');
  });

  it('compacts long transcripts within budget while preserving timeline span', () => {
    const longSegments = Array.from({ length: 120 }, (_, i) => ({
      start: i * 30,
      end: i * 30 + 25,
      text: `这是第 ${i} 段非常详细的讲解内容，包含很多技术细节与案例说明。`,
    }));

    const res = buildTranscriptPromptContext(longSegments, { maxChars: 1200, groupSeconds: 30 });
    expect(res.truncated).toBe(true);
    expect(res.finalChars).toBeLessThanOrEqual(1260);
    expect(res.text).toContain('[00:00]');
    expect(res.coverageNote).toBeDefined();
  });
});

describe('assessTranscriptQuality — Incomplete / Low-Quality AI Subtitle Detection', () => {
  it('returns ok for normal full subtitles covering a 5-minute video', () => {
    const segments = Array.from({ length: 45 }, (_, i) => ({
      start: i * 6.5,
      end: i * 6.5 + 6,
      text: `这是第 ${i + 1} 段完整的中文讲解内容，详细介绍了发布会的核心产品参数与价格策略。`,
    }));

    const result = assessTranscriptQuality(segments, 300, 'bilibili-ai');
    expect(result.status).toBe('ok');
    expect(result.reason).toBe('');
    expect(result.details.isAutoOrAi).toBe(true);
    expect(result.details.coverageRatio).toBeGreaterThan(0.9);
    expect(result.details.spokenChars).toBeGreaterThan(800);
    expect(result.details.musicSegmentRatio).toBe(0);
  });

  it('flags Bilibili 17-segment music + 4-char 00:00-00:27 AI subtitle on a 300s video (exact screenshot case)', () => {
    const segments = [
      ...Array.from({ length: 16 }, (_, i) => ({
        start: i * 1.5,
        end: i * 1.5 + 1.4,
        text: '♪ 音乐 ♪',
      })),
      { start: 24.5, end: 27.0, text: '无论什么' },
    ];

    const result = assessTranscriptQuality(segments, 300, 'bilibili-ai');
    expect(result.status).toBe('incomplete');
    expect(result.details.isAutoOrAi).toBe(true);
    expect(result.details.spokenChars).toBe(4);
    expect(result.details.coveredEndSec).toBe(27);
    expect(result.details.coverageRatio).toBeCloseTo(27 / 300, 2);
    expect(result.details.musicSegmentRatio).toBeCloseTo(16 / 17, 2);
    expect(result.reason).toContain('00:27');
    expect(result.reason).toContain('4 字');
    expect(result.reason).toContain('配乐');

    // Even when durationSec hasn't loaded yet, heavy music + 4 chars is still flagged as low_quality
    const withoutDuration = assessTranscriptQuality(segments, undefined, 'B站 AI 字幕');
    expect(withoutDuration.status).toBe('low_quality');
    expect(withoutDuration.details.isAutoOrAi).toBe(true);
    expect(withoutDuration.details.spokenChars).toBe(4);
  });

  it('returns ok for a short 15-second clip without false positives', () => {
    const segments = [
      { start: 0, end: 4, text: '♪ 音乐 ♪' },
      { start: 4, end: 11, text: '大家好，三秒带你看完今天的新品亮点！' },
      { start: 11, end: 15, text: '[掌声]' },
    ];

    const result = assessTranscriptQuality(segments, 15, 'bilibili-ai');
    expect(result.status).toBe('ok');
    expect(result.reason).toBe('');
  });

  it('NEVER falsely flags Companion STT transcripts (local-mlx-whisper or cloud-stt)', () => {
    const sparseSegments = [
      { start: 0, end: 10, text: '♪ 音乐 ♪' },
      { start: 10, end: 15, text: '测试' },
    ];

    expect(assessTranscriptQuality(sparseSegments, 300, 'local-mlx-whisper').status).toBe('ok');
    expect(assessTranscriptQuality(sparseSegments, 300, 'cloud-stt').status).toBe('ok');
    expect(assessTranscriptQuality(sparseSegments, 300, 'cloud-stt').details.isAutoOrAi).toBe(
      false
    );
  });

  it('flags sparse mid-video-only subtitle span and ultra-low chars/min transcripts', () => {
    // Span only covers 02:00 - 02:25 (25s out of 300s -> 8.3% span with 275s uncovered)
    const midOnly = [
      { start: 120, end: 132, text: '这里只截取了中间一小段字幕内容用于测试覆盖跨度。' },
      { start: 133, end: 145, text: '前后两分多钟的发言全部丢失了。' },
    ];
    const spanRes = assessTranscriptQuality(midOnly, 300, 'youtube-auto');
    expect(spanRes.status).toBe('incomplete');
    expect(spanRes.details.isAutoOrAi).toBe(true);

    // Ultra-sparse spoken text across 240s (< 12 chars/min)
    const ultraSparse = [
      { start: 10, end: 15, text: '嗯好的' },
      { start: 180, end: 185, text: '谢谢大家' },
    ];
    const sparseRes = assessTranscriptQuality(ultraSparse, 240, 'bilibili-ai');
    expect(sparseRes.status).toBe('low_quality');
    expect(sparseRes.details.spokenChars).toBe(7);
  });
});
