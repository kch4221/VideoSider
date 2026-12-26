import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownWithTimestamps } from '../../sidepanel/components/MarkdownWithTimestamps';
import { parseMarkdownBlocks } from '../markdown';

describe('parseMarkdownBlocks (OOM crash regression & edge cases)', () => {
  it('never hangs on bare hashes, partial streaming headings, hashtags, or H5/H6', () => {
    const adversarialInputs = [
      '#',
      '##',
      '###',
      '####',
      '#####',
      '######',
      '#######',
      '## ',
      '###   \n',
      '#hashtag',
      '#AI #视频总结',
      '##### 五级标题',
      '###### 六级标题',
      '####### 七级井号文本',
      '第一段\n##\n第二段',
      '第一段\n#标签\n- 列表项',
      '```\nunclosed code block',
      '>',
      '> ',
      '-',
      '1.',
      '---',
      '***',
      '___',
    ];

    for (const input of adversarialInputs) {
      const blocks = parseMarkdownBlocks(input);
      expect(Array.isArray(blocks)).toBe(true);
      expect(blocks.length).toBeGreaterThan(0);
    }

    expect(parseMarkdownBlocks('##### 五级标题')).toEqual([
      { type: 'heading', level: 5, text: '五级标题' },
    ]);
    expect(parseMarkdownBlocks('###### 六级标题')).toEqual([
      { type: 'heading', level: 6, text: '六级标题' },
    ]);
    expect(parseMarkdownBlocks('#hashtag')).toEqual([{ type: 'paragraph', text: '#hashtag' }]);
    expect(parseMarkdownBlocks('##')).toEqual([{ type: 'paragraph', text: '##' }]);
  });

  it('safely parses every single character prefix of a streaming LLM summary without stalling', () => {
    const fullSummary = [
      '## 一句话总结 (TL;DR)',
      '本视频详细介绍了 Chrome MV3 扩展稳定性设计与性能优化 [00:15]。',
      '',
      '## 核心要点',
      '- [01:20] **渲染层防御**：避免在流式渲染期间触发非推进循环。',
      '- [03:45] **存储配额控制**：限制 `chrome.storage.local` 缓存大小。',
      '',
      '### [05:10] 章节示例',
      '> 引用一句关键结论 [05:30]',
      '',
      '##### 补充说明',
      '#Chrome #MV3 #VideoSider',
      '',
      '```ts',
      'const safe = true;',
      '```',
      '',
      '---',
      '1. 第一步 [06:00]',
      '2. 第二步 [07:30]',
    ].join('\n');

    const startedAt = Date.now();
    for (let k = 0; k <= fullSummary.length; k++) {
      const prefix = fullSummary.slice(0, k);
      const blocks = parseMarkdownBlocks(prefix);
      expect(blocks.length).toBeLessThanOrEqual(fullSummary.split('\n').length);
    }
    expect(Date.now() - startedAt).toBeLessThan(1000);

    const finalBlocks = parseMarkdownBlocks(fullSummary);
    expect(finalBlocks.some((b) => b.type === 'heading' && b.level === 2)).toBe(true);
    expect(finalBlocks.some((b) => b.type === 'heading' && b.level === 5)).toBe(true);
    expect(finalBlocks.some((b) => b.type === 'paragraph' && b.text === '#Chrome #MV3 #VideoSider')).toBe(true);
    expect(finalBlocks.some((b) => b.type === 'code' && b.content === 'const safe = true;')).toBe(true);
    expect(finalBlocks.some((b) => b.type === 'hr')).toBe(true);
  });

  it('handles 5,000 adversarial lines in linear time', () => {
    const lines: string[] = [];
    for (let i = 0; i < 5000; i++) {
      const mod = i % 6;
      if (mod === 0) lines.push('##');
      else if (mod === 1) lines.push(`#tag${i}`);
      else if (mod === 2) lines.push(`##### Heading ${i}`);
      else if (mod === 3) lines.push(`- item ${i}`);
      else if (mod === 4) lines.push('---');
      else lines.push(`plain text ${i}`);
    }
    const startedAt = Date.now();
    const blocks = parseMarkdownBlocks(lines.join('\n'));
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.length).toBeLessThanOrEqual(5000);
  });

  it('renders MarkdownWithTimestamps React component safely across all streaming prefixes', () => {
    const streamed = '## 一句话总结 (TL;DR)\n核心观点在 [01:25] 提出。\n\n##### 补充\n#AI #Chrome\n';
    const noop = () => {};

    for (let k = 0; k <= streamed.length; k++) {
      const html = renderToStaticMarkup(
        React.createElement(MarkdownWithTimestamps, {
          content: streamed.slice(0, k),
          onSeek: noop,
        })
      );
      expect(typeof html).toBe('string');
    }

    const fullHtml = renderToStaticMarkup(
      React.createElement(MarkdownWithTimestamps, { content: streamed, onSeek: noop })
    );
    expect(fullHtml).toContain('一句话总结 (TL;DR)');
    expect(fullHtml).toContain('01:25');
    expect(fullHtml).toContain('#AI #Chrome');
  });
});
