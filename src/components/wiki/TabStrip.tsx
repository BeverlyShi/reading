/**
 * TabStrip — 一栏顶部的标签条（浏览器式标签页）
 *
 * 样式照定稿原型：整宽 36px、浅灰底（muted）、没有底线，标签贴底排；当前标签是白底、顶部两角圆角 7、
 * 与下方白底正文连成一片（两者之间不能有分界线），非当前标签只是淡色文字，悬停变深。标签 30px 高、
 * 最大宽 240、字号 12，名字前不出类型点、图钉或任何图形，当前标签名字加粗。✕ 悬停才出（visibility，
 * 不是 display：出不出都不改标签宽度），钉住的标签不出 ✕。分屏时右端多一个「关闭此栏」。
 * 前进 / 后退按钮只在调用方给了 onBack / onForward 时才出（整屏阅读页还在用；wiki 外壳不再给）。
 *
 * **标签条绝不横向滚**：标签一律 `flex:0 1 auto` + `min-w-0`，位置不够就一起压、标题 truncate，
 * 压到极限也还剩 ✕（它不参与收缩）。滚动条一出现就说明这条已经不是标签条了。
 *
 * 主题工作区给 `addMenu`：标签末尾一个「+」，点开是「新建总结 / 新建概念… / 新建实体…」（NewPageMenu，
 * 概念实体原地换成起名框）+ 本主题的总结、概念、实体分组列出（已开着标签的打勾，点了只切过去）。
 *
 * 拖动排序（手势在 useTabDrag）：被拖的那个跟着指针平移并提到最上层，其余按落点用 transform
 * 滑开让位（150ms），松手才真正派 reorder / moveToPane —— 拖动中不动状态，React 只在收尾时重排，
 * 肉眼看不出跳变。让位的落点与 reducer 用同一只 insertIndex 算，钉住区与未钉住区不互相插队。
 * 投放命中区（`data-tab-strip`）是整条标签条，拖到最后一个标签右边的空白处也算落在条上。
 *
 * 右键菜单走 ui/context-menu；「在本页打开」「钉住」从原先的卡片栏头挪进来了——栏头已经撤掉，
 * 那两件事只剩这一个入口。宿主页标签（main）只是不能关、不能钉、不能拖，右键照样能复制链接。
 *
 * 主题页与订阅速递给 `hideMain`：宿主标签（主题概览 / 速递目录）不画出来，标签条只放用户开的文档与原文，没开标签时
 * 这条仍在，只是一个标签都没有。状态机不动——main 照旧存在、钉住、关不掉，
 * 「关掉最后一个标签落回 main」全靠它；藏掉之后 DOM 少一格，拖拽落点按 domIndexToTabIndex 补回来。
 */

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import { pageTitleFromRel } from '@/services/wiki/refClipboard';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { KnowledgeNamePanel, NewPageItems, type NewPageActions } from '@/components/topics/NewPageMenu';
import { domIndexToTabIndex, insertIndex, type Pane, type PageTab } from './pageTabs';
import { REVIEW_DOT } from './wikiVisuals';
import type { TabDragState } from './useTabDrag';

/** 调用方自定的标签文案：主题工作区里原文标签显示书名（rel 是 `book:<id>` 哨兵，索引里查不到） */
export interface TabLabel {
  title: string;
  /** 悬停提示；不给就是 rel（标签窄会截断，靠它看全名） */
  tooltip?: string;
  /** 待审查小点按哪个文件查：标签 rel 不是文件路径时给（速递的日期标签 → digests/<日期>.md） */
  reviewRel?: string;
}

/** 标签末尾「+」菜单：新建总结 / 概念 / 实体 + 本主题的这三类页面（主题工作区才给） */
export interface TabAddMenu extends Omit<NewPageActions, 'index'> {
  /** 本主题的总结、概念、实体，各自最近更新的在前 */
  outputs: WikiPage[];
  concepts: WikiPage[];
  entities: WikiPage[];
  /** 已经开着标签的 rel：菜单里打勾 */
  openRels: Set<string>;
  /** 开 / 切到这一页（已开的只切过去） */
  onOpen: (rel: string) => void;
}

