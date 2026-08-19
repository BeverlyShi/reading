/**
 * ArticleNode.tsx — 产出物节点（生成文章 批次C）
 *
 * 挂在范围框下方的一张白卡：文章标题 + 范围小字 + 状态行。生成中是占位态（转圈 +
 * 「生成中，点开可看」），点开面板能看流式、能停止；写完点开就是阅读。
 * 中断 / 出错也照样留在画布上——写了一半的文章仍是产出物，不是失败的痕迹。
 */

import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Handle, Position } from '@xyflow/react';
import { FileText, Loader2 } from 'lucide-react';
import type { CanvasArticleStatus } from '@/services/canvas/types';
import { NodeTools } from './canvasNodePrimitives';

export interface ArticleNodeData {
  articleId: string;
  title: string;
  status: CanvasArticleStatus;
  /** 范围小字：「来源：整份大纲」/「来源：<章名>」 */
  scopeLabel: string;
  onOpen?: (articleId: string) => void;
  /** hover 工具条「删除」：直接删，不二次确认（生成中的也删，写作随之停止） */
  onDelete?: (articleId: string) => void;
  [key: string]: unknown;
}
export type ArticleRFNode = Node<ArticleNodeData, 'articleNode'>;

/** 终态里需要一句话交代的两种（done 不显状态行——正文自己会说话）。 */
const STATUS_TEXT: Partial<Record<CanvasArticleStatus, string>> = {
  aborted: '已停止（保留半篇）',
  error: '生成失败',
};

function ArticleNodeInner({ data }: NodeProps<ArticleRFNode>) {
  const generating = data.status === 'generating';
  const statusText = STATUS_TEXT[data.status];

  return (
    <div
      className="group nodrag nopan relative w-full cursor-pointer rounded-[14px] border bg-[var(--canvas-node)] px-3 py-2.5 transition-colors"
      style={{ borderColor: 'var(--canvas-node-bd)', boxShadow: 'var(--canvas-shadow)' }}
      onClick={() => data.onOpen?.(data.articleId)}
      title="点开阅读这篇文章"
      data-testid="article-node"
    >
      {/* 工具条只放「删除」：产出物没有原文可看，追问也不从这里发起 */}
      <NodeTools id={data.articleId} onDelete={data.onDelete} />
      <div className="flex items-start gap-2">
        <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" strokeWidth={1.75} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-[var(--canvas-title)]">
            {data.title || '未命名文章'}
          </div>
          <div className="mt-0.5 truncate text-[10px] text-[var(--canvas-sum)]">{data.scopeLabel}</div>
          {generating && (
            <div className="mt-1.5 flex items-center gap-1 text-[11px] text-[var(--canvas-sum)]">
              <Loader2 className="h-3 w-3 animate-spin" />
              生成中，点开可看
            </div>
          )}
          {statusText && (
            <div className="mt-1.5 text-[11px] text-[var(--canvas-sum)]">{statusText}</div>
          )}
        </div>
      </div>
      <Handle
        id="t-top"
        type="target"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !min-h-0 !min-w-0 !border-0 !bg-transparent !opacity-0"
      />
    </div>
  );
}

export const ArticleNodeComp = memo(ArticleNodeInner, (a, b) => a.id === b.id && a.data === b.data);
