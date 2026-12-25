import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'An unexpected error interrupted this view.';
    return {
      hasError: true,
      message,
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[VJexa ErrorBoundary]', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const heading = this.props.title ?? 'Something went wrong';

    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-vj-surface px-4 text-vj-text">
        <div className="w-full max-w-md rounded-xl border border-vj-border-strong bg-vj-surface-elevated p-6 shadow-2xl">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-vj-warning-border bg-vj-warning-soft text-vj-warning-text">
              <AlertTriangle size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-semibold text-vj-text">{heading}</h1>
              <p className="mt-1 break-words text-sm text-vj-text-muted">{this.state.message}</p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={this.handleReset}
              className="vj-btn vj-btn-secondary vj-btn-lg"
            >
              <RotateCcw size={15} />
              Try Again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="vj-btn vj-btn-primary vj-btn-lg"
            >
              <RefreshCw size={15} />
              Reload App
            </button>
          </div>
        </div>
      </div>
    );
  }
}
