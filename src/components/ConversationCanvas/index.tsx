/**
 * ConversationCanvas —— 右栏对话驱动画布：ReactFlowProvider 外壳 + 对外导出。
 *
 * 编排组件见 ./CanvasInner；十余个单职能 hook 见 ./hooks/*，浮层 JSX 见 ./CanvasOverlays，
 * 布局/树/岛/合并等纯逻辑见 ./canvas* 各模块。本文件只负责用 ReactFlowProvider 包壳，
 * 并以 scope key 在切换范围时整树重挂（丢弃上一范围的视图态）。
 */
import { ReactFlowProvider } from '@xyflow/react';
import { CanvasInner } from './CanvasInner';
import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import type { ConversationCanvasProps } from './types';

export function ConversationCanvas({ bookId, scope, curate, onReadSource, readingPanelWidth, focusBookId, onOpenAgent }: ConversationCanvasProps) {
  // key 强制在切换范围（切书 / 书↔项目）时整树重挂，丢弃上一范围的视图态（展开/选中/框选等）
  return (
    <CanvasErrorBoundary label="outer">
      <ReactFlowProvider>
        <CanvasInner
          key={scope ? `${scope.kind}:${scope.id}` : `book:${bookId}`}
          bookId={bookId} scope={scope} curate={curate} onReadSource={onReadSource}
          readingPanelWidth={readingPanelWidth} focusBookId={focusBookId} onOpenAgent={onOpenAgent}
        />
      </ReactFlowProvider>
    </CanvasErrorBoundary>
  );
}
