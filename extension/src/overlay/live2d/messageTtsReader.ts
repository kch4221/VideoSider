import {
  createWebAudioPlayer,
  type AudioPlaybackHandle,
  type TtsAudioPayload,
} from './companionController';

const FENCED_CODE_RE = /```[\s\S]*?```/g;
const IMAGE_RE = /!\[([^\]]*)\]\([^)]+\)/g;
const LINK_RE = /\[([^\]]+)\]\([^)]+\)/g;
const RAW_URL_RE = /https?:\/\/\S+/g;
const TIMESTAMP_BRACKET_RE =
  /[\[\【]\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–—~]\s*\d{1,2}:\d{2}(?::\d{2})?)?\s*[\]\】]/g;
const HEADING_PREFIX_RE = /^\s{0,3}#{1,6}\s+/gm;
const BLOCKQUOTE_PREFIX_RE = /^\s{0,3}>\s?/gm;
const HORIZONTAL_RULE_RE = /^\s*([-*_]\s*){3,}$/gm;
const TABLE_DIVIDER_RE = /^\s*\|?[\s:-]+\|[\s|:-]*$/gm;
const UNORDERED_BULLET_RE = /^\s*[-*+•·]\s+/gm;
const ORDERED_LIST_PREFIX_RE = /^\s*\d+[.)、]\s+/gm;
const HTML_TAG_RE = /<[^>]+>/g;
const PAIRED_ITALIC_STAR_RE = /\*([^*\n]+)\*/g;
const PAIRED_ITALIC_UNDERSCORE_RE = /_([^_\n]+)_/g;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;
const SENTENCE_BOUNDARY_RE = /[^。！？!?；;…]+[。！？!?；;…]*/g;
const SECONDARY_BREAK_RE = /[，,、：:\s]/;

export const TTS_MAX_CHUNK_LEN = 600;

/**
 * Converts Markdown assistant replies into natural spoken plain text.
 * Strips headings, bold/italic markers, links, code blocks, and `[MM:SS]` markers smoothly.
 */
