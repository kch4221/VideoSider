import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import contentIndexSrc from '../../content/index.ts?raw';
import { ChatTab } from '../../overlay/components/ChatTab';
import chatTabSrc from '../../overlay/components/ChatTab.tsx?raw';
import { FloatingCardShell } from '../../overlay/components/FloatingCardShell';
import shellSrc from '../../overlay/components/FloatingCardShell.tsx?raw';
import transcriptTabSrc from '../../overlay/components/TranscriptTab.tsx?raw';
import {
  computeChatScrollTriggerKey,
  computeNearestChildScrollTop,
  DEFAULT_STICKY_BOTTOM_THRESHOLD_PX,
  getInlineExpandedCardStyle,
  INLINE_EXPANDED_CARD_HEIGHT,
  isNearScrollBottom,
  scrollChildIntoContainer,
  scrollContainerToBottom,
} from '../scrollControl';
import type { ChatMessage, SttSettings } from '../types';

const DEFAULT_STT_SETTINGS: SttSettings = {
  engine: 'cloud',
  companionUrl: 'http://127.0.0.1:18425',
  localModel: 'mlx-community/whisper-large-v3-turbo',
  cloudBaseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
  cloudApiKey: '',
  cloudModel: 'doubao-seed-asr-2.0',
  language: 'zh',
  cookiesBrowser: 'chrome',
};

function makeSttProgressMessage(overrides: Partial<NonNullable<ChatMessage['sttProgress']>> = {}): ChatMessage {
  return {
    id: 'stt_prog_1',
    role: 'assistant',
    content: overrides.message ?? '正在转写音频…',
    createdAt: 1700000000000,
    kind: 'stt_progress',
    sttProgress: {
      jobId: 'job-1',
      status: 'transcribing',
      progress: 12,
      message: '正在转写音频…',
      engine: 'cloud',
      chunkCurrent: 1,
      chunkTotal: 4,
      elapsedSec: 3,
      ...overrides,
    },
  };
}

