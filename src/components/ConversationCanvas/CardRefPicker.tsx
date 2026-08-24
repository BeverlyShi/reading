/**
 * CardRefPicker.tsx — 「关联卡片」选卡器（卡片引用与关联卡 · 批 2）
 *
 * 在卡片里选中一段文字点「关联卡片」后弹出：要么指向当前范围里已有的一张卡，要么就地
 * 新建一张关联卡片（选中的文字直接当新卡标题）。选完做什么由卡片决定——本组件只负责
 * 「挑哪一张」，不碰编辑器、不碰库。
 *
 * 同 ComponentDataForm：它是 Dialog（portal 到编辑器之外），所以打开期间卡片的
 * 「点卡外退出编辑」必须停手，否则挑到一半选区就没了，mark 落不回原来的文字上。
 */
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { scopeKey } from '@/services/canvasService';

/** 一次选卡请求：卡片记下当时的选区，选完由它自己打 mark。 */
export interface CardRefPickRequest {
  sourceCardId: string;
  /** 选中的文字：给「新建」预填标题，也在弹窗里回显一眼 */
  selectedText: string;
  onPick: (targetCardId: string) => void;
  onCreate: () => void;
}

export function CardRefPicker({ request, onClose }: {
  request: CardRefPickRequest | null;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const cards = useCanvasCardStore(s => s.cards);

  // 每次重新打开都从空搜索开始，不留上一次的残词
  useEffect(() => { if (request) setQuery(''); }, [request]);

  const source = request ? cards.find(c => c.id === request.sourceCardId) : undefined;
  const key = source ? scopeKey(source.scope) : null;
  const q = query.trim().toLowerCase();
  const list = key === null ? [] : cards.filter(c => (
    c.id !== request?.sourceCardId
    && scopeKey(c.scope) === key
    && (!q || c.title.toLowerCase().includes(q))
  ));

  return (
    <Dialog open={request !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">
            把「{request?.selectedText.trim() || '选中的文字'}」关联到
          </DialogTitle>
        </DialogHeader>
        <input
          className="mt-4 h-8 w-full rounded-lg border border-border bg-background px-2.5 text-[13px] outline-none focus:border-ring"
          value={query}
          placeholder="搜索卡片标题"
          autoFocus
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.stopPropagation()}
        />
        <div className="mt-3 flex max-h-[40vh] flex-col gap-1 overflow-y-auto">
          {list.length === 0 ? (
            <div className="px-1 py-6 text-center text-xs text-muted-foreground">
              这个范围里还没有别的卡片
            </div>
          ) : list.map(card => (
            <button
              key={card.id}
              type="button"
              className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/60"
              onClick={() => request?.onPick(card.id)}
            >
              <span className="truncate text-[13px]">
                {card.title || <span className="text-muted-foreground">未命名卡片</span>}
              </span>
              {card.collapsed && (
                <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  已收起
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="mt-5 flex justify-between gap-2">
          <Button variant="outline" size="sm" className="rounded-lg" onClick={() => request?.onCreate()}>
            新建关联卡片
          </Button>
          <Button variant="ghost" size="sm" className="rounded-lg" onClick={onClose}>取消</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
