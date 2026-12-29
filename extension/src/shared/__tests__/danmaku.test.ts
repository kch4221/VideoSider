import { describe, expect, it } from 'vitest';
import {
  buildDanmakuHistogram,
  computeAdaptiveDanmakuBinSizeSec,
  decodeXmlEntities,
  extractBilibiliHotComments,
  isDanmakuTooSparseForCompanion,
  isNoiseDanmaku,
  MIN_USABLE_DANMAKU_COUNT,
  normalizeHotComments,
  parseBilibiliDanmakuXml,
  parseYouTubeLikeCount,
  sanitizeVideoDescription,
  selectDanmakuHighlights,
  selectPeakWindowsFromHistogram,
  selectSubtitleCompanionWindows,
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

describe('computeAdaptiveDanmakuBinSizeSec & buildDanmakuHistogram', () => {
  it('adapts bin sizes cleanly by video duration', () => {
    expect(computeAdaptiveDanmakuBinSizeSec(180)).toBe(10);
    expect(computeAdaptiveDanmakuBinSizeSec(600)).toBe(10);
    expect(computeAdaptiveDanmakuBinSizeSec(900)).toBe(15);
    expect(computeAdaptiveDanmakuBinSizeSec(2400)).toBe(20);
    expect(computeAdaptiveDanmakuBinSizeSec(4200)).toBe(30);
  });

  it('builds a single-pass histogram with spike ratios, consensus scores, and leading-edge cues', () => {
    const items = [
      // Dense burst early inside [20, 30)
      { timeSec: 21, mode: 1, text: '前方高能' },
      { timeSec: 22, mode: 1, text: '前方高能' },
      { timeSec: 22.5, mode: 1, text: '前方高能' },
      { timeSec: 24, mode: 1, text: '太帅了' },
      { timeSec: 26, mode: 1, text: '起飞了' },
      { timeSec: 27, mode: 1, text: '哈哈哈' },
      { timeSec: 28, mode: 1, text: '哈哈哈' },
      { timeSec: 29, mode: 1, text: '1' }, // noise ignored
      // Sparse background item at [100, 110)
      { timeSec: 105, mode: 1, text: '路过看看' },
    ];
    const hist = buildDanmakuHistogram(items, { durationSec: 200 });
    expect(hist.binSizeSec).toBe(10);
    expect(hist.totalValidCount).toBe(8);
    expect(hist.bins).toHaveLength(2);
    expect(hist.bins[0].startSec).toBe(20);
    expect(hist.bins[0].leadingEdgeSec).toBeLessThanOrEqual(24);
    expect(hist.bins[0].spikeRatio).toBeGreaterThan(hist.bins[1].spikeRatio);
    expect(hist.bins[0].consensusScore).toBeGreaterThan(hist.bins[1].consensusScore);
    expect(hist.bins[0].topLines[0]).toBe('前方高能');
  });
});

describe('selectDanmakuHighlights & selectPeakWindowsFromHistogram', () => {
  it('clusters into buckets, surfaces repeated consensus memes, places at leading edge, and enforces minGapSec', () => {
    const items = [
      // Peak 1 around 32s (consensus "笑死我了" + high density)
      { timeSec: 31, mode: 1, text: '哈哈哈' },
      { timeSec: 32, mode: 1, text: '哈哈哈哈哈' },
      { timeSec: 33, mode: 1, text: '哈哈哈哈' },
      { timeSec: 34, mode: 1, text: '笑死我了' },
      { timeSec: 35, mode: 1, text: '笑死我了！' },
      { timeSec: 36, mode: 1, text: '1' },
      { timeSec: 36, mode: 1, text: '???' },
      // Too close peak at 70s (within 90s gap) -> skipped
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
    expect(highlights[0].timeSec).toBe(highlights[0].leadingEdgeSec);
    expect(highlights[0].leadingEdgeSec).toBeLessThanOrEqual(35);
    expect(highlights[1].timeSec - highlights[0].timeSec).toBeGreaterThanOrEqual(90);
    expect(highlights[0].topPhrases[0].count).toBeGreaterThanOrEqual(2);
    expect(highlights[0].count).toBe(5);
    expect(highlights[1].topPhrases[0].text).toContain('反转');
    expect(highlights[0].topLines?.[0]).toBe('笑死我了');
    expect(highlights[1].topLines?.[0]).toBe('卧槽反转了');
  });

  it('favors an opening peak <= 45s and allows closer spacing for extreme spikes', () => {
    const items = [
      // Moderate early opening peak around 18s
      { timeSec: 18, mode: 1, text: '开头不错' },
      { timeSec: 19, mode: 1, text: '来了来了' },
      // Two extreme spikes 17s apart (allowed with extremeSpikeMinGapSec: 15, minGapSec: 22)
      ...Array.from({ length: 10 }, (_, i) => ({ timeSec: 100 + i * 0.4, mode: 1, text: '名场面来了' })),
      ...Array.from({ length: 10 }, (_, i) => ({ timeSec: 118 + i * 0.4, mode: 1, text: '神级反转' })),
      // Moderate peak only 14s after spike 2 -> skipped
      { timeSec: 132, mode: 1, text: '普通吐槽' },
      { timeSec: 133, mode: 1, text: '普通吐槽' },
      // Distant background items so baselinePerBin stays low
      { timeSec: 220, mode: 1, text: '不错不错' },
      { timeSec: 280, mode: 1, text: '结尾彩蛋' },
      { timeSec: 340, mode: 1, text: '撒花完结' },
    ];
    const hist = buildDanmakuHistogram(items, { durationSec: 360 });
    const picks = selectPeakWindowsFromHistogram(hist, {
      targetCount: 5,
      minGapSec: 22,
      extremeSpikeMinGapSec: 15,
      favorOpeningPeak: true,
    });
    expect(picks[0].leadingEdgeSec).toBeLessThanOrEqual(45);
    expect(picks.some((p) => p.bucketStartSec === 100)).toBe(true);
    expect(picks.some((p) => p.bucketStartSec === 110 || p.bucketStartSec === 120)).toBe(true);
  });

  it('detects empty or sparse danmaku accurately for subtitle fallback', () => {
    const emptyHist = buildDanmakuHistogram([], { durationSec: 300 });
    expect(
      isDanmakuTooSparseForCompanion({
        histogram: emptyHist,
        highlights: [],
        budget: { targetCues: 8 },
      })
    ).toBe(true);

    const fewItems = Array.from({ length: MIN_USABLE_DANMAKU_COUNT - 1 }, (_, i) => ({
      timeSec: i * 40 + 5,
      mode: 1,
      text: `弹幕内容${i}`,
    }));
    const sparseHist = buildDanmakuHistogram(fewItems, { durationSec: 300 });
    expect(
      isDanmakuTooSparseForCompanion({
        histogram: sparseHist,
        highlights: selectPeakWindowsFromHistogram(sparseHist, { targetCount: 8, minGapSec: 22 }),
        budget: { targetCues: 8 },
      })
    ).toBe(true);

    const singleBinItems = Array.from({ length: 8 }, (_, i) => ({
      timeSec: 10 + i * 0.5,
      mode: 1,
      text: '全堆在一个窗',
    }));
    const oneBinHist = buildDanmakuHistogram(singleBinItems, { durationSec: 300 });
    expect(
      isDanmakuTooSparseForCompanion({
        histogram: oneBinHist,
        highlights: selectPeakWindowsFromHistogram(oneBinHist, { targetCount: 8, minGapSec: 22 }),
        budget: { targetCues: 8 },
      })
    ).toBe(true);
  });
});

describe('extractBilibiliHotComments, sanitizeVideoDescription & YouTube helpers', () => {
  it('deduplicates across top_replies, hots, replies, trims to 100 chars, defaults limit to 10, and sorts by likes desc', () => {
    const longMsg = '这是一条非常非常长的精彩评论内容'.repeat(10);
    const json = {
      data: {
        top_replies: [{ rpid: 1, like: 50, content: { message: '置顶热评一定要看' }, member: { uname: 'UP主' } }],
        hots: [
          { rpid: 2, like: 300, content: { message: '三分钟处我直接笑喷了哈哈' }, member: { uname: '路人甲' } },
          { rpid: 1, like: 50, content: { message: '置顶热评一定要看' }, member: { uname: 'UP主' } },
          ...Array.from({ length: 10 }, (_, i) => ({
            rpid: 100 + i,
            like: 20 + i * 5,
            content: { message: i === 9 ? longMsg : `高赞评论第 ${i + 1} 条内容很棒` },
          })),
        ],
        replies: [
          { rpid: 3, like: 120, content: { message: '这个剪辑细节太强了' }, member: { uname: '剪辑党' } },
          { rpid: 4, like: 999, content: { message: '赞' } },
        ],
      },
    };
    const comments = extractBilibiliHotComments(json, 5);
    expect(comments.map((c) => c.likes)).toEqual([300, 120, 65, 60, 55]);

    const defaultTop10 = extractBilibiliHotComments(json);
    expect(defaultTop10).toHaveLength(10);
    expect(defaultTop10[0].likes).toBe(300);
    expect(defaultTop10.find((c) => c.likes === 65)?.text.length).toBeLessThanOrEqual(100);
    expect(defaultTop10.find((c) => c.likes === 65)?.text.endsWith('...')).toBe(true);
  });

  it('sanitizes video description cleanly and trims to 480 chars dropping bare URL lines', () => {
    const raw = `https://example.com/sponsor\r\n第一行介绍核心主题。\n\n${'补充说明细节内容。'.repeat(70)}`;
    const cleaned = sanitizeVideoDescription(raw);
    expect(cleaned).not.toContain('https://example.com/sponsor');
    expect(cleaned.startsWith('第一行介绍核心主题。')).toBe(true);
    expect(cleaned.length).toBeLessThanOrEqual(480);
    expect(cleaned.endsWith('...')).toBe(true);
  });

  it('parses YouTube like counts and normalizes comments descending', () => {
    expect(parseYouTubeLikeCount('1.2K')).toBe(1200);
    expect(parseYouTubeLikeCount('3.4M')).toBe(3400000);
    expect(parseYouTubeLikeCount('2.5万')).toBe(25000);
    expect(parseYouTubeLikeCount('1,234')).toBe(1234);
    expect(parseYouTubeLikeCount('520')).toBe(520);
    expect(parseYouTubeLikeCount('')).toBe(0);

    const normalized = normalizeHotComments([
      { text: '低赞评论', likes: 5 },
      { text: '超高赞评论内容', likes: 500 },
      { text: '超高赞评论内容', likes: 10 },
      { text: '短', likes: 999 },
    ]);
    expect(normalized).toEqual([
      { text: '超高赞评论内容', likes: 500 },
      { text: '低赞评论', likes: 5 },
    ]);
  });
});

describe('selectSubtitleCompanionWindows & selectYouTubeTranscriptHighlights', () => {
  it('picks an opening window <= 45s with timestamped lines and anchors after punchlines', () => {
    const segs = [
      { start: 8, end: 12, text: 'Wait, this benchmark actually beat every previous model!' },
      { start: 13, end: 17, text: 'Nobody expected that 3x speedup on a laptop.' },
      { start: 65, end: 72, text: 'And here is the catch nobody talks about?' },
      { start: 130, end: 135, text: 'However, when you look at memory usage the story flips completely!' },
      { start: 240, end: 245, text: 'In conclusion, this changes how we build local AI apps forever.' },
    ];
    const wins = selectSubtitleCompanionWindows(segs, {
      durationSec: 280,
      targetCount: 4,
      minGapSec: 45,
    });
    expect(wins.length).toBe(4);
    expect(wins[0].reactionSec).toBeLessThanOrEqual(45);
    expect(wins[0].startSec).toBeDefined();
    expect(wins[0].endSec).toBeDefined();
    expect(wins[0].timestampedLines?.[0]).toContain('[');
    for (let i = 1; i < wins.length; i++) {
      expect(wins[i].timeSec - wins[i - 1].timeSec).toBeGreaterThanOrEqual(45);
    }

    const ytWins = selectYouTubeTranscriptHighlights(segs, {
      durationSec: 280,
      targetCount: 3,
      minGapSec: 90,
    });
    expect(ytWins.length).toBe(3);
    for (let i = 1; i < ytWins.length; i++) {
      expect(ytWins[i].timeSec - ytWins[i - 1].timeSec).toBeGreaterThanOrEqual(90);
    }
  });
});
