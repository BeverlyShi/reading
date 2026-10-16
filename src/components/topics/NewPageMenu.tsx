/**
 * NewPageMenu — 主题里「新建」下拉的公共部分：新建总结 / 新建概念… / 新建实体…
 *
 * 总结点了直接建（「未命名总结」）；概念 / 实体要先起名（名字全库唯一），点了不关菜单、原地换成起名框：
 * 回车新建；名字已是同类页就回车打开那一页（它照旧属于原来的主题），被别的类型占用就拦住。
 * 标签条「+」与主题首页组名行「新建 ▾」共用。下拉的开合与「正在起名」由宿主管，这里只报意图，
 * 落盘、开标签、提示归调用方。
 */

import { useState } from 'react';
import { ChevronLeft, FilePlus, Lightbulb, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { checkKnowledgeName, KNOWLEDGE_LABEL, type KnowledgeKind } from '@/services/topics/createKnowledge';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { TREE_ACTION } from '@/components/topics/workspaceTree';

export interface NewPageActions {
  index: WikiIndex;
  onNewSummary: () => void;
  /** 名字可用：新建这一页（属于当前主题） */
  onNewKnowledge: (kind: KnowledgeKind, name: string) => void;
  /** 名字已是同类页：打开它，不新建 */
  onOpenExisting: (rel: string) => void;
}

const KIND_ICON = { concept: Lightbulb, entity: User } as const;

/** 下拉里的三项；概念 / 实体那两项点了不关菜单，交给宿主切到起名框 */
export function NewPageItems({ actions, onNaming }: { actions: NewPageActions; onNaming: (kind: KnowledgeKind) => void }) {
  const { t } = useTranslation('map');
  return (
    <>
      <DropdownMenuItem className={MENU_ITEM} onClick={actions.onNewSummary}>
        <FilePlus aria-hidden="true" className="size-3" /><span className="flex-1">{t('drawer.newSummary')}</span>
      </DropdownMenuItem>
      {(['concept', 'entity'] as const).map(kind => {
        const Icon = KIND_ICON[kind];
        return (
          <DropdownMenuItem key={kind} className={MENU_ITEM} closeOnClick={false} onClick={() => onNaming(kind)}>
            <Icon aria-hidden="true" className="size-3" />
            <span className="flex-1">{t(kind === 'concept' ? 'drawer.newConcept' : 'drawer.newEntity')}</span>
          </DropdownMenuItem>
        );
      })}
    </>
  );
}

/** 起名框：‹ 返回 + 输入框，下面一行提示这个名字回车会怎样 */
export function KnowledgeNamePanel({ kind, actions, onBack, onDone }: {
  kind: KnowledgeKind;
  actions: NewPageActions;
  onBack: () => void;
  /** 回车生效后关菜单 */
  onDone: () => void;
}) {
  const { t } = useTranslation('map');
  const [name, setName] = useState('');
  const label = KNOWLEDGE_LABEL[kind];
  const check = checkKnowledgeName({ index: actions.index, kind, name });
  const hint = check.state === 'empty' ? null
    : check.state === 'new' ? t('drawer.knowledgeEnterCreate', { label: label.toLowerCase() })
      : check.state === 'exists' && check.hit ? t('drawer.knowledgeEnterOpen', { label: label.toLowerCase(), title: check.hit.title })
        : check.message;
  const blocked = check.state !== 'new' && check.state !== 'exists';
  return (
    <>
      <div className="flex h-7 items-center gap-1 px-0.5">
        <button type="button" aria-label={t('drawer.back')} title={t('drawer.back')} onClick={onBack} className={cn(TREE_ACTION, 'size-5')}>
          <ChevronLeft className="size-3" />
        </button>
        <input
          autoFocus
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              if (check.state === 'new') { onDone(); actions.onNewKnowledge(kind, check.name); }
              else if (check.state === 'exists' && check.hit) { onDone(); actions.onOpenExisting(check.hit.rel); }
              return;
            }
            // 打字别被菜单的首字母跳转吃掉；上下键、Esc 照常交给菜单
            if (!['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(e.key)) e.stopPropagation();
          }}
          placeholder={t('drawer.knowledgeNamePlaceholder', { label: label.toLowerCase() })}
          aria-label={t('drawer.knowledgeNamePlaceholder', { label: label.toLowerCase() })}
          className="h-6 min-w-0 flex-1 bg-transparent px-1 text-xs outline-none placeholder:text-muted-foreground/70"
        />
      </div>
      {hint && (
        <>
          <DropdownMenuSeparator />
          <p className={cn('max-w-[280px] px-2 py-1.5 text-xs', blocked ? 'text-destructive' : 'text-muted-foreground')}>{hint}</p>
        </>
      )}
    </>
  );
}
