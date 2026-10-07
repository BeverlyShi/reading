import React, { ReactNode } from 'react';
import { logError } from '../services/errorLogSink';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * React ErrorBoundary 组件（class 组件）
 * 捕获子树的渲染异常，记录错误日志，展示兜底 UI
 */
export class AppErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    // 异步落盘，不阻塞渲染
    void logError({
      kind: 'react-boundary',
      message: error.message || 'React component error',
      stack: error.stack,
      componentStack: errorInfo.componentStack,
    });
  }

  handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen items-center justify-center bg-background">
          <div className="flex max-w-md flex-col items-center gap-3 rounded-lg bg-card p-4 shadow-sm">
            {/* 标题 */}
            <div className="text-center">
              <h1 className="text-sm font-semibold text-foreground">应用出错了</h1>
              <p className="mt-2 text-xs text-muted-foreground">
                遇到了未预期的问题，请尝试重新加载
              </p>
            </div>

            {/* 错误详情（仅在调试时展示） */}
            {import.meta.env.DEV && this.state.error && (
              <div className="w-full rounded-md bg-muted p-3">
                <p className="text-[11px] text-danger">
                  {this.state.error.message}
                </p>
                {this.state.error.stack && (
                  {/* design-token-exception: main 原 10px，只缩不放 */}
                  <pre className="mt-2 max-h-32 overflow-y-auto text-[10px] text-muted-foreground">
                    {this.state.error.stack}
                  </pre>
                )}
              </div>
            )}

            {/* 重新加载按钮 */}
            <button
              onClick={this.handleReload}
              className="mt-2 rounded-md bg-brand px-4 py-2 text-xs text-white transition-opacity hover:opacity-90 active:opacity-75"
            >
              重新加载
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default AppErrorBoundary;
