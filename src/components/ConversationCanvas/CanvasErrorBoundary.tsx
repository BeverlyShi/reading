/**
 * CanvasErrorBoundary — 画布渲染错误边界
 *
 * 捕获画布树渲染异常，展示友好的降级 UI + 「重新加载」按钮（重置边界状态触发重新渲染）。
 * 两层挂载：index.tsx 外壳 + CanvasInner.tsx 紧贴 ReactFlow。
 */

import { Component, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface Props {
  children: ReactNode;
  label?: string;
}

interface State {
  hasError: boolean;
  error?: Error;
}

export class CanvasErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[CanvasErrorBoundary${this.props.label ? ` ${this.props.label}` : ''}] 画布渲染失败:`, error, info);
  }

  resetBoundary = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex h-full w-full items-center justify-center bg-background">
        <div className="flex max-w-sm flex-col items-center gap-6 rounded-xl border border-border bg-card p-6 shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-danger/10">
            <AlertCircle className="h-6 w-6 text-danger" strokeWidth={1.5} />
          </div>
          <div className="flex flex-col gap-2 text-center">
            <h3 className="text-base font-semibold text-foreground">画布渲染出错</h3>
            <p className="text-[13px] text-muted-foreground">
              {this.state.error?.message || '发生未知错误，请尝试重新加载'}
            </p>
          </div>
          <Button
            onClick={this.resetBoundary}
            variant="default"
            size="sm"
            className="w-full"
          >
            重新加载
          </Button>
        </div>
      </div>
    );
  }
}
