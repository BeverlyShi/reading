/**
 * TopicPickerPanel — 下拉菜单里的「选一个主题」面板：搜索框 + 主题列表，放在 DropdownMenuContent 里用。
 *
 * 输入的名字没有同名主题时，列表末尾多一项「新建主题「…」」；输入框里回车：恰好一个匹配就选它，否则新建。
 * 地图抽屉的「移到其他主题…」（带 ‹ 返回）和资料列表的「所在主题」（带当前主题打勾、移出主题）共用这一个。
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronLeft, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { TREE_ACTION } from '@/components/topics/workspaceTree';
import { StatusDot } from '@/components/topics/topicVisuals';

/** 候选主题；给了 status 就在左边画状态圆点，没给是一枚灰色色块（地图上的区域） */
export type TopicOption = { rel: string; title: string; status?: QuestionStatus };

export function TopicPickerPanel({ topics, currentRel, placeholder, onBack, onPick, onCreate, onDetach }: {
  topics: TopicOption[];
  /** 当前所在的主题：打勾，点它不算换 */
  currentRel?: string | null;
  placeholder?: string;
  /** 给了就在搜索框左边出 ‹ 返回 */
  onBack?: () => void;
  onPick: (rel: string) => void;
  onCreate?: (title: string) => void;
  /** 给了就在末尾出「移出主题，回到未归类」 */
  onDetach?: () => void;
}) {
  const { t } = useTranslation('map');
  const [query, setQuery] = useState('');
  const title = query.trim();
  const q = title.toLowerCase();
  const shown = q ? topics.filter(topic => topic.title.toLowerCase().includes(q)) : topics;
  const canCreate = !!onCreate && !!title && !topics.some(topic => topic.title.toLowerCase() === q);
  return (
    <>
      <div className="flex h-7 items-center gap-1 px-0.5">
        {onBack && (
          <button type="button" aria-label={t('drawer.back')} title={t('drawer.back')} onClick={onBack} className={cn(TREE_ACTION, 'size-5')}>
            <ChevronLeft className="size-3" />
          </button>
        )}
        <input
          autoFocus
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && title) {
              e.preventDefault();
              e.stopPropagation();
              if (shown.length === 1) onPick(shown[0].rel);
              else if (canCreate) onCreate?.(title);
              return;
            }
            // 打字别被菜单的首字母跳转吃掉；上下键、Esc 照常交给菜单
            if (!['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(e.key)) e.stopPropagation();
          }}
          placeholder={placeholder ?? (onCreate ? t('drawer.movePlaceholderCreate') : t('drawer.movePlaceholder'))}
          aria-label={t('drawer.searchTopics')}
          className="h-6 min-w-0 flex-1 bg-transparent px-1 text-xs outline-none placeholder:text-muted-foreground/70"
        />
      </div>
      <DropdownMenuSeparator />
      <div className="max-h-[240px] overflow-y-auto">
        {shown.map(topic => (
          <DropdownMenuItem key={topic.rel} className={MENU_ITEM} onClick={() => onPick(topic.rel)}>
            {topic.status
              ? <StatusDot status={topic.status} />
              : <span aria-hidden="true" className="h-[9px] w-3 shrink-0 rounded-[3px] bg-foreground/[0.08]" />}
            <span className="min-w-0 flex-1 truncate">{topic.title}</span>
            {topic.rel === currentRel && <Check aria-label={t('drawer.currentTopic')} className="size-3 text-primary" />}
          </DropdownMenuItem>
        ))}
        {canCreate && (
          <DropdownMenuItem className={MENU_ITEM} onClick={() => onCreate?.(title)}>
            <Plus className="size-3" /><span className="min-w-0 flex-1 truncate">{t('drawer.createTopic', { title })}</span>
          </DropdownMenuItem>
        )}
        {shown.length === 0 && !canCreate && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('drawer.noTopics')}</p>}
      </div>
      {onDetach && !title && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem className={cn(MENU_ITEM, 'text-muted-foreground')} onClick={onDetach}>
            <span aria-hidden="true" className="size-[9px] shrink-0 rounded-full border-[1.5px] border-dashed border-muted-foreground/60" />
            <span className="flex-1">{t('drawer.detachToUnsorted')}</span>
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}
