/**
 * AddBooksDialog — 加入更多书籍弹窗（BEV-160 / D · AC1）
 *
 * 多选「同主题、未加入」的书。确认后由父级逐本进入其画布「框选加入」。
 * 决策4：当前书无主题时，本弹窗不会被打开（入口已置灰提示先归类）。
 */

import { useState } from 'react';
import { Check, BookPlus } from 'lucide-react';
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

export function AddBooksDialog({
  open,
  onOpenChange,
  candidates,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** 同主题、未加入项目的书 */
  candidates: Book[];
  /** 确认所选书 id（父级逐本进框选加入） */
  onConfirm: (bookIds: string[]) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const toggle = (id: string) => {
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const submit = () => {
    if (picked.size === 0) return;
    onConfirm([...picked]);
    setPicked(new Set());
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) setPicked(new Set()); onOpenChange(v); }}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>加入更多书籍</DialogTitle>
          <DialogDescription>
            选择同主题的书加入本研究。下一步将逐本进入其画布，<b className="text-foreground">框选</b>要加入全景的节点 / 簇。
          </DialogDescription>
        </DialogHeader>

        {candidates.length === 0 ? (
          <div className="text-[13px] text-muted-foreground bg-muted/40 border border-dashed border-border rounded-xl p-5 text-center">
            该主题下没有更多可加入的书了。<br />
            去内容库把同主题的书读起来，再回来加入研究。
          </div>
        ) : (
          <div className="max-h-[320px] overflow-y-auto -mx-1 px-1 flex flex-col gap-1.5">
            {candidates.map(b => {
              const on = picked.has(b.id);
              return (
                <button
                  key={b.id}
                  onClick={() => toggle(b.id)}
                  className={cn(
                    'flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors',
                    on ? 'border-primary bg-primary/[0.04] ring-[2px] ring-primary/10' : 'border-border hover:bg-muted/50',
                  )}
                >
                  <span className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border',
                    on ? 'bg-primary border-primary text-primary-foreground' : 'border-border',
                  )}>
                    {on && <Check className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-semibold truncate">{b.title}</div>
                    {b.author && <div className="text-[11px] text-muted-foreground truncate">{b.author}</div>}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
          <Button className="gap-1.5" disabled={picked.size === 0} onClick={submit}>
            <BookPlus className="h-4 w-4" />
            下一步 · 框选加入{picked.size > 0 ? `（${picked.size}）` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
