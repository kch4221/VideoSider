import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  MessageSquare,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { QUICK_ASK_CHIPS } from '../../shared/prompts';
import type { ChatMessage, TranscriptData } from '../../shared/types';
import { MarkdownWithTimestamps } from './MarkdownWithTimestamps';

interface ChatTabProps {
  messages: ChatMessage[];
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  transcript: TranscriptData | null;
  onSend: (question: string) => void;
  onStop: () => void;
  onClear: () => void;
  onSeek: (seconds: number) => void;
}

export const ChatTab: React.FC<ChatTabProps> = ({
  messages,
  streamingText,
  isStreaming,
  error,
  transcript,
  onSend,
  onStop,
  onClear,
  onSeek,
}) => {
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [messages.length, streamingText, isStreaming]);

  const submit = (text?: string) => {
    const q = (text ?? input).trim();
    if (!q || isStreaming) return;
    setInput('');
    onSend(q);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top status bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200/80 bg-white px-3 py-2 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400">
        <span>
          {transcript
            ? `已关联 ${transcript.segments.length} 条字幕上下文 (${transcript.sourceLabel})`
            : '暂无字幕，发送问题时将自动尝试获取字幕'}
        </span>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            disabled={isStreaming}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-500 transition hover:bg-slate-100 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-slate-800"
            title="清空当前视频对话"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空</span>
          </button>
        )}
      </div>

      {/* Chat Messages */}
      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {messages.length === 0 && !isStreaming && (
          <div className="space-y-3 py-4">
            <div className="text-center">
              <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300">
                <MessageSquare className="h-5 w-5" />
              </div>
              <p className="text-[13px] font-medium text-slate-800 dark:text-slate-100">
                基于当前视频内容随时提问
              </p>
              <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                回答中的时间戳可直接点击跳转播放器
              </p>
            </div>

            <div className="space-y-1.5 pt-1">
              {QUICK_ASK_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => submit(chip)}
                  className="flex w-full items-center gap-2 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-left text-[12.5px] text-slate-700 transition hover:border-brand-300 hover:bg-brand-50/40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-brand-500/40 dark:hover:bg-brand-500/10"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                  <span>{chip}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[90%] rounded-2xl px-3 py-2 text-[13px] ${
                msg.role === 'user'
                  ? 'rounded-br-sm bg-brand-600 text-white shadow-sm'
                  : 'rounded-bl-sm border border-slate-200/80 bg-white text-slate-800 shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100'
              }`}
            >
              {msg.role === 'user' ? (
                <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</p>
              ) : (
                <MarkdownWithTimestamps content={msg.content} onSeek={onSeek} />
              )}
            </div>
          </div>
        ))}

        {isStreaming && (
          <div className="flex justify-start">
            <div className="max-w-[90%] rounded-2xl rounded-bl-sm border border-slate-200/80 bg-white px-3 py-2 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              {streamingText ? (
                <MarkdownWithTimestamps content={streamingText} onSeek={onSeek} />
              ) : (
                <span className="text-[12.5px] text-slate-400">正在思考...</span>
              )}
              <span className="mt-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-brand-500 align-middle" />
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-slate-200/80 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 focus-within:border-brand-500 focus-within:bg-white dark:border-slate-700 dark:bg-slate-800/80 dark:focus-within:border-brand-400 dark:focus-within:bg-slate-900">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder="就这个视频提问… (Enter 发送，Shift+Enter 换行)"
            className="max-h-28 flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500 text-white transition hover:bg-rose-600"
              title="停止生成"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => submit()}
              disabled={!input.trim()}
              className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
              title="发送"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
