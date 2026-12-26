import { describe, expect, it } from 'vitest';
import { formatTimestamp, parseTimestampToSeconds, tokenizeTimestamps } from '../timestamps';

describe('timestamps', () => {
  it('formats seconds into MM:SS and HH:MM:SS', () => {
    expect(formatTimestamp(0)).toBe('00:00');
    expect(formatTimestamp(65)).toBe('01:05');
    expect(formatTimestamp(3661)).toBe('01:01:01');
    expect(formatTimestamp(-5)).toBe('00:00');
    expect(formatTimestamp(Number.NaN)).toBe('00:00');
  });

  it('parses valid timestamps and rejects invalid ones', () => {
    expect(parseTimestampToSeconds('01:23')).toBe(83);
    expect(parseTimestampToSeconds('[02:05]')).toBe(125);
    expect(parseTimestampToSeconds('1:02:03')).toBe(3723);
    expect(parseTimestampToSeconds('01:65')).toBeNull();
    expect(parseTimestampToSeconds('invalid')).toBeNull();
  });

  it('tokenizes bracketed timestamps and ranges cleanly', () => {
    const tokens = tokenizeTimestamps('开场 [00:15] 讲背景，重点在【02:30】以及 [10:00-12:15] 演示。');
    const tsTokens = tokens.filter((t) => t.type === 'timestamp');
    expect(tsTokens).toHaveLength(3);
    expect(tsTokens[0]).toMatchObject({ text: '00:15', seconds: 15 });
    expect(tsTokens[1]).toMatchObject({ text: '02:30', seconds: 150 });
    expect(tsTokens[2]).toMatchObject({ text: '10:00-12:15', seconds: 600 });
  });
});
