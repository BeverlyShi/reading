/**
 * ConversationCanvas —— 右栏画布：ReactFlowProvider 外壳 + 对外导出。
 *
 * 编排组件见 ./CanvasInner，写作卡片见 ./WritingCardNode。本文件只负责用 ReactFlowProvider
 * 包壳，并以 scope key 在切换范围时整树重挂（丢弃上一范围的视图态）。
 */
import { ReactFlowProvider } from '@xyflow/react';
import { CanvasInner } from './CanvasInner';
import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import type { ConversationCanvasProps } from './types';

export function ConversationCanvas({ scope, readingPanelWidth }: ConversationCanvasProps) {
  // key 强制在切换范围（切书 / 书↔项目）时整树重挂，丢弃上一范围的视图态
  return (
    <CanvasErrorBoundary label="outer">
      <ReactFlowProvider>
        <CanvasInner
          key={`${scope.kind}:${scope.id}`}
          scope={scope}
          readingPanelWidth={readingPanelWidth}
        />
      </ReactFlowProvider>
    </CanvasErrorBoundary>
  );
}
