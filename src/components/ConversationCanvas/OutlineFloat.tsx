/**
 * OutlineFloat — 研究大纲画布浮层（画布导航改版 · 步骤 3）
 *
 * 大纲从「左栏 tab」（与目录/阅读互斥）搬到「画布右上浮层」：看大纲不再顶掉正在读的书，与阅读并存。
 * 复用现有 <OutlineSidebar/>（零 props、从 canvasStore 自取数据、零改动），只换外壳容器。
 *  - 开关按钮常驻画布列右上（top-right 角画布原本空置，不撞现有 chrome）。
 *  - 浮层受控（open/onToggle 由父级持有）：BEV-295 打开子话题详情时父级自动开浮层承担导航。
 * design-spec：按钮 rounded-lg / 安静款 brand｜浮层 rounded-xl + shadow-lg 弹层。
 */

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ListTree, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { OutlineSidebar } from './OutlineSidebar';

interface OutlineFloatProps {
  /** 浮层是否展开 */
  open: boolean;
  /** 切换展开/收起 */
  onToggle: () => void;
}

export function OutlineFloat({ open, onToggle }: OutlineFloatProps) {
  // 关闭一致性（与 TopicNavigator 同一套约定）：Esc 关浮层。capture + preventDefault，
  // 让画布 Esc 级联经 defaultPrevented 感知「已被浮层消费」。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onToggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onToggle]);

  return (
    <div className="pointer-events-none absolute right-3 top-3 z-30 flex flex-col items-end gap-1.5">
      <button
        type="button"
        onClick={onToggle}
        title="研究大纲（画布结论投影）"
        className={cn(
          'pointer-events-auto flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium shadow-sm transition-colors',
          open
            ? 'border-primary bg-primary/10 text-primary'
            : 'border-border bg-background text-foreground hover:text-primary',
        )}
      >
        <ListTree className="h-[15px] w-[15px]" /> 大纲
      </button>

      {open && (
        <>
          {/* 点击外部关闭层：portal 到 body，避免被任何 transform 祖先改写包含块（TopicNavigator 同款教训）。
              z-20 < 本浮层容器 z-30 → 点浮层本体不受影响，点其余任意处关闭。 */}
          {createPortal(
            <div className="fixed inset-0 z-20" onClick={onToggle} />,
            document.body,
          )}
          <div className="pointer-events-auto flex w-[300px] flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-border pl-3 pr-1.5">
              <span className="text-[11px] font-bold tracking-wide text-muted-foreground">研究大纲 · 画布结论投影</span>
              <button
                type="button"
                onClick={onToggle}
                title="收起大纲"
                className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {/* 本容器限高 + 滚动；OutlineSidebar 的 h-full 在此自适应、其自带 overflow 不再二次滚动 */}
            <div className="overflow-y-auto" style={{ maxHeight: 'min(60vh, 520px)' }}>
              <OutlineSidebar />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