export function cleanMarkdownForSpeech(markdown: string): string {
  if (!markdown || !markdown.trim()) return '';

  let text = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const withoutFences = text.replace(FENCED_CODE_RE, '\n');
  if (SPEAKABLE_RE.test(withoutFences)) {
    text = withoutFences;
  } else {
    text = text.replace(/```/g, ' ');
  }

  text = text
    .replace(IMAGE_RE, (_m, alt: string) => alt || '')
    .replace(LINK_RE, (_m, label: string) => label || '')
    .replace(RAW_URL_RE, '')
    .replace(TIMESTAMP_BRACKET_RE, ' ')
    .replace(TABLE_DIVIDER_RE, '')
    .replace(HORIZONTAL_RULE_RE, '')
    .replace(HEADING_PREFIX_RE, '')
    .replace(BLOCKQUOTE_PREFIX_RE, '')
    .replace(UNORDERED_BULLET_RE, '')
    .replace(ORDERED_LIST_PREFIX_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/~~/g, '')
    .replace(/`/g, '')
    .replace(PAIRED_ITALIC_STAR_RE, (_m, inner: string) => inner || '')
    .replace(PAIRED_ITALIC_UNDERSCORE_RE, (_m, inner: string) => inner || '')
    .replace(/\*/g, '')
    .replace(/\|/g, '，');

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .map((line) => line.replace(/^[，,、]+\s*|\s*[，,、]+$/g, ''))
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

function splitOversizedSentence(sentence: string, maxChars: number): string[] {
  const parts: string[] = [];
  let remaining = sentence.trim();
  while (remaining.length > maxChars) {
    let splitAt = -1;
    const lowerBound = Math.floor(maxChars * 0.4);
    for (let i = maxChars - 1; i >= lowerBound; i--) {
      if (SECONDARY_BREAK_RE.test(remaining[i])) {
        splitAt = i + 1;
        break;
      }
    }
    if (splitAt <= 0) {
      splitAt = maxChars;
    }
    const slice = remaining.slice(0, splitAt).trim();
    if (SPEAKABLE_RE.test(slice)) {
      parts.push(slice);
    }
    remaining = remaining.slice(splitAt).trim();
  }
  if (SPEAKABLE_RE.test(remaining)) {
    parts.push(remaining);
  }
  return parts;
}

/**
 * Splits cleaned speech text into natural paragraph/sentence chunks (~180–260 chars).
 */
export function splitSpeechChunks(
  cleanText: string,
  options?: { targetMinChars?: number; maxChars?: number }
): string[] {
  const effMax = Math.min(Math.max(40, options?.maxChars ?? 260), TTS_MAX_CHUNK_LEN);
  const effMin = Math.min(Math.max(1, options?.targetMinChars ?? 180), effMax);
  const trimmed = cleanText.trim();
  if (!trimmed) return [];

  const paragraphs = trimmed
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => SPEAKABLE_RE.test(p));

  const chunks: string[] = [];
  let buffer = '';

  const flush = () => {
    const val = buffer.trim();
    buffer = '';
    if (SPEAKABLE_RE.test(val)) {
      chunks.push(val);
    }
  };

  for (const paragraph of paragraphs) {
    const rawSentences = (paragraph.match(SENTENCE_BOUNDARY_RE) ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const pieces: string[] = [];
    for (const sentence of rawSentences.length > 0 ? rawSentences : [paragraph]) {
      if (sentence.length > effMax) {
        pieces.push(...splitOversizedSentence(sentence, effMax));
      } else {
        pieces.push(sentence);
      }
    }

    for (const piece of pieces) {
      if (!SPEAKABLE_RE.test(piece)) continue;
      if (buffer.length > 0) {
        const sep =
          buffer.endsWith('。') || buffer.endsWith('！') || buffer.endsWith('？') ? '' : ' ';
        if (buffer.length + sep.length + piece.length > effMax) {
          flush();
        } else {
          buffer += sep;
        }
      }
      buffer += piece;
    }

    if (buffer.length >= effMin) {
      flush();
    }
  }
  flush();
  return chunks;
}

export interface MessageTtsReaderOptions {
  pauseVideo: () => void;
  stopCompanionSpeech: () => void;
  canUseTts: () => boolean;
  synthesizeTts: (text: string) => Promise<TtsAudioPayload | null>;
  getVolume: () => number;
  playAudio?: (
    payload: TtsAudioPayload,
    volume: number,
    onLipSync: (level: number) => void,
    onDurationKnown?: (durationMs: number) => void
  ) => AudioPlaybackHandle;
  onStateChange?: (messageId: string | null, isLoading: boolean) => void;
  onNotice?: (message: string, meta?: { isMissingKey?: boolean }) => void;
  onChunkStarted?: (chunkIndex: number, totalChunks: number, chunkText: string) => void;
  onLipSync?: (level: number) => void;
  onPlaybackEnded?: () => void;
}

interface PrefetchResult {
  payload: TtsAudioPayload | null;
  error: unknown | null;
}

/**
 * Per-message assistant TTS reader:
 * - Synthesizes directly via background Cloud TTS (zero port 18425 dependency).
 * - Cleans Markdown and chunks into ~180–260 char segments with next-chunk prefetching.
 * - Automatically pauses `<video>` and interrupts any active companion remark on start.
 * - Drives Live2D RMS lip-sync cleanly when active, and still plays audio cleanly when hidden/off.
 */
export class MessageTtsReader {
  private readonly opts: MessageTtsReaderOptions;
  private readonly sharedCtxRef: { ctx: AudioContext | null } = { ctx: null };
  private readonly audioPlayer: NonNullable<MessageTtsReaderOptions['playAudio']>;

  private activeMessageId: string | null = null;
  private isLoading = false;
  private disposed = false;
  private speakingNotified = false;
  private playToken = 0;
  private currentHandle: AudioPlaybackHandle | null = null;

  constructor(options: MessageTtsReaderOptions) {
    this.opts = options;
    this.audioPlayer = options.playAudio ?? createWebAudioPlayer(this.sharedCtxRef);
  }

  public getActiveMessageId(): string | null {
    return this.activeMessageId;
  }

  public getIsLoading(): boolean {
    return this.isLoading;
  }

  public isActive(): boolean {
    return this.activeMessageId !== null;
  }

  private emitState(): void {
    this.opts.onStateChange?.(this.activeMessageId, this.isLoading);
  }

  private async safeSynthesize(text: string): Promise<PrefetchResult> {
    try {
      const payload = await this.opts.synthesizeTts(text);
      return { payload, error: null };
    } catch (error) {
      return { payload: null, error };
    }
  }

  public async toggle(messageId: string, content: string): Promise<void> {
    if (this.disposed) return;
    if (this.activeMessageId === messageId) {
      this.stop();
      return;
    }

    this.stop();
    this.opts.stopCompanionSpeech();

    if (!this.opts.canUseTts()) {
      this.opts.onNotice?.('请先在设置中配置火山方舟或 TTS API Key', { isMissingKey: true });
      return;
    }

    const clean = cleanMarkdownForSpeech(content);
    const chunks = splitSpeechChunks(clean);
    if (chunks.length === 0) {
      this.opts.onNotice?.('当前消息没有可朗读的文字内容', { isMissingKey: false });
      return;
    }

    this.opts.pauseVideo();

    const token = ++this.playToken;
    this.activeMessageId = messageId;
    this.isLoading = true;
    this.emitState();

    try {
      let currentPromise: Promise<PrefetchResult> = this.safeSynthesize(chunks[0]);
      for (let i = 0; i < chunks.length; i++) {
        if (i > 0) {
          this.opts.onLipSync?.(0);
        }
        const result = await currentPromise;
        if (this.disposed || token !== this.playToken) return;
        if (result.error !== null) {
          throw result.error;
        }
        if (!result.payload || !result.payload.audioBase64) {
          throw new Error('语音合成返回为空');
        }

        if (i + 1 < chunks.length) {
          currentPromise = this.safeSynthesize(chunks[i + 1]);
        }

        if (this.isLoading) {
          this.isLoading = false;
          this.emitState();
        }

        this.speakingNotified = true;
        this.opts.onChunkStarted?.(i, chunks.length, chunks[i]);

        const handle = this.audioPlayer(
          result.payload,
          this.opts.getVolume(),
          (lvl) => {
            if (token === this.playToken && !this.disposed) {
              this.opts.onLipSync?.(lvl);
            }
          }
        );
        this.currentHandle = handle;
        await handle.finished;
        if (this.currentHandle === handle) {
          this.currentHandle = null;
        }
        if (this.disposed || token !== this.playToken) return;
      }

      if (token === this.playToken) {
        this.activeMessageId = null;
        this.isLoading = false;
        this.currentHandle = null;
        this.emitState();
        this.notifyPlaybackEnded();
      }
    } catch (err) {
      if (token === this.playToken) {
        this.activeMessageId = null;
        this.isLoading = false;
        this.currentHandle = null;
        this.emitState();
        this.notifyPlaybackEnded();
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.onNotice?.(`朗读失败：${msg}`, { isMissingKey: false });
      }
    }
  }

  private notifyPlaybackEnded(): void {
    if (!this.speakingNotified) return;
    this.speakingNotified = false;
    this.opts.onLipSync?.(0);
    this.opts.onPlaybackEnded?.();
  }

  public stop(): void {
    const hadState =
      this.activeMessageId !== null ||
      this.isLoading ||
      this.currentHandle !== null ||
      this.speakingNotified;
    this.playToken += 1;
    const handle = this.currentHandle;
    this.currentHandle = null;
    this.activeMessageId = null;
    this.isLoading = false;
    handle?.stop();
    this.notifyPlaybackEnded();
    if (hadState) {
      this.emitState();
    }
  }

  public destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    if (this.sharedCtxRef.ctx) {
      try {
        void this.sharedCtxRef.ctx.close();
      } catch {
        // ignore
      }
      this.sharedCtxRef.ctx = null;
    }
  }
}
