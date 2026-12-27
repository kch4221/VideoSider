import { describe, expect, it } from 'vitest';
import {
  decodeXmlEntities,
  extractBilibiliHotComments,
  isNoiseDanmaku,
  parseBilibiliDanmakuXml,
  selectDanmakuHighlights,
  selectYouTubeTranscriptHighlights,
} from '../danmaku';

describe('decodeXmlEntities', () => {
  it('decodes named and numeric XML entities', () => {
    expect(decodeXmlEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#x4e2d;&#25991;')).toBe(
      'a & b <c> "d" 中文'
    );
  });
});

describe('parseBilibiliDanmakuXml', () => {
  it('parses valid <d> entries and ignores malformed timestamps', () => {
    const xml = `
      <?xml version="1.0" encoding="UTF-8"?>
      <i>
        <d p="12.5,1,25,16777215,1700000000,0,abc,1">前方高能 &amp; 核能</d>
        <d p="bad,1,25,16777215">跳过</d>
        <d p="45.2,5,25,16777215">   哈哈哈哈哈   </d>
        <d p="60.0,1,25,16777215"></d>
      </i>
    `;
    const parsed = parseBilibiliDanmakuXml(xml);
    expect(parsed).toEqual([
      { timeSec: 12.5, mode: 1, text: '前方高能 & 核能' },
      { timeSec: 45.2, mode: 5, text: '哈哈哈哈哈' },
    ]);
  });
});

describe('isNoiseDanmaku', () => {
  it('filters single chars, pure symbols/digits, urls, and repetitive spam', () => {
    expect(isNoiseDanmaku('啊')).toBe(true);
    expect(isNoiseDanmaku('111111')).toBe(true);
    expect(isNoiseDanmaku('......?!')).toBe(true);
    expect(isNoiseDanmaku('https://example.com')).toBe(true);
    expect(isNoiseDanmaku('aaaaaaaaa')).toBe(true);
    expect(isNoiseDanmaku('前方高能')).toBe(false);
    expect(isNoiseDanmaku('哈哈哈')).toBe(false);
    expect(isNoiseDanmaku('23333')).toBe(false);
  });
});

describe('selectDanmakuHighlights', () => {
  it('clusters into 15s buckets, surfaces repeated consensus memes, and enforces minGapSec', () => {
    const items = [
      // Peak 1 around 32s (consensus "哈哈哈" + high density)
      { timeSec: 31, mode: 1, text: '哈哈哈' },
      { timeSec: 32, mode: 1, text: '哈哈哈哈哈' },
      { timeSec: 33, mode: 1, text: '哈哈哈哈' },
      { timeSec: 34, mode: 1, text: '笑死我了' },
      { timeSec: 35, mode: 1, text: '笑死我了！' },
      { timeSec: 36, mode: 1, text: '1' }, // noise single char ignored
      { timeSec: 36, mode: 1, text: '???' }, // noise punctuation ignored
      // Too close peak at 70s (within 90s gap of 33s) -> must be skipped!
      { timeSec: 69, mode: 1, text: '这里也不错' },
      { timeSec: 70, mode: 1, text: '这里也不错' },
      { timeSec: 71, mode: 1, text: '2333' },
      // Peak 2 around 185s
      { timeSec: 182, mode: 1, text: '卧槽反转了' },
      { timeSec: 184, mode: 1, text: '卧槽反转了' },
      { timeSec: 186, mode: 1, text: '神转折' },
      { timeSec: 188, mode: 1, text: '卧槽反转了' },
    ];

    const highlights = selectDanmakuHighlights(items, {
      durationSec: 300,
      targetCount: 4,
      minGapSec: 90,
      bucketSizeSec: 15,
    });

    expect(highlights).toHaveLength(2);
    expect(highlights[0].timeSec).toBeLessThan(highlights[1].timeSec);
    expect(highlights[1].timeSec - highlights[0].timeSec).toBeGreaterThanOrEqual(90);
    expect(highlights[0].topPhrases[0].count).toBeGreaterThanOrEqual(2);
    expect(highlights[0].count).toBe(5); // noise filtered out
    expect(highlights[1].topPhrases[0].text).toContain('反转');
    // Verbatim topLines preserves punchy original danmaku ahead of generic laugh filler
    expect(highlights[0].topLines).toBeDefined();
    expect(highlights[0].topLines?.[0]).toBe('笑死我了');
    expect(highlights[1].topLines?.[0]).toBe('卧槽反转了');
  });
});

describe('extractBilibiliHotComments', () => {
  it('deduplicates across top_replies, hots, replies and sorts by likes', () => {
    const json = {
      data: {
        top_replies: [{ rpid: 1, like: 50, content: { message: '置顶热评一定要看' }, member: { uname: 'UP主' } }],
        hots: [
          { rpid: 2, like: 300, content: { message: '三分钟处我直接笑喷了哈哈' }, member: { uname: '路人甲' } },
          { rpid: 1, like: 50, content: { message: '置顶热评一定要看' }, member: { uname: 'UP主' } },
        ],
        replies: [
          { rpid: 3, like: 120, content: { message: '这个剪辑细节太强了' }, member: { uname: '剪辑党' } },
          { rpid: 4, like: 999, content: { message: '赞' } }, // too short (< 4)
        ],
      },
    };
    const comments = extractBilibiliHotComments(json, 5);
    expect(comments.map((c) => c.likes)).toEqual([300, 120, 50]);
  });
});

describe('selectYouTubeTranscriptHighlights', () => {
  it('picks evenly spaced expressive transcript windows respecting minGapSec', () => {
    const segs = [
      { start: 10, end: 18, text: 'Wait, this benchmark actually beat every previous model!' },
      { start: 20, end: 28, text: 'Nobody expected that 3x speedup on a laptop.' },
      { start: 65, end: 72, text: 'And here is the catch nobody talks about?' },
      { start: 130, end: 145, text: 'However, when you look at memory usage the story flips completely!' },
      { start: 240, end: 255, text: 'In conclusion, this changes how we build local AI apps forever.' },
    ];
    const wins = selectYouTubeTranscriptHighlights(segs, {
      durationSec: 280,
      targetCount: 3,
      minGapSec: 90,
    });
    expect(wins.length).toBe(3);
    for (let i = 1; i < wins.length; i++) {
      expect(wins[i].timeSec - wins[i - 1].timeSec).toBeGreaterThanOrEqual(90);
    }
  });
});
