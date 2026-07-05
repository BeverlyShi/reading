/**
 * CanvasScopePill — 画布「按书聚焦」状态药丸（画布导航改版 · 步骤 2）
 *
 * 聚焦某本书时（focusBookId 有值），画布左上显示「只看《书名》✕」蓝色药丸——
 * 补上画布内此前缺失的「回全景出口」：现在聚焦一本书后，画布里没有任何指示器/退出口，回全景要回左栏。
 * 点击整枚药丸 = 回全景（清聚焦、其他书恢复正常；不关闭正在读的书，可边读边看全图）。
 *
 * 位置：left-3 top-12，落在画布内部「面包屑 / 主题 header chip」(left-3 top-3) 之下，不撞车。
 * 从画布列外层叠加，零改 ConversationCanvas 内部。design-spec：chip=full 圆角 / 11px / shadow-sm。
 */

import { X } from 'lucide-react';

interface CanvasScopePillProps {
  /** 当前聚焦书名；null = 未聚焦（不渲染） */
  bookTitle: string | null;
  /** 回全景：清聚焦，恢复全部书节点 */
  onClear: () => void;
}

export function CanvasScopePill({ bookTitle, onClear }: CanvasScopePillProps) {
  if (!bookTitle) return null;
  return (
    <button
      type="button"
      onClick={onClear}
      title="回到全景（显示全部书的节点）"
      className="absolute left-3 top-12 z-30 flex items-center gap-1.5 rounded-full bg-primary py-1 pl-3 pr-2.5 text-primary-foreground shadow-sm transition-colors hover:bg-primary/90"
    >
      <span className="max-w-[220px] truncate text-[11px] font-semibold">只看《{bookTitle}》</span>
      <X className="h-3 w-3 shrink-0 opacity-90" />
    </button>
  );
}
