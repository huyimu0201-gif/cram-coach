import React from 'react';
import { AlertTriangle, RotateCcw, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Root and stage React ErrorBoundary preventing blank white screens
 * during unexpected rendering exceptions while offering clean recovery.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error',
    };
  }

  override componentDidCatch(_error: Error, _info: React.ErrorInfo) {
    // Error captured cleanly by boundary fallback UI without spamming console.error.
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  private handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="error-boundary-fallback"
        className="flex min-h-[60vh] w-full items-center justify-center p-6"
      >
        <div className="glass-panel max-w-md w-full rounded-3xl border border-[var(--danger)]/40 p-6 text-center space-y-4">
          <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--danger-tint)] text-[var(--danger)]">
            <AlertTriangle className="size-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-[var(--ink)]">
              {this.props.fallbackTitle || '页面遇到意外渲染错误，已拦截白屏'}
            </h2>
            <p className="text-xs text-[var(--mute)] leading-relaxed break-words">
              {this.state.errorMessage}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer hover:brightness-110 transition-all"
            >
              <RotateCcw className="size-3.5" />
              <span>恢复工作台</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2 text-xs font-medium text-[var(--ink)] cursor-pointer hover:border-[var(--accent)] transition-colors"
            >
              <RefreshCw className="size-3.5" />
              <span>刷新页面</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
