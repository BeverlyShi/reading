/**
 * MergeReviewPanel.tsx — 去重「待确认」评审面（BEV-200 / 去重④ BEV-204-B）
 *
 * 把 203 引擎写下的 pending「确认合并」建议**汇总成一个面板批量过目**（评审定：不串行弹窗）。
 * 每条内嵌轻量并排对比（主 / 新），可【合并】或【保持独立】。合并是非破坏性 → 主按钮钴蓝、不用红。
 * facet「侧面标记」不在此面板出现（它走卡上的交叉引用小标，零打扰）。
 */

import { useState } from 'react';
import { ChevronDown, ChevronRight, Layers } from 'lucide-react';
import type { MergeSuggestion, CanvasNode } from '@/services/canvasService';

function CardPreview({ node, tag }: { node: CanvasNode; tag: string }) {
  const secs = node.detail?.sections ?? [];
  return (
    <div className="min-w-0 flex-1 rounded-lg border border-[var(--canvas-node-bd)] bg-[var(--canvas-node)] p-2.5">
      <div className="mb-1 text-[10px] font-medium text-[var(--canvas-sum)]">{tag}</div>
      <div className="truncate text-[12.5px] font-semibold text-[var(--canvas-accent-title)]" title={node.label}>{node.label}</div>
      {node.detail?.summary && (
        <p className="mt-1 line-clamp-3 text-[11px] leading-snug text-[var(--canvas-sum)]">{node.detail.summary}</p>
      )}
      {secs.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {secs.map((s, i) => (
            <span key={i} className="rounded bg-[var(--canvas-chip-bg)] px-1 py-0.5 text-[9px] text-[var(--canvas-chip-tx)]">{s.title || s.type}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export function MergeReviewPanel({ suggestions, onApply, onDismiss }: {
  suggestions: MergeSuggestion[];
  onApply: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const list = suggestions.filter(s => s.action === 'confirm_merge');
  if (list.length === 0) return null;

  return (
    <div className="nodrag absolute left-1/2 top-3 z-[1200] w-[440px] max-w-[92%] -translate-x-1/2">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center gap-2 rounded-lg border border-[var(--canvas-node-bd)] bg-[var(--canvas-node)] px-3 py-2 text-[12px] shadow-[var(--canvas-shadow)] transition-colors hover:bg-[var(--canvas-accent-tint)]"
      >
        <Layers className="h-3.5 w-3.5 flex-none text-[var(--canvas-accent)]" />
        <span className="font-medium text-[var(--canvas-title)]">{list.length} 处疑似重复待确认</span>
        {open
          ? <ChevronDown className="ml-auto h-3.5 w-3.5 text-[var(--canvas-sum)]" />
          : <ChevronRight className="ml-auto h-3.5 w-3.5 text-[var(--canvas-sum)]" />}
      </button>

      {open && (
        <div className="mt-1.5 flex max-h-[60vh] flex-col gap-2 overflow-y-auto rounded-lg border border-[var(--canvas-node-bd)] bg-[var(--canvas-node)] p-2.5 shadow-[var(--canvas-shadow-lg)]">
          {list.map(s => (
            <div key={s.id} className="rounded-lg border border-[var(--canvas-rule)] p-2">
              <div className="mb-2 flex items-stretch gap-2">
                <CardPreview node={s.existing} tag="已有（主）" />
                <CardPreview node={s.candidate} tag="新（并入）" />
              </div>
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => onDismiss(s.id)}
                  className="rounded-md px-2.5 py-1 text-[11px] text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-chip-bg)]"
                >保持独立</button>
                <button
                  type="button"
                  onClick={() => onApply(s.id)}
                  className="rounded-md bg-[var(--canvas-accent)] px-2.5 py-1 text-[11px] font-medium text-white transition-opacity hover:opacity-90"
                >合并</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
