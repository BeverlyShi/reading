/**
 * ImportBooksDialog — 导入书籍节点弹窗（BEV-160 · 2026-06-10 评审定稿）
 *
 * 进项目默认空画布，用户点「导入书籍节点」→ 选同主题的一本书 → 整本节点导入画布。
 * 已导入的书显示 ✓「已导入」（置灰不可点）；全部导入后入口按钮在外层置灰。
 * 决策：整本导入（非框选）；逐本点击即导入，无需多选确认。
 */

import { Check } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

export function ImportBooksDialog({
  open,
  onOpenChange,
  books,
  importedIds,
  onImport,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** 同主题的书（含已导入的，用于显示 ✓ 状态） */
  books: Book[];
  /** 已导入节点的书 id */
  importedIds: string[];
  /** 点未导入的书 → 整本导入 */
  onImport: (bookId: string) => void;
}) {
  const importedSet = new Set(importedIds);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>导入书籍节点</DialogTitle>
          <DialogDescription>
            选择同主题的书，把它的<b className="text-foreground">全部节点</b>整本导入研究画布。
          </DialogDescription>
        </DialogHeader>

        {books.length === 0 ? (
          <div className="text-[13px] text-muted-foreground bg-muted/40 border border-dashed border-border rounded-xl p-5 text-center">
            该主题下没有可导入的书。<br />
            去内容库把同主题的书读起来，再回来导入。
          </div>
        ) : (
          <div className="max-h-[320px] overflow-y-auto -mx-1 px-1 flex flex-col gap-1.5">
            {books.map(b => {
              const done = importedSet.has(b.id);
              return (
                <button
                  key={b.id}
                  disabled={done}
                  onClick={() => { if (!done) onImport(b.id); }}
                  className={cn(
                    'flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors',
                    done
                      ? 'border-border bg-muted/40 opacity-60 cursor-default'
                      : 'border-border hover:bg-muted/50',
                  )}
                >
                  <span className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border',
                    done ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-border',
                  )}>
                    {done && <Check className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-semibold truncate">{b.title}</div>
                    {b.author && <div className="text-[11px] text-muted-foreground truncate">{b.author}</div>}
                  </div>
                  <span className={cn('text-[11px] shrink-0', done ? 'text-emerald-600 font-semibold' : 'text-muted-foreground')}>
                    {done ? '已导入' : '点击整本导入'}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
