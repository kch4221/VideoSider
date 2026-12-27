import type { ChatMessage, SttJobLifecycleStatus } from './types';

export const DEFAULT_STICKY_BOTTOM_THRESHOLD_PX = 48;

/**
 * Fixed viewport-clamped height for the expanded Bilibili inline card.
 * Keeping outer height independent of internal chat/STT content guarantees
 * elements below the card (Danmaku list, comments) never shift during streaming.
 */
export const INLINE_EXPANDED_CARD_HEIGHT = 'clamp(540px, 68vh, 640px)';

export function getInlineExpandedCardStyle(): {
  position: 'relative';
  width: '100%';
  height: string;
} {
  return {
    position: 'relative',
    width: '100%',
    height: INLINE_EXPANDED_CARD_HEIGHT,
  };
}

export interface ScrollContainerLike {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export interface ScrollRectLike {
  readonly top: number;
  readonly bottom: number;
}

export interface ScrollElementWithRectLike {
  getBoundingClientRect(): ScrollRectLike;
}

export interface ScrollableContainerWithRectLike
  extends ScrollContainerLike,
    ScrollElementWithRectLike {
  scrollTo?: (options: ScrollToOptions) => void;
}

/**
 * Returns true when the scroll container is already within `thresholdPx` of its bottom edge.
 */
export function isNearScrollBottom(
  container: ScrollContainerLike | null | undefined,
  thresholdPx = DEFAULT_STICKY_BOTTOM_THRESHOLD_PX
): boolean {
  if (!container) return true;
  const distanceFromBottom =
    container.scrollHeight - container.scrollTop - container.clientHeight;
  return distanceFromBottom <= thresholdPx;
}

/**
 * Scrolls ONLY the given internal scroll container to its bottom via `container.scrollTop`.
 * NEVER calls `scrollIntoView()` and NEVER scrolls ancestor containers or `window`.
 *
 * Returns true if `scrollTop` was updated, false if skipped (e.g. user scrolled away or already at bottom).
 */
export function scrollContainerToBottom(
  container: ScrollContainerLike | null | undefined,
  options: { nearBottom: boolean; force?: boolean }
): boolean {
  if (!container) return false;
  if (!options.force && !options.nearBottom) return false;

  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  if (container.scrollTop === maxScrollTop) {
    return false;
  }

  container.scrollTop = maxScrollTop;
  return true;
}

function normalizeSttStatusForScrollKey(status?: SttJobLifecycleStatus): string {
  if (!status) return '';
  switch (status) {
    case 'submitting':
    case 'queued':
    case 'resolving':
    case 'downloading':
    case 'converting':
    case 'transcribing':
      // Collapse all in-flight STT stages so progress ticks & stage transitions
      // inside the existing card never trigger auto-scrolling.
      return 'active';
    default:
      return status;
  }
}

/**
 * Computes a stable signature representing structural chat changes that may warrant
 * scrolling the local chat container (when sticky-bottom is active):
 * - New message appended or cleared
 * - Streaming assistant text grew
 * - Error banner appeared/changed
 * - STT card entered a terminal state (completed / failed / cancelled)
 *
 * Intentionally IGNORES in-place STT progress ticks (`progress`, `elapsedSec`,
 * `chunkCurrent`, `message`, and active-stage transitions) so STT polling and
 * 1-second timer updates never trigger scroll writes.
 */
export function computeChatScrollTriggerKey(params: {
  messages: readonly ChatMessage[];
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
}): string {
  const { messages, streamingText, isStreaming, error } = params;
  const last = messages.length > 0 ? messages[messages.length - 1] : null;

  let lastSig = 'empty';
  if (last) {
    if (last.kind === 'stt_progress') {
      lastSig = `stt:${last.id}:${normalizeSttStatusForScrollKey(last.sttProgress?.status)}`;
    } else if (last.kind === 'stt_prompt') {
      lastSig = `prompt:${last.id}:${last.sttPrompt?.resolution ?? 'pending'}`;
    } else {
      lastSig = `msg:${last.id}:${last.content.length}:${last.images?.length ?? 0}`;
    }
  }

  const streamSig = isStreaming ? `s:${streamingText.length}` : 'idle';
  const errSig = error ? `e:${error.length}` : 'ok';

  return `${messages.length}|${lastSig}|${streamSig}|${errSig}`;
}

/**
 * Computes the minimal local `scrollTop` target needed to bring `childRect` into view
 * within `containerRect` (mirroring `block: 'nearest'`), or `null` if already visible.
 */
export function computeNearestChildScrollTop(params: {
  containerScrollTop: number;
  containerClientHeight: number;
  containerRect: ScrollRectLike;
  childRect: ScrollRectLike;
  paddingPx?: number;
}): number | null {
  const {
    containerScrollTop,
    containerClientHeight,
    containerRect,
    childRect,
    paddingPx = 8,
  } = params;

  const visibleTop = containerRect.top + paddingPx;
  const visibleBottom = containerRect.bottom - paddingPx;

  if (childRect.top >= visibleTop && childRect.bottom <= visibleBottom) {
    return null;
  }

  const childOffsetTop = containerScrollTop + (childRect.top - containerRect.top);
  const childHeight = childRect.bottom - childRect.top;

  if (childRect.top < visibleTop) {
    return Math.max(0, childOffsetTop - paddingPx);
  }

  return Math.max(0, childOffsetTop + childHeight - containerClientHeight + paddingPx);
}

/**
 * Scrolls ONLY `container` so `child` is visible within it.
 * NEVER calls `scrollIntoView()` and NEVER touches ancestor scroll containers or `window`.
 */
export function scrollChildIntoContainer(
  container: ScrollableContainerWithRectLike | null | undefined,
  child: ScrollElementWithRectLike | null | undefined,
  options: { behavior?: ScrollBehavior; paddingPx?: number } = {}
): boolean {
  if (!container || !child) return false;

  const nextTop = computeNearestChildScrollTop({
    containerScrollTop: container.scrollTop,
    containerClientHeight: container.clientHeight,
    containerRect: container.getBoundingClientRect(),
    childRect: child.getBoundingClientRect(),
    paddingPx: options.paddingPx,
  });

  if (nextTop === null) return false;

  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const clampedTop = Math.min(maxScrollTop, Math.max(0, nextTop));
  if (Math.abs(clampedTop - container.scrollTop) < 0.5) {
    return false;
  }

  if (typeof container.scrollTo === 'function' && options.behavior === 'smooth') {
    container.scrollTo({ top: clampedTop, behavior: 'smooth' });
  } else {
    container.scrollTop = clampedTop;
  }
  return true;
}
