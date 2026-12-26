export type MarkdownBlock =
  | { type: 'code'; content: string }
  | { type: 'hr' }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'blockquote'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'paragraph'; text: string };

const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const UL_RE = /^[-*+•]\s+/;
const OL_RE = /^\d+\.\s+/;

export function isCodeFenceLine(trimmed: string): boolean {
  return trimmed.startsWith('```');
}

export function isHorizontalRuleLine(trimmed: string): boolean {
  return HR_RE.test(trimmed);
}

export function matchHeadingLine(trimmed: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const m = trimmed.match(HEADING_RE);
  if (!m) return null;
  const level = Math.min(6, Math.max(1, m[1].length)) as 1 | 2 | 3 | 4 | 5 | 6;
  return { level, text: m[2] };
}

export function isBlockquoteLine(trimmed: string): boolean {
  return trimmed.startsWith('>');
}

export function isUnorderedListLine(trimmed: string): boolean {
  return UL_RE.test(trimmed);
}

export function isOrderedListLine(trimmed: string): boolean {
  return OL_RE.test(trimmed);
}

/**
 * Shared predicate for whether a non-empty line starts a distinct non-paragraph block.
 * Using the exact same matchers as the main loop guarantees the paragraph collector
 * can NEVER disagree with the block branches and stall without advancing `i`.
 */
export function isBlockStarterLine(trimmed: string): boolean {
  if (!trimmed) return true;
  return (
    isCodeFenceLine(trimmed) ||
    isHorizontalRuleLine(trimmed) ||
    matchHeadingLine(trimmed) !== null ||
    isBlockquoteLine(trimmed) ||
    isUnorderedListLine(trimmed) ||
    isOrderedListLine(trimmed)
  );
}

/**
 * Linear-time, guaranteed-terminating Markdown block parser designed to be 100% safe
 * on arbitrary inputs including partial LLM streaming prefixes (e.g. "#", "##", "## ",
 * unclosed code fences, hashtags like "#AI", and H5/H6 headings).
 */
export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  if (!content) return [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const startIndex = i;
    const trimmed = lines[i].trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (isCodeFenceLine(trimmed)) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !isCodeFenceLine(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && isCodeFenceLine(lines[i].trim())) {
        i++; // skip closing fence
      }
      blocks.push({ type: 'code', content: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (isHorizontalRuleLine(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Headings (# .. ###### with space and content)
    const heading = matchHeadingLine(trimmed);
    if (heading) {
      blocks.push({ type: 'heading', level: heading.level, text: heading.text });
      i++;
      continue;
    }

    // Blockquote
    if (isBlockquoteLine(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquoteLine(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join(' ') });
      continue;
    }

    // Unordered list
    if (isUnorderedListLine(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && isUnorderedListLine(lines[i].trim())) {
        items.push(lines[i].trim().replace(UL_RE, ''));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (isOrderedListLine(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && isOrderedListLine(lines[i].trim())) {
        items.push(lines[i].trim().replace(OL_RE, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (collect consecutive plain lines, including bare "#", "##", "#hashtag", etc.)
    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStarterLine(lines[i].trim())) {
      paraLines.push(lines[i].trim());
      i++;
    }

    // Ironclad forward-progress guard: guarantee `i` always advances by at least 1
    if (i <= startIndex) {
      paraLines.push(trimmed);
      i = startIndex + 1;
    }

    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
    }
  }

  return blocks;
}
