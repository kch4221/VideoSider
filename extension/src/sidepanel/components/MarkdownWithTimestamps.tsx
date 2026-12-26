import React from 'react';
import { Play } from 'lucide-react';
import { tokenizeTimestamps } from '../../shared/timestamps';

interface MarkdownWithTimestampsProps {
  content: string;
  onSeek: (seconds: number) => void;
  className?: string;
}

function renderInlineWithTimestamps(
  text: string,
  onSeek: (seconds: number) => void,
  keyPrefix: string
): React.ReactNode[] {
  // Split inline code first so timestamps inside code blocks stay literal
  const codeParts = text.split(/(`[^`]+`)/g);
  const output: React.ReactNode[] = [];

  codeParts.forEach((part, idx) => {
    if (!part) return;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      const inner = part.slice(1, -1);
      // If the LLM wrapped a timestamp like `[01:23]` in backticks, still make it clickable!
      const tsTokens = tokenizeTimestamps(inner);
      if (tsTokens.length === 1 && tsTokens[0].type === 'timestamp' && tsTokens[0].seconds !== undefined) {
        const sec = tsTokens[0].seconds;
        output.push(
          <button
            key={`${keyPrefix}-cts-${idx}`}
            type="button"
            onClick={() => onSeek(sec)}
            className="mx-0.5 inline-flex items-center gap-0.5 rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium text-brand-700 ring-1 ring-inset ring-brand-200 transition hover:bg-brand-100 dark:bg-brand-500/15 dark:text-brand-200 dark:ring-brand-500/30 dark:hover:bg-brand-500/25"
            title={`跳转到 ${tsTokens[0].text}`}
          >
            <Play className="h-2.5 w-2.5 fill-current" />
            <span>{tsTokens[0].text}</span>
          </button>
        );
        return;
      }

      output.push(
        <code
          key={`${keyPrefix}-code-${idx}`}
          className="rounded bg-slate-200/80 px-1 py-0.5 font-mono text-[12px] text-slate-800 dark:bg-slate-800 dark:text-slate-200"
        >
          {inner}
        </code>
      );
      return;
    }

    // Handle **bold** segments
    const boldParts = part.split(/(\*\*[^*]+\*\*)/g);
    boldParts.forEach((bPart, bIdx) => {
      if (!bPart) return;
      const isBold = bPart.startsWith('**') && bPart.endsWith('**') && bPart.length > 4;
      const rawInner = isBold ? bPart.slice(2, -2) : bPart;
      const tokens = tokenizeTimestamps(rawInner);
      const rendered = tokens.map((tok, tIdx) => {
        if (tok.type === 'timestamp' && tok.seconds !== undefined) {
          const sec = tok.seconds;
          return (
            <button
              key={`${keyPrefix}-ts-${idx}-${bIdx}-${tIdx}`}
              type="button"
              onClick={() => onSeek(sec)}
              className="mx-0.5 inline-flex items-center gap-0.5 rounded-md bg-brand-50 px-1.5 py-0.5 align-baseline text-[11px] font-medium text-brand-700 ring-1 ring-inset ring-brand-200 transition hover:bg-brand-100 dark:bg-brand-500/15 dark:text-brand-200 dark:ring-brand-500/30 dark:hover:bg-brand-500/25"
              title={`跳转到 ${tok.text}`}
            >
              <Play className="h-2.5 w-2.5 fill-current" />
              <span>{tok.text}</span>
            </button>
          );
        }
        return <React.Fragment key={`${keyPrefix}-tx-${idx}-${bIdx}-${tIdx}`}>{tok.text}</React.Fragment>;
      });

      if (isBold) {
        output.push(
          <strong key={`${keyPrefix}-b-${idx}-${bIdx}`} className="font-semibold text-slate-900 dark:text-white">
            {rendered}
          </strong>
        );
      } else {
        output.push(<React.Fragment key={`${keyPrefix}-p-${idx}-${bIdx}`}>{rendered}</React.Fragment>);
      }
    });
  });

  return output;
}

export const MarkdownWithTimestamps: React.FC<MarkdownWithTimestampsProps> = ({
  content,
  onSeek,
  className = '',
}) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      blocks.push(
        <pre
          key={`pre-${i}`}
          className="my-2 overflow-x-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[12px] leading-relaxed text-slate-100 dark:bg-slate-950"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-3 border-slate-200 dark:border-slate-800" />);
      i++;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2];
      const headingStyles: Record<number, string> = {
        1: 'mt-3 mb-1.5 text-[15px] font-bold text-slate-900 dark:text-white',
        2: 'mt-3.5 mb-1.5 flex items-center gap-1.5 text-[14px] font-semibold text-slate-900 dark:text-white',
        3: 'mt-2.5 mb-1 text-[13px] font-semibold text-slate-800 dark:text-slate-100',
        4: 'mt-2 mb-1 text-[12.5px] font-semibold text-slate-700 dark:text-slate-200',
      };
      blocks.push(
        <div key={`h-${i}`} className={headingStyles[level]}>
          {renderInlineWithTimestamps(headingText, onSeek, `h-${i}`)}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className="my-2 border-l-2 border-brand-400 bg-brand-50/50 py-1.5 pl-3 pr-2 text-[12.5px] leading-relaxed text-slate-700 dark:border-brand-500 dark:bg-brand-500/10 dark:text-slate-300"
        >
          {renderInlineWithTimestamps(quoteLines.join(' '), onSeek, `bq-${i}`)}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-1.5 space-y-1.5 pl-4 text-[13px] leading-relaxed list-disc marker:text-brand-500">
          {items.map((item, idx) => (
            <li key={`li-${i}-${idx}`} className="text-slate-700 dark:text-slate-200">
              {renderInlineWithTimestamps(item, onSeek, `ul-${i}-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-1.5 space-y-1.5 pl-4 text-[13px] leading-relaxed list-decimal marker:text-brand-500 marker:font-medium">
          {items.map((item, idx) => (
            <li key={`oli-${i}-${idx}`} className="text-slate-700 dark:text-slate-200">
              {renderInlineWithTimestamps(item, onSeek, `ol-${i}-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('>') &&
      !lines[i].trim().startsWith('```') &&
      !/^[-*+•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p key={`p-${i}`} className="my-1.5 text-[13px] leading-relaxed text-slate-700 dark:text-slate-200">
        {renderInlineWithTimestamps(paraLines.join('\n'), onSeek, `p-${i}`)}
      </p>
    );
  }

  return <div className={`break-words ${className}`}>{blocks}</div>;
};
