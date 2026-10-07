/**
 * LegacyGroupsBanner — 书库里还留着合并前的旧分组时，主题区顶上的一条提示（照原型 home.js 的 P.banner）。
 */

import { History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { LegacyGroup } from '@/services/topics/legacyGroups';

export function LegacyGroupsBanner({ groups, onPick, onDismiss }: {
  groups: LegacyGroup[];
  onPick: () => void;
  onDismiss: () => void;
}) {
  const bookCount = new Set(groups.flatMap(group => group.bookIds)).size;
  return (
    <div role="region" aria-label="旧分组" className="mb-[22px] flex items-center gap-3 rounded-xl border border-primary/14 bg-primary/8 px-3.5 py-3 text-xs">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-primary">
        <History className="size-3.5" />
      </span>
      <div className="flex-1 leading-[1.55] text-foreground/80">
        <b className="font-semibold text-foreground">书库里还有 {groups.length} 个旧分组</b>（{bookCount} 份资料），是合并前的整理成果。可以把它们转成「待研究」主题，资料会一起放进去。
      </div>
      <Button size="sm" onClick={onPick} className="h-7 rounded-md bg-primary/10 px-2.5 text-[11px] text-primary hover:bg-primary/16">选择要转的分组</Button>
      <Button size="sm" variant="ghost" onClick={onDismiss} className="h-7 rounded-md px-2.5 text-[11px] text-foreground/70">以后再说</Button>
    </div>
  );
}
