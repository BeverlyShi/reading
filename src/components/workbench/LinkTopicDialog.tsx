/**
 * LinkTopicDialog — 待办「⋯ → 关联到已有主题…」的搜索弹层（照原型 .design/workbench-home 的 LinkTopic 画板）。
 *
 * 与文档 `/` 菜单同一套 shadcn Command（cmdk）：搜索框 + 按状态分组（研究中 / 待研究 / 阶段完成）的候选，
 * ↑↓ 选、回车关联、Esc 关。阶段完成的主题也列出来——关联后待办上就显示「阶段完成」，打不打勾由用户定。
 * 过滤自己做（标题包含，不分大小写），命中的那段加粗；当前选中项受控，筛选变了落回第一条。
 */

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { DIALOG } from '@/components/topics/TopicDialogs';
import { HOME_STATUS_ORDER, StatusDot } from '@/components/topics/topicVisuals';

/** 标题里命中的那段加粗 */
function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <b className="font-semibold">{text.slice(at, at + query.length)}</b>
      {text.slice(at + query.length)}
    </>
  );
}

function LinkTopicBody({ index, onPick }: {
  index: WikiIndex;
  onPick: (page: WikiPage) => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => HOME_STATUS_ORDER
    .map(status => ({
      status,
      pages: index.byType.question.filter(page => page.status === status && (!q || page.title.toLowerCase().includes(q))),
    }))
    .filter(group => group.pages.length > 0), [index, q]);
  const visible = groups.flatMap(group => group.pages.map(page => page.rel));
  const value = visible.includes(active) ? active : visible[0] ?? '';

  return (
    <Command
      label="关联到已有主题"
      shouldFilter={false}
      value={value}
      onValueChange={setActive}
      className="h-auto rounded-none! bg-transparent p-0"
    >
      <label className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-muted-foreground">
        <Search aria-hidden="true" className="size-[15px]" />
        <input
          autoFocus
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="搜索主题"
          aria-label="搜索主题"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
      </label>
      <CommandList aria-label="主题" className="max-h-[min(320px,50vh)] p-1">
        <CommandEmpty className="py-5 text-xs text-muted-foreground">
          {index.byType.question.length === 0 ? '还没有主题，可以用「开始研究」新建一个' : '没有匹配的主题'}
        </CommandEmpty>
        {groups.map(({ status, pages }) => (
          <CommandGroup key={status} heading={STATUS_LABEL[status]} className="p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-1.5 **:[[cmdk-group-heading]]:pb-0.5 **:[[cmdk-group-heading]]:text-[11px] **:[[cmdk-group-heading]]:font-normal">
            {pages.map(page => (
              <CommandItem
                key={page.rel}
                value={page.rel}
                onSelect={() => onPick(page)}
                className="h-8 gap-2 rounded-md px-2 py-0 text-[13px]"
              >
                <StatusDot status={page.status as QuestionStatus} className="size-1.5" />
                <span className="min-w-0 flex-1 truncate" title={page.title}>
                  <Highlight text={page.title} query={q} />
                </span>
                <span className="hidden shrink-0 text-[11px] text-muted-foreground group-data-[selected=true]/command-item:inline">↵ 关联</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <div className="flex gap-3 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
        <span>↑↓ 选择</span>
        <span>↵ 关联</span>
        <span>esc 关闭</span>
      </div>
    </Command>
  );
}

export function LinkTopicDialog({ open, index, onOpenChange, onPick }: {
  open: boolean;
  index: WikiIndex;
  onOpenChange: (open: boolean) => void;
  /** 选中一个主题（弹层由调用方关） */
  onPick: (page: WikiPage) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex w-[440px] max-w-[calc(100%-2rem)] flex-col')}>
          <DialogTitle className="sr-only">关联到已有主题</DialogTitle>
          <LinkTopicBody index={index} onPick={onPick} />
        </DialogContent>
      )}
    </Dialog>
  );
}