describe('Sticky-Bottom Local Chat Scroll Control', () => {
  it('detects near-bottom within the 48px threshold accurately', () => {
    expect(DEFAULT_STICKY_BOTTOM_THRESHOLD_PX).toBe(48);

    // Non-overflowing container -> always near bottom
    expect(isNearScrollBottom({ scrollTop: 0, scrollHeight: 320, clientHeight: 400 })).toBe(true);

    // Exactly at threshold (1000 - 552 - 400 = 48) -> true
    expect(isNearScrollBottom({ scrollTop: 552, scrollHeight: 1000, clientHeight: 400 })).toBe(true);

    // 1px past threshold (1000 - 551 - 400 = 49) -> false
    expect(isNearScrollBottom({ scrollTop: 551, scrollHeight: 1000, clientHeight: 400 })).toBe(false);

    // Scrolled up near top -> false
    expect(isNearScrollBottom({ scrollTop: 120, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
  });

  it('uses ONLY container.scrollTop (never scrollIntoView) and respects nearBottom === false', () => {
    const scrollIntoViewSpy = vi.fn();
    const container = {
      scrollTop: 180,
      scrollHeight: 1200,
      clientHeight: 400,
      scrollIntoView: scrollIntoViewSpy,
    };

    // User scrolled up -> nearBottom is false -> MUST NOT overwrite scrollTop
    expect(scrollContainerToBottom(container, { nearBottom: false })).toBe(false);
    expect(container.scrollTop).toBe(180);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // User explicitly submits a new message -> force: true scrolls ONLY container.scrollTop
    expect(scrollContainerToBottom(container, { nearBottom: false, force: true })).toBe(true);
    expect(container.scrollTop).toBe(800);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Calling again when already at bottom is a no-op
    expect(scrollContainerToBottom(container, { nearBottom: true })).toBe(false);
    expect(container.scrollTop).toBe(800);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
  });

  it('does NOT trigger auto-scroll during in-place STT progress ticks or streaming when user scrolled away', () => {
    const baseUserMsg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: '总结这个视频',
      createdAt: 1,
      kind: 'text',
    };

    // 1. STT progress ticks (stage transitions, percentage jumps, elapsedSec clock, chunk updates)
    const keyInitial = computeChatScrollTriggerKey({
      messages: [baseUserMsg, makeSttProgressMessage({ status: 'submitting', progress: 4, elapsedSec: 0 })],
      streamingText: '',
      isStreaming: false,
      error: null,
    });

    const sttTicks = [
      makeSttProgressMessage({ status: 'queued', progress: 8, elapsedSec: 1, message: '排队中…' }),
      makeSttProgressMessage({ status: 'resolving', progress: 15, elapsedSec: 3, message: '解析视频地址…' }),
      makeSttProgressMessage({ status: 'downloading', progress: 34, elapsedSec: 8, message: '下载音频流…' }),
      makeSttProgressMessage({ status: 'converting', progress: 50, elapsedSec: 12, message: '转码 16kHz WAV…' }),
      makeSttProgressMessage({
        status: 'transcribing',
        progress: 78,
        elapsedSec: 25,
        chunkCurrent: 3,
        chunkTotal: 4,
        message: '正在识别第 3/4 段…',
      }),
    ];

    for (const tickMsg of sttTicks) {
      const tickKey = computeChatScrollTriggerKey({
        messages: [baseUserMsg, tickMsg],
        streamingText: '',
        isStreaming: false,
        error: null,
      });
      expect(tickKey).toBe(keyInitial);
    }

    // Terminal state DOES change trigger key
    const keyCompleted = computeChatScrollTriggerKey({
      messages: [baseUserMsg, makeSttProgressMessage({ status: 'completed', progress: 100, elapsedSec: 28 })],
      streamingText: '',
      isStreaming: false,
      error: null,
    });
    expect(keyCompleted).not.toBe(keyInitial);

    // 2. Simulate LLM streaming while user has scrolled up inside the chat container
    const scrollIntoViewSpy = vi.fn();
    const container = {
      scrollTop: 140,
      scrollHeight: 900,
      clientHeight: 400,
      scrollIntoView: scrollIntoViewSpy,
    };

    let nearBottom = isNearScrollBottom(container);
    expect(nearBottom).toBe(false);

    let streamed = '';
    for (let i = 1; i <= 10; i++) {
      streamed += `这是第 ${i} 段流式生成的回答内容。\n`;
      container.scrollHeight += 36;
      const didScroll = scrollContainerToBottom(container, { nearBottom });
      expect(didScroll).toBe(false);
      expect(container.scrollTop).toBe(140);
    }

    // 3. User scrolls back near the bottom of the internal chat box -> resumes local-only auto-scroll
    container.scrollTop = container.scrollHeight - container.clientHeight - 20;
    nearBottom = isNearScrollBottom(container);
    expect(nearBottom).toBe(true);

    container.scrollHeight += 40;
    expect(scrollContainerToBottom(container, { nearBottom })).toBe(true);
    expect(container.scrollTop).toBe(container.scrollHeight - container.clientHeight);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
  });
});

describe('Local-Only Active Transcript Row Scrolling', () => {
  it('computes minimal local scrollTop without ever calling scrollIntoView', () => {
    const childScrollIntoViewSpy = vi.fn();
    const containerScrollIntoViewSpy = vi.fn();
    const containerScrollToSpy = vi.fn((opts: ScrollToOptions) => {
      if (typeof opts.top === 'number') {
        container.scrollTop = opts.top;
      }
    });

    const container = {
      scrollTop: 100,
      scrollHeight: 1500,
      clientHeight: 300,
      getBoundingClientRect: () => ({ top: 200, bottom: 500 }),
      scrollTo: containerScrollToSpy,
      scrollIntoView: containerScrollIntoViewSpy,
    };

    // Child already inside visible bounds -> no scroll
    const visibleChild = {
      getBoundingClientRect: () => ({ top: 260, bottom: 300 }),
      scrollIntoView: childScrollIntoViewSpy,
    };
    expect(scrollChildIntoContainer(container, visibleChild, { behavior: 'smooth' })).toBe(false);
    expect(containerScrollToSpy).not.toHaveBeenCalled();

    // Child below visible area -> scrolls container down locally
    const belowChild = {
      getBoundingClientRect: () => ({ top: 520, bottom: 560 }),
      scrollIntoView: childScrollIntoViewSpy,
    };
    expect(scrollChildIntoContainer(container, belowChild, { behavior: 'smooth', paddingPx: 8 })).toBe(true);
    expect(containerScrollToSpy).toHaveBeenCalledWith({ top: 168, behavior: 'smooth' });
    expect(container.scrollTop).toBe(168);

    // Child above visible area -> scrolls container up locally
    const aboveChild = {
      getBoundingClientRect: () => ({ top: 150, bottom: 190 }),
      scrollIntoView: childScrollIntoViewSpy,
    };
    expect(
      computeNearestChildScrollTop({
        containerScrollTop: container.scrollTop,
        containerClientHeight: container.clientHeight,
        containerRect: container.getBoundingClientRect(),
        childRect: aboveChild.getBoundingClientRect(),
        paddingPx: 8,
      })
    ).toBe(110);
    expect(scrollChildIntoContainer(container, aboveChild, { behavior: 'auto', paddingPx: 8 })).toBe(true);
    expect(container.scrollTop).toBe(110);

    // NEVER calls scrollIntoView on child or container
    expect(childScrollIntoViewSpy).not.toHaveBeenCalled();
    expect(containerScrollIntoViewSpy).not.toHaveBeenCalled();
  });
});

describe('Inline Card Outer Height Stability & Non-Hijacking Guards', () => {
  function renderInlineCardHtml(params: {
    messages: ChatMessage[];
    streamingText: string;
    isStreaming: boolean;
    sttRunning: boolean;
  }): string {
    const chatChild = React.createElement(ChatTab, {
      messages: params.messages,
      streamingText: params.streamingText,
      isStreaming: params.isStreaming,
      sttRunning: params.sttRunning,
      error: null,
      canRetryTextOnly: false,
      transcript: null,
      transcriptLoading: false,
      sttSettings: DEFAULT_STT_SETTINGS,
      hasActiveModel: true,
      playbackState: {
        currentTime: 30,
        duration: 300,
        paused: false,
        hasVideo: true,
        readyState: 4,
        videoWidth: 1920,
        videoHeight: 1080,
      },
      includePlaybackContext: true,
      stagedFrame: null,
      capturingFrame: false,
      onTogglePlaybackContext: () => {},
      onManualCaptureFrame: () => {},
      onDismissStagedFrame: () => {},
      onBeforeVoiceRecord: () => {},
      onTranscribeVoiceAudio: async () => ({ ok: true, text: '' }),
      onRetryTextOnly: () => {},
      onTriggerAction: () => {},
      onAcceptSttPrompt: () => {},
      onBypassSttPrompt: () => {},
      onSwitchSttEngine: () => {},
      onCancelStt: () => {},
      onRetryStt: () => {},
      onStopLlm: () => {},
      onClear: () => {},
      onSeek: () => {},
      onOpenSettings: () => {},
    });

    return renderToStaticMarkup(
      React.createElement(FloatingCardShell, {
        mode: 'inline',
        open: true,
        isDark: false,
        surfaceTone: 'eyecare-green',
        geometry: { x: 100, y: 100, width: 390, height: 600 },
        dockLauncherTop: 220,
        toastMessage: null,
        backgroundActivityLabel: params.sttRunning
          ? 'STT 45%'
          : params.isStreaming
            ? 'AI 生成中…'
            : null,
        onOpen: () => {},
        onGeometryChange: () => {},
        onDockLauncherTopChange: () => {},
        header: React.createElement('header', null, 'VideoSider'),
        children: chatChild,
      })
    );
  }

  function extractInlineRegionOpenTag(html: string): string {
    const match = html.match(/<div[^>]*role="region"[^>]*>/);
    if (!match) {
      throw new Error('Could not find inline card region element in rendered HTML');
    }
    return match[0];
  }

  it('keeps outer inline card height strictly constant across idle, STT progress ticks, and heavy LLM streaming', () => {
    expect(getInlineExpandedCardStyle()).toEqual({
      position: 'relative',
      width: '100%',
      height: INLINE_EXPANDED_CARD_HEIGHT,
    });

    const idleHtml = renderInlineCardHtml({
      messages: [],
      streamingText: '',
      isStreaming: false,
      sttRunning: false,
    });

    const sttMidHtml = renderInlineCardHtml({
      messages: [
        { id: 'u1', role: 'user', content: '总结这个视频', createdAt: 1, kind: 'text' },
        makeSttProgressMessage({ status: 'transcribing', progress: 64, elapsedSec: 19 }),
      ],
      streamingText: '',
      isStreaming: false,
      sttRunning: true,
    });

    const longStreamingMarkdown = Array.from(
      { length: 40 },
      (_, idx) => `### [0${idx % 9}:15] 要点 ${idx + 1}\n\n这里是一段较长的流式回答，测试卡片外框高度不会随着生成内容变长而撑开或跳动。`
    ).join('\n\n');

    const streamingHtml = renderInlineCardHtml({
      messages: [
        { id: 'u1', role: 'user', content: '总结这个视频', createdAt: 1, kind: 'text' },
      ],
      streamingText: longStreamingMarkdown,
      isStreaming: true,
      sttRunning: false,
    });

    const idleRegionTag = extractInlineRegionOpenTag(idleHtml);
    const sttRegionTag = extractInlineRegionOpenTag(sttMidHtml);
    const streamingRegionTag = extractInlineRegionOpenTag(streamingHtml);

    // Outer inline card tag (including fixed clamp height & overflow-hidden) is 100% identical
    expect(sttRegionTag).toBe(idleRegionTag);
    expect(streamingRegionTag).toBe(idleRegionTag);
    expect(idleRegionTag).toContain(`height:${INLINE_EXPANDED_CARD_HEIGHT}`);
    expect(idleRegionTag).toContain('overflow-hidden');
    expect(idleRegionTag).toContain('vs-inline-shell');
  });

  it('enforces zero scrollIntoView in chat/transcript auto-scroll, preventScroll on all .focus() calls, and overflow-anchor: none CSS', async () => {
    const fsModuleName = 'node:fs';
    const nodeFs = (await import(/* @vite-ignore */ fsModuleName)) as {
      readFileSync: (fileUrl: URL, encoding: 'utf8') => string;
    };
    const overlayCssSrc = nodeFs.readFileSync(
      new URL('../../overlay/index.css', import.meta.url),
      'utf8'
    );

    expect(chatTabSrc).not.toContain('scrollIntoView');
    expect(transcriptTabSrc).not.toContain('scrollIntoView');

    // No global wheel blocking handler on FloatingCardShell
    expect(shellSrc).not.toContain('onWheel');
    expect(shellSrc).not.toContain('stopWheelLeak');

    // All .focus(...) calls in ChatTab must pass preventScroll: true
    const focusCalls = [...chatTabSrc.matchAll(/\.focus\(([^)]*)\)/g)];
    expect(focusCalls.length).toBeGreaterThan(0);
    for (const match of focusCalls) {
      expect(match[1]).toContain('preventScroll: true');
    }

    // CSS scroll containment and scroll-anchoring protection
    expect(overlayCssSrc).toMatch(/\.vs-scroll\s*\{[^}]*overscroll-behavior:\s*contain/s);
    expect(overlayCssSrc).toMatch(/\.vs-scroll\s*\{[^}]*overflow-anchor:\s*none/s);
    expect(overlayCssSrc).toMatch(/\.vs-inline-shell\s*\{[^}]*overflow-anchor:\s*none/s);
    expect(overlayCssSrc).toMatch(/\.vs-inline-collapsed\s*\{[^}]*overflow-anchor:\s*none/s);
    expect(contentIndexSrc).toContain('overflow-anchor: none');
  });
});
