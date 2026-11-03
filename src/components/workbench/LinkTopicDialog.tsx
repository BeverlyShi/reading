/**
 * LinkTopicDialog — 待办「⋯ → 关联到已有主题…」的搜索弹层（照原型 .design/workbench-home 的 LinkTopic 画板）。
 *
 * 与文档 `/` 菜单同一套 shadcn Command（cmdk）：搜索框 + 按状态分组（研究中 / 待研究 / 阶段完成）的候选，
 * ↑↓ 选、回车关联、Esc 关。阶段完成的主题也列出来——关联后待办上就显示「阶段完成」，打不打勾由用户定。
 * 过滤自己做（标题包含，不分大小写），命中的那段加粗；当前选中项受控，筛选变了落回第一条。
 */

import { useMemo, useState } from 'react';
import { Search } from '@/components/ui/icons';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { DIALOG } from '@/components/topics/TopicDialogs';
import { HOME_STATUS_ORDER, StatusDot } from '@/components/topics/topicVisuals';
import { useTranslation } from 'react-i18next';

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
  const { t } = useTranslation('workbench');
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
      label={t('linkTopic.title')}
      shouldFilter={false}
      value={value}
      onValueChange={setActive}
      className="h-auto rounded-none! bg-transparent p-0"
    >
      <label className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-muted-foreground">
        <Search aria-hidden="true" className="size-3" />
        <input
          autoFocus
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t('linkTopic.search')}
          aria-label={t('linkTopic.search')}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
      </label>
      <CommandList aria-label={t('linkTopic.listLabel')} className="max-h-[min(320px,50vh)] p-1">
        <CommandEmpty className="py-5 text-meta text-muted-foreground">
          {index.byType.question.length === 0 ? t('linkTopic.noTopics') : t('linkTopic.noMatch')}
        </CommandEmpty>
        {groups.map(({ status, pages }) => (
          <CommandGroup key={status} heading={STATUS_LABEL[status]} className="p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pt-1.5 **:[[cmdk-group-heading]]:pb-0.5 **:[[cmdk-group-heading]]:text-meta **:[[cmdk-group-heading]]:font-normal">
            {pages.map(page => (
              <CommandItem
                key={page.rel}
                value={page.rel}
                onSelect={() => onPick(page)}
                className="h-8 gap-2 rounded-md px-2 py-0 text-xs"
              >
                <StatusDot status={page.status as QuestionStatus} className="size-1.5" />
                <span className="min-w-0 flex-1 truncate" title={page.title}>
                  <Highlight text={page.title} query={q} />
                </span>
                <span className="hidden shrink-0 text-meta text-muted-foreground group-data-[selected=true]/command-item:inline">{t('linkTopic.enterLink')}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <div className="flex gap-3 border-t border-border px-3 py-2 text-meta text-muted-foreground">
        <span>{t('linkTopic.hintSelect')}</span>
        <span>{t('linkTopic.enterLink')}</span>
        <span>{t('linkTopic.hintClose')}</span>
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
  const { t } = useTranslation('workbench');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex w-[440px] max-w-[calc(100%-2rem)] flex-col')}>
          <DialogTitle className="sr-only">{t('linkTopic.title')}</DialogTitle>
          <LinkTopicBody index={index} onPick={onPick} />
        </DialogContent>
      )}
    </Dialog>
  );
}