export function TabStrip({
  pane, index, mainTitle, pageActions = true, labelOf, hideMain, drag, split, onActivate, onClose, onCloseOthers, onCloseRight,
  onTogglePin, onSplit, onOpenPage, onDragStart, onBack, onForward, onClosePane, addMenu,
}: {
  pane: Pane;
  index: WikiIndex;
  /** 宿主页标签（main）的标题由外壳给：输出页这类标题不在索引里的，只有调用方说了算 */
  mainTitle: string;
  /** 右键菜单里「在本页打开」「复制页面链接」：标签不是 wiki 页（订阅原文）时给 false 藏掉 */
  pageActions?: boolean;
  /** 给了就按它起标签名；返回 null 的标签退回页面标题 */
  labelOf?: (tab: PageTab) => TabLabel | null;
  /** 主题页：宿主标签不画出来（状态机里照旧在） */
  hideMain?: boolean;
  /** 正在拖的标签（任一栏）：本栏据此算让位 */
  drag: TabDragState | null;
  /** 已经分屏：右键菜单那一项从「在右侧分屏打开」变成「移到另一栏」 */
  split: boolean;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  onCloseRight: (tabId: string) => void;
  onTogglePin: (tabId: string) => void;
  /** 单栏时在右侧分出一栏放它；已分屏时移到另一栏 */
  onSplit: (tabId: string) => void;
  /** 在本页打开：离开标签工作区，整页跳到那一页 */
  onOpenPage: (rel: string) => void;
  onDragStart: (e: React.PointerEvent, tab: PageTab, paneId: string) => void;
  /** 给了才出后退 / 前进按钮（整屏阅读页用；wiki 外壳不给） */
  onBack?: () => void;
  onForward?: () => void;
  /** 仅分屏时给：点了关掉这一栏全部标签 */
  onClosePane?: () => void;
  /** 给了就在标签末尾出「+」菜单 */
  addMenu?: TabAddMenu;
}) {
  const { t } = useTranslation('page');
  const active = pane.tabs.find(tab => tab.id === pane.activeId);
  const from = drag && drag.paneId === pane.id ? pane.tabs.findIndex(tab => tab.id === drag.tabId) : -1;
  // 落点：拖到本栏标签条上才有，且要按钉住区夹一次——让位得停在松手后真正落的那一格
  const rest = drag ? pane.tabs.filter(tab => tab.id !== drag.tabId) : pane.tabs;
  const to = drag?.target?.kind === 'strip' && drag.target.paneId === pane.id
    ? insertIndex(rest, drag.pinned, domIndexToTabIndex(pane, drag.target.index, hideMain))
    : -1;

  // 标签一律等宽（同 Chrome）：放不下时一起等比例变窄，窄到 TAB_MIN 再多就横向滚动。
  // 点 ✕ 关掉一个后宽度先钉住不动，鼠标离开标签条再重排——下一个 ✕ 正好落在指针底下，能连着点
  const [frozenWidth, setFrozenWidth] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [pane.activeId, pane.tabs.length]);

  /** 让位：拖动方向上被跨过的标签整体平移一个标签宽 */
  function shiftOf(i: number): number {
    if (!drag || to === -1 || i === from) return 0;
    if (from === -1) return i >= to ? drag.width : 0; // 从另一栏拖进来：插入位起往右让
    if (from < to && i > from && i <= to) return -drag.width;
    if (from > to && i >= to && i < from) return drag.width;
    return 0;
  }

  return (
    // 整条可拖窗口：标签（role=tab）与按钮 Tauri 自己会放行，只有空白处拖得动
    <div data-tab-strip={pane.id} data-tauri-drag-region="deep" className="h-9 shrink-0 flex items-end gap-0.5 pl-3 pr-1.5 bg-muted">
      {onBack && onForward && (
        <div className="self-center shrink-0 flex items-center gap-0.5 mr-1">
          <NavButton label={t('tabs.back')} disabled={!active || active.cursor === 0} onClick={onBack}>
            <ChevronLeft className="size-3" />
          </NavButton>
          <NavButton label={t('tabs.forward')} disabled={!active || active.cursor >= active.history.length - 1} onClick={onForward}>
            <ChevronRight className="size-3" />
          </NavButton>
          <span aria-hidden className="shrink-0 w-px h-[18px] ml-1 bg-border" />
        </div>
      )}
      <div
        ref={listRef}
        role="tablist"
        aria-label={t('tabs.label')}
        onMouseLeave={() => setFrozenWidth(null)}
        className="min-w-0 shrink flex items-end gap-0.5 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {pane.tabs.map((tab, i) => {
          // 藏起来的宿主标签连 data-tab-id 都不留：拖拽命中判定数的就是它
          if (hideMain && tab.main) return null;
          return (
            <Tab
              key={tab.id}
              tab={tab}
              index={index}
              mainTitle={mainTitle}
              pageActions={pageActions}
              labelOf={labelOf}
              pane={pane}
              position={i}
              split={split}
              active={tab.id === pane.activeId}
              dragging={drag?.tabId === tab.id}
              offset={drag?.tabId === tab.id ? drag.dx : shiftOf(i)}
              animated={!!drag && drag.tabId !== tab.id}
              onActivate={() => onActivate(tab.id)}
              frozenWidth={frozenWidth}
              onClose={() => onClose(tab.id)}
              onCloseByButton={width => { setFrozenWidth(width); onClose(tab.id); }}
              onCloseOthers={() => onCloseOthers(tab.id)}
              onCloseRight={() => onCloseRight(tab.id)}
              onTogglePin={() => onTogglePin(tab.id)}
              onSplit={() => onSplit(tab.id)}
              onOpenPage={() => onOpenPage(tab.rel)}
              onDragStart={e => onDragStart(e, tab, pane.id)}
            />
          );
        })}
      </div>
      {addMenu && <AddMenu menu={addMenu} index={index} />}
      <span aria-hidden className="flex-1" />
      {onClosePane && (
        <NavButton label={t('tabs.closePane')} onClick={onClosePane}>
          <X className="size-3" />
        </NavButton>
      )}
    </div>
  );
}

