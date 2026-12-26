import React from 'react';
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import { clearAllVideoCache } from '../../shared/storage';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[VideoSider] Floating card render error:', error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleClearAndRetry = async () => {
    try {
      await clearAllVideoCache();
    } catch {
      // ignore storage errors during recovery
    }
    this.setState({ hasError: false, errorMessage: '' });
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex h-full flex-col items-center justify-center bg-slate-50 px-6 text-center text-slate-800 dark:bg-slate-950 dark:text-slate-100">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-100 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <h2 className="text-[14.5px] font-semibold">悬浮卡片渲染遇到异常</h2>
        <p className="mt-1.5 max-w-[280px] break-words text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
          {this.state.errorMessage || '发生未知渲染错误，可点击重试恢复。'}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-brand-700"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重新加载界面</span>
          </button>
          <button
            type="button"
            onClick={() => void this.handleClearAndRetry()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>清空缓存并重试</span>
          </button>
        </div>
      </div>
    );
  }
}
