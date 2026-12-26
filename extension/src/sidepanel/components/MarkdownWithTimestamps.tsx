import React, { useMemo } from 'react';
import { Play } from 'lucide-react';
import { parseMarkdownBlocks } from '../../shared/markdown';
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

const HEADING_STYLES: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: 'mt-3 mb-1.5 text-[15px] font-bold text-slate-900 dark:text-white',
  2: 'mt-3.5 mb-1.5 flex items-center gap-1.5 text-[14px] font-semibold text-slate-900 dark:text-white',
  3: 'mt-2.5 mb-1 text-[13px] font-semibold text-slate-800 dark:text-slate-100',
  4: 'mt-2 mb-1 text-[12.5px] font-semibold text-slate-700 dark:text-slate-200',
  5: 'mt-2 mb-1 text-[12px] font-semibold text-slate-700 dark:text-slate-200',
  6: 'mt-1.5 mb-1 text-[12px] font-medium text-slate-600 dark:text-slate-300',
};

export const MarkdownWithTimestamps: React.FC<MarkdownWithTimestampsProps> = React.memo(
  ({ content, onSeek, className = '' }) => {
    const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

    return (
      <div className={`break-words ${className}`}>
        {blocks.map((block, idx) => {
          switch (block.type) {
            case 'code':
              return (
                <pre
                  key={`pre-${idx}`}
                  className="my-2 overflow-x-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[12px] leading-relaxed text-slate-100 dark:bg-slate-950"
                >
                  <code>{block.content}</code>
                </pre>
              );

            case 'hr':
              return <hr key={`hr-${idx}`} className="my-3 border-slate-200 dark:border-slate-800" />;

            case 'heading':
              return (
                <div key={`h-${idx}`} className={HEADING_STYLES[block.level]}>
                  {renderInlineWithTimestamps(block.text, onSeek, `h-${idx}`)}
                </div>
              );

            case 'blockquote':
              return (
                <blockquote
                  key={`bq-${idx}`}
                  className="my-2 border-l-2 border-brand-400 bg-brand-50/50 py-1.5 pl-3 pr-2 text-[12.5px] leading-relaxed text-slate-700 dark:border-brand-500 dark:bg-brand-500/10 dark:text-slate-300"
                >
                  {renderInlineWithTimestamps(block.text, onSeek, `bq-${idx}`)}
                </blockquote>
              );

            case 'ul':
              return (
                <ul
                  key={`ul-${idx}`}
                  className="my-1.5 list-disc space-y-1.5 pl-4 text-[13px] leading-relaxed marker:text-brand-500"
                >
                  {block.items.map((item, itemIdx) => (
                    <li key={`li-${idx}-${itemIdx}`} className="text-slate-700 dark:text-slate-200">
                      {renderInlineWithTimestamps(item, onSeek, `ul-${idx}-${itemIdx}`)}
                    </li>
                  ))}
                </ul>
              );

            case 'ol':
              return (
                <ol
                  key={`ol-${idx}`}
                  className="my-1.5 list-decimal space-y-1.5 pl-4 text-[13px] leading-relaxed marker:font-medium marker:text-brand-500"
                >
                  {block.items.map((item, itemIdx) => (
                    <li key={`oli-${idx}-${itemIdx}`} className="text-slate-700 dark:text-slate-200">
                      {renderInlineWithTimestamps(item, onSeek, `ol-${idx}-${itemIdx}`)}
                    </li>
                  ))}
                </ol>
              );

            case 'paragraph':
              return (
                <p
                  key={`p-${idx}`}
                  className="my-1.5 text-[13px] leading-relaxed text-slate-700 dark:text-slate-200"
                >
                  {renderInlineWithTimestamps(block.text, onSeek, `p-${idx}`)}
                </p>
              );
          }
        })}
      </div>
    );
  }
);

MarkdownWithTimestamps.displayName = 'MarkdownWithTimestamps';