/** 标签末尾的「+」：上面三项新建，下面按 总结 / 概念 / 实体 分组列本主题的页面（空组不出） */
function AddMenu({ menu, index }: { menu: TabAddMenu; index: WikiIndex }) {
  const { t } = useTranslation('page');
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState<KnowledgeKind | null>(null);
  const actions: NewPageActions = { ...menu, index };
  const groups = [
    { key: 'output', label: t('tabs.groupSummaries'), pages: menu.outputs },
    { key: 'concept', label: t('tabs.groupConcepts'), pages: menu.concepts },
    { key: 'entity', label: t('tabs.groupEntities'), pages: menu.entities },
  ].filter(group => group.pages.length > 0);
  return (
    <DropdownMenu open={open} onOpenChange={next => { setOpen(next); if (!next) setNaming(null); }}>
      <DropdownMenuTrigger
        aria-label={t('tabs.addSummary')}
        title={t('tabs.addSummary')}
        className="mb-[3px] ml-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:text-foreground"
      >
        <Plus aria-hidden="true" className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-[240px] max-w-[360px]">
        {naming ? (
          <KnowledgeNamePanel kind={naming} actions={actions} onBack={() => setNaming(null)} onDone={() => { setOpen(false); setNaming(null); }} />
        ) : (
          <>
            <NewPageItems actions={actions} onNaming={setNaming} />
            {groups.map(group => (
              <DropdownMenuGroup key={group.key}>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="px-2 pt-1.5 pb-0.5 text-[11px] font-normal">{group.label}</DropdownMenuLabel>
                {group.pages.map(page => {
                  const updated = formatMonthDayFromMs(page.mtimeMs);
                  const isOpen = menu.openRels.has(page.rel);
                  return (
                    <DropdownMenuItem
                      key={page.rel}
                      data-open={isOpen ? '' : undefined}
                      className={MENU_ITEM}
                      onClick={() => menu.onOpen(page.rel)}
                    >
                      <span className="flex size-3 shrink-0 items-center justify-center">
                        {isOpen && <Check aria-hidden="true" className="size-3" />}
                      </span>
                      <span title={page.title} className="min-w-0 flex-1 truncate">{page.title}</span>
                      {updated && <span className="shrink-0 text-[11px] text-muted-foreground/70">{updated}</span>}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuGroup>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Tab({
  tab, index, mainTitle, pageActions, labelOf, pane, position, active, split, dragging, offset, animated, frozenWidth,
  onActivate, onClose, onCloseByButton, onCloseOthers, onCloseRight, onTogglePin, onSplit, onOpenPage, onDragStart,
}: {
  tab: PageTab;
  index: WikiIndex;
  mainTitle: string;
  pageActions: boolean;
  labelOf?: (tab: PageTab) => TabLabel | null;
  pane: Pane;
  position: number;
  active: boolean;
  split: boolean;
  /** 正被拖的就是这一个：跟手平移并提到最上层 */
  dragging: boolean;
  offset: number;
  /** 让位要带过渡，跟手的那个不带（否则追不上指针） */
  animated: boolean;
  /** 刚点 ✕ 关过标签、鼠标还没离开标签条：宽度钉在这个值上 */
  frozenWidth: number | null;
  onActivate: () => void;
  onClose: () => void;
  /** 点标签上的 ✕：带上这个标签当时的宽度，好让剩下的先保持原宽 */
  onCloseByButton: (width: number) => void;
  onCloseOthers: () => void;
  onCloseRight: () => void;
  onTogglePin: () => void;
  onSplit: () => void;
  onOpenPage: () => void;
  onDragStart: (e: React.PointerEvent) => void;
}) {
  const { t } = useTranslation('page');
  const page = index.byRel.get(tab.rel);
  const label = labelOf?.(tab) ?? null;
  const title = label?.title ?? (tab.main ? mainTitle : page?.title ?? tab.rel);
  const hasRight = pane.tabs.slice(position + 1).some(item => !item.pinned);
  const reviewRel = label?.reviewRel ?? tab.rel;
  const pending = useWikiIndexStore(s => s.reviewStates.get(reviewRel) === 'dirty');

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`[[${page?.title ?? pageTitleFromRel(tab.rel)}]]`);
      toast.success(t('tabs.copied'));
    } catch {
      toast.error(t('tabs.copyFailed'));
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger
        role="tab"
        aria-selected={active}
        title={label?.tooltip ?? tab.rel}
        data-tab-id={tab.id}
        // 切标签走 mousedown（与浏览器一致，按下就切）；拖动只从 pointerdown 起手，两者不打架
        onMouseDown={onActivate}
        onPointerDown={tab.main ? undefined : onDragStart}
        style={{
          ...(frozenWidth ? { width: frozenWidth, flexBasis: 'auto', flexShrink: 0 } : null),
          transform: offset ? `translateX(${offset}px)` : undefined,
          transition: animated ? 'transform 150ms ease' : undefined,
          zIndex: dragging ? 20 : undefined,
        }}
        className={cn(
          // 等宽：同一个基准宽、同样可缩，flex 按比例缩下来就一样宽；宿主标签、钉住的也一样
          'group relative shrink grow-0 basis-[200px] min-w-[100px] h-[30px]',
          'flex items-center gap-1 pl-3 pr-1.5 rounded-t-[7px] text-xs cursor-default select-none',
          !dragging && 'transition-colors',
          active ? 'bg-background text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground',
          // 标签之间的细竖线（画在每个标签左缘，落在 2px 间隙正中）：第一个、选中的、悬停的、被拎起的不画，
          // 紧跟在选中 / 悬停标签后面的那个也不画——选中白底、悬停浅底已经自成一块。最后一个与「+」之间本就没有
          "before:pointer-events-none before:absolute before:top-[7px] before:-left-[1.5px] before:h-4 before:w-px before:bg-foreground/15 before:content-['']",
          'first:before:hidden aria-selected:before:hidden hover:before:hidden',
          '[[aria-selected=true]+&]:before:hidden [:hover+&]:before:hidden',
          dragging && 'before:hidden',
          // 跟手的那个浮在最上层，带一层投影表示它被拎起来了
          dragging && 'bg-background text-foreground shadow-[0_8px_22px_rgba(30,41,80,0.16)]',
        )}
      >
        <span className={cn('flex-1 min-w-0 truncate', active && 'font-semibold')}>{title}</span>
        {!tab.main && pending && (
          <span aria-label={t('review.pending')} title={t('review.pending')} className={cn('size-1.5 shrink-0 rounded-full', REVIEW_DOT.dirty)} />
        )}
        {!tab.main && !tab.pinned && (
          <button
            aria-label={t('tabs.closeNamed', { title })}
            title={t('tabs.close')}
            onMouseDown={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation();
              const tabEl = e.currentTarget.closest<HTMLElement>('[role="tab"]');
              onCloseByButton(tabEl?.getBoundingClientRect().width ?? 0);
            }}
            className={cn(
              'size-4 shrink-0 flex items-center justify-center rounded-[4px] text-muted-foreground',
              // 用 visibility 而不是 display：出不出 ✕ 标签宽度都不变
              'invisible group-hover:visible focus-visible:visible',
              'hover:bg-border hover:text-foreground',
            )}
          >
            <X className="size-2.5" />
          </button>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={!!tab.main} onClick={onClose}>{t('tabs.close')}</ContextMenuItem>
        <ContextMenuItem disabled={pane.tabs.length < 2} onClick={onCloseOthers}>{t('tabs.closeOthers')}</ContextMenuItem>
        <ContextMenuItem disabled={!hasRight} onClick={onCloseRight}>{t('tabs.closeRight')}</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!!tab.main} onClick={onTogglePin}>{tab.pinned ? t('tabs.unpin') : t('tabs.pin')}</ContextMenuItem>
        <ContextMenuItem disabled={!!tab.main} onClick={onSplit}>{split ? t('tabs.moveToOtherPane') : t('tabs.openSplit')}</ContextMenuItem>
        {pageActions && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={!!tab.main} onClick={onOpenPage}>{t('tabs.openHere')}</ContextMenuItem>
            <ContextMenuItem onClick={() => void copyLink()}>{t('tabs.copyLink')}</ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function NavButton({ label, disabled, onClick, children }: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="self-center size-6 shrink-0 flex items-center justify-center rounded-sm text-foreground/70 transition-colors hover:bg-background hover:text-foreground disabled:text-foreground/20 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}
