/**
 * SelectionActionBar —— 框选后的浮动操作条（画布框选 · 批 1）
 *
 * 底部中间浮出，只在选中至少一个节点时在场：数一数框住了什么、删掉、或者取消选择。
 * 删除不弹二次确认——挡在误删前面的是 Ctrl/⌘+Z 撤销（见 services/canvas/batchDelete）。
 */
import { Trash2, X } from 'lucide-react';

export function SelectionActionBar({ cardCount, regionCount, onDelete, onClear }: {
  cardCount: number;
  regionCount: number;
  onDelete: () => void;
  onClear: () => void;
}) {
  if (cardCount + regionCount === 0) return null;
  // 数量为 0 的那一半不占位：只选了区域时不该显示「0 张卡片」
  const parts = [
    ...(cardCount > 0 ? [`${cardCount} 张卡片`] : []),
    ...(regionCount > 0 ? [`${regionCount} 个区域`] : []),
  ];

  return (
    <div
      data-testid="selection-action-bar"
      className="absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 shadow-[var(--canvas-shadow)] backdrop-blur"
    >
      <span className="text-xs text-[var(--canvas-sum)]">已选中 {parts.join('、')}</span>
      <div className="h-4 w-px bg-[var(--canvas-node-bd)]" />
      <button
        type="button"
        onClick={onDelete}
        title="删除选中的卡片与区域（Delete 键；Ctrl/⌘+Z 可撤销）"
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--canvas-sum)] transition-colors hover:bg-[color-mix(in_srgb,var(--destructive)_10%,transparent)] hover:text-[var(--destructive)]"
      >
        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} /> 删除
      </button>
      <button
        type="button"
        onClick={onClear}
        title="取消选择（Esc）"
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.75} /> 取消选择
      </button>
    </div>
  );
}
