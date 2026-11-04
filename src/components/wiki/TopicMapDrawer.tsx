/**
 * TopicMapDrawer — 主题工作区的「地图」抽屉（页头「地图」按钮开关），取代原来的左栏（资料 / 关系）。
 *
 * ui/drawer（shadcn Drawer 样式、base-ui Dialog 引擎）从右侧滑出、盖在正文上，360 宽；宽窄屏同一套。**不是模态**：
 * 没有遮罩、不抢焦点、不困焦点，用户要边看地图边写。头部只有「地图」+ 放大到全库地图 + 关闭；焦点在抽屉里按 Esc 也关。
 *
 * 内容自上而下：以当前焦点为中心的一层局部关系图（外壳把 KnowledgeMap portal 进 graph 槽位）、
 * 地图的文字版列表（TopicMapList）。
 */

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, ChevronDown, ChevronRight, Download, FilePlus, FolderOpen, LogOut, Maximize2, MoreHorizontal, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import { KnowledgeNamePanel, NewPageItems, type NewPageActions } from '@/components/topics/NewPageMenu';
import { useBookStore } from '@/stores/bookStore';
import { useMapHoverStore } from '@/stores/mapHoverStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import type { Book } from '@/types/book';
import { useTranscriptStatusLabel } from '@/components/transcript/TranscriptStatus';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { TopicPickerPanel, type TopicOption } from '@/components/topics/TopicPickerPanel';
import { TREE_ACTION } from '@/components/topics/workspaceTree';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { bookIdOfTabRel, bookTabRel } from './DocCard';
import type { OpenPeek } from './peekContext';
import { topicListing, type TopicListGroup, type TopicListRow } from './topicListing';
import { REVIEW_DOT } from './wikiVisuals';

const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
/** 列表行：左边空出组名前色块那一格，标题与组名对齐 */
const ROW = 'flex h-[30px] w-full min-w-0 items-center gap-2 rounded-md pr-2 pl-7 text-left text-ui outline-hidden data-[hover]:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
/** 行右侧的类型小字 */
const DETAIL = 'max-w-[50%] shrink-0 truncate text-xs text-muted-foreground';
/** 有「⋯」的行：悬停 / 菜单开着时类型小字淡出，原位换成「⋯」 */
const LABEL_SWAP = 'transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0 group-has-[[aria-expanded=true]]/row:opacity-0';
const ROW_TRIGGER = cn(TREE_ACTION, 'absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100');
/** 组名行里的小图标按钮（添加资料 / 导入） */
const GROUP_ACTION = 'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:hover:bg-transparent';
/** 主题首页组名行的带字动作 */
export const HOME_ACTION = 'flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:hover:bg-transparent';

/** 与地图联动的悬停：停在这一行 → 地图那个节点出字、连线加深；地图上停在那个节点 → 这一行出底 */
function useRowHover(id: string) {
  const hovered = useMapHoverStore(s => s.id === id);
  const set = useMapHoverStore(s => s.set);
  return {
    'data-hover': hovered || undefined,
    onPointerEnter: () => set(id),
    onPointerLeave: () => { if (useMapHoverStore.getState().id === id) set(null); },
  };
}

export function TopicMapDrawer({ open, onClose, onExpand, graph, children }: {
  open: boolean;
  onClose: () => void;
  /** 放大成全库地图（定位到当前中心） */
  onExpand: () => void;
  /** 局部关系图的挂载槽 */
  graph: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation('map');
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    // 非模态：没有遮罩、不锁页面、不困焦点，用户要边看地图边写。点外面不关（点正文是常态）；
    // Esc 只在焦点落在抽屉里时关——正文里的 Esc 另有用途（关目录、关标签），不能顺手把地图也关了
    <Drawer
      open={open}
      modal={false}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === 'escape-key' && !popupRef.current?.contains(details.event.target as Node)) {
          details.cancel();
          details.allowPropagation(); // 这下 Esc 不归抽屉：别截住，让工作区自己的 Esc 处理照常收到
          return;
        }
        onClose();
      }}
    >
      <DrawerContent
        ref={popupRef}
        side="right"
        overlay={false}
        initialFocus={false}
        data-map-drawer=""
        className="inset-y-3 right-3 w-[360px] max-w-[calc(100%-24px)] overflow-hidden rounded-xl border shadow-xl sm:max-w-none"
      >
        <DrawerHeader data-tauri-drag-region="deep" className="flex h-11 flex-row items-center gap-1 p-0 pr-2 pl-4 md:gap-1">
          <DrawerTitle className="flex-1 text-ui">{t('drawer.title')}</DrawerTitle>
          <button type="button" aria-label={t('drawer.expand')} title={t('drawer.expand')} onClick={onExpand} className={ICON_BTN}>
            <Maximize2 className="size-3" />
          </button>
          <button type="button" aria-label={t('drawer.close')} title={t('drawer.close')} onClick={onClose} className={ICON_BTN}>
            <X className="size-3.5" />
          </button>
        </DrawerHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
          {graph}
          {children}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** 空主题首页的两个动作：与文件树「+」菜单里的「新建总结」「导入文件…」走同一条路 */
export interface TopicHomeEmptyActions {
  onNewSummary: () => void;
  onImport?: () => void;
}

/**
 * 主题首页（一个标签都没开）：抽屉的内容平铺在标题下面——地图卡片（右上角放大到全库地图）+ 列表（children）。
 * 主题里还没有东西时地图换成一块空的主题区域：
 * - 给了 emptyActions（可整理的主题，2026-11-04 照原型「主题首页优化」Page 3）：文件夹小图标 +「这个主题还是空的」
 *  +「新建总结」（实心，这一屏唯一的主按钮）「导入文件」（描边）。有了第一份东西就换回地图。
 * - 没给（只读）：照旧写「还没有内容」。
 */
export function TopicHome({ title, empty, graph, onExpand, emptyActions, children }: {
  title: string;
  empty: boolean;
  /** 地图的挂载槽（外壳把 KnowledgeMap portal 进来） */
  graph: ReactNode;
  onExpand: () => void;
  emptyActions?: TopicHomeEmptyActions;
  children?: ReactNode;
}) {
  const { t } = useTranslation('map');
  return (
    <div data-topic-home="" className="mt-6">
      {empty && emptyActions ? (
        <section
          aria-label={t('drawer.emptyTitle')}
          data-topic-home-empty=""
          className="flex h-[200px] flex-col items-center justify-center rounded-xl bg-sidebar text-center"
        >
          <span aria-hidden="true" className="mb-2.5 flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <FolderOpen className="size-4" />
          </span>
          <h2 className="text-sm font-semibold text-foreground">{t('drawer.emptyTitle')}</h2>
          <div className="mt-3.5 flex gap-2">
            <Button onClick={emptyActions.onNewSummary}>
              <FilePlus aria-hidden="true" className="size-3" />{t('drawer.newSummary')}
            </Button>
            <Button variant="outline" disabled={!emptyActions.onImport} onClick={emptyActions.onImport}>
              <Download aria-hidden="true" className="size-3" />{t('drawer.importFiles')}
            </Button>
          </div>
        </section>
      ) : empty ? (
        <div data-topic-home-empty="" className="relative h-[200px] overflow-hidden rounded-xl bg-sidebar">
          <div className="absolute inset-x-8 inset-y-7 flex items-center justify-center rounded-full bg-muted">
            <span className="text-xs text-muted-foreground">{t('drawer.emptyTopic')}</span>
          </div>
          <span className="absolute top-11 left-14 max-w-[60%] truncate text-meta font-semibold text-muted-foreground">{title}</span>
        </div>
      ) : (
        <div className="relative">
          {graph}
          <button type="button" aria-label={t('drawer.expand')} title={t('drawer.expand')} onClick={onExpand}
            className="absolute top-2 right-2 z-[7] flex size-6 items-center justify-center rounded-md border border-border bg-background text-muted-foreground shadow-xs outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <Maximize2 className="size-3" />
          </button>
        </div>
      )}
      {children}
    </div>
  );
}

/** 行尾「⋯」菜单：菜单只写动作，后果写在执行后的撤销提示里。children 拿到「切到选主题」的开关 */
function RowMenu({ title, label, topics, onMove, onCreateMove, children }: {
  title: string;
  /** 触发按钮的读屏名；缺省「操作：标题」 */
  label?: string;
  topics: TopicOption[];
  onMove?: (topicRel: string) => void;
  /** 新建一个主题并移过去 */
  onCreateMove?: (topicTitle: string) => void;
  children: (openMove: () => void) => ReactNode;
}) {
  const { t } = useTranslation('map');
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  // 输入框里回车不经过菜单项，要自己关菜单
  const done = <T,>(run?: (value: T) => void) => run && ((value: T) => { setOpen(false); setMoving(false); run(value); });
  return (
    <DropdownMenu open={open} onOpenChange={next => { setOpen(next); if (!next) setMoving(false); }}>
      <DropdownMenuTrigger aria-label={label ?? t('drawer.actionsFor', { title })} title={t('drawer.more')} className={ROW_TRIGGER}>
        <MoreHorizontal className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-[200px]">
        {moving && onMove
          ? <TopicPickerPanel topics={topics} onBack={() => setMoving(false)} onPick={done(onMove)!} onCreate={done(onCreateMove)} />
          : children(() => setMoving(true))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 「移到其他主题…」那一项：点了不关菜单，原地换成选主题 */
function MoveToItem({ disabled, onOpen }: { disabled?: boolean; onOpen: () => void }) {
  const { t } = useTranslation('map');
  return (
    <DropdownMenuItem className={MENU_ITEM} closeOnClick={false} disabled={disabled} onClick={onOpen}>
      <ArrowRight className="size-3" /><span className="flex-1">{t('drawer.moveToOther')}</span>
      <ChevronRight className="size-3 text-muted-foreground" />
    </DropdownMenuItem>
  );
}

function DeleteItem({ disabled, onDelete }: { disabled?: boolean; onDelete: () => void }) {
  const { t } = useTranslation('map');
  return (
    <DropdownMenuItem className={MENU_ITEM} variant="destructive" disabled={disabled} onClick={onDelete}>
      <Trash2 className="size-3" /><span className="flex-1">{t('drawer.delete')}</span>
    </DropdownMenuItem>
  );
}

type MaterialActions = {
  /** 本主题的原文：移出本主题 / 移到其他主题；「其他」组里未归类的原文：加入本主题 */
  inTopic: boolean;
  disabled: boolean;
  topics: TopicOption[];
  onOpenMaterialFullScreen?: (bookId: string) => void;
  onRemoveBook?: (bookId: string) => void;
  onMoveBook?: (bookId: string, topicRel: string) => void;
  onCreateMoveBook?: (bookId: string, topicTitle: string) => void;
  onAddBook?: (bookId: string) => void;
  onDeleteBook?: (bookId: string) => void;
};

function MaterialRow({ bookId, book, title, label, onOpen, actions }: {
  bookId: string;
  book: Book | undefined;
  title: string;
  /** 右侧浅灰小字 */
  label: string;
  onOpen: () => void;
  actions: MaterialActions;
}) {
  const { t } = useTranslation('map');
  const hover = useRowHover(`book:${bookId}`);
  const transcriptStatus = useTranscriptStatusLabel(book);
  const canMove = actions.inTopic && !!actions.onMoveBook && (actions.topics.length > 0 || !!actions.onCreateMoveBook);
  return (
    <div className="group/row relative" data-material={bookId}>
      <button
        type="button"
        aria-label={t('drawer.source', { title })}
        title={title}
        disabled={!book}
        onClick={onOpen}
        {...hover}
        className={cn(ROW, 'text-foreground hover:bg-muted disabled:cursor-default')}
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className={cn(DETAIL, LABEL_SWAP)}>{transcriptStatus ? `${label} · ${transcriptStatus}` : label}</span>
      </button>
      <RowMenu title={title} label={t('drawer.sourceActions', { title })} topics={actions.topics}
        onMove={canMove ? topicRel => actions.onMoveBook?.(bookId, topicRel) : undefined}
        onCreateMove={canMove && actions.onCreateMoveBook ? topicTitle => actions.onCreateMoveBook?.(bookId, topicTitle) : undefined}>
        {openMove => (
          <>
            <DropdownMenuItem className={MENU_ITEM} disabled={!book} onClick={onOpen}>
              <BookOpen className="size-3" /><span className="flex-1">{t('drawer.openSource')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem className={MENU_ITEM} disabled={!book || !actions.onOpenMaterialFullScreen} onClick={() => actions.onOpenMaterialFullScreen?.(bookId)}>
              <Maximize2 className="size-3" /><span className="flex-1">{t('drawer.readFullScreen')}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {actions.inTopic ? (
              <>
                <DropdownMenuItem className={MENU_ITEM} disabled={actions.disabled || !actions.onRemoveBook} onClick={() => actions.onRemoveBook?.(bookId)}>
                  <LogOut className="size-3" /><span className="flex-1">{t('drawer.removeFromTopic')}</span>
                </DropdownMenuItem>
                {canMove && <MoveToItem disabled={actions.disabled} onOpen={openMove} />}
              </>
            ) : (
              <DropdownMenuItem className={MENU_ITEM} disabled={actions.disabled || !book || !actions.onAddBook} onClick={() => actions.onAddBook?.(bookId)}>
                <Plus className="size-3" /><span className="flex-1">{t('drawer.addToTopic')}</span>
              </DropdownMenuItem>
            )}
            {actions.onDeleteBook && book && (
              <>
                <DropdownMenuSeparator />
                <DeleteItem disabled={actions.disabled} onDelete={() => actions.onDeleteBook?.(bookId)} />
              </>
            )}
          </>
        )}
      </RowMenu>
    </div>
  );
}

/** 本主题里一篇页面的「⋯」：总结 / 概念 / 实体都只属于一个主题，一样是 移到其他主题… / 删除 */
type PageActions = {
  disabled: boolean;
  topics: TopicOption[];
  onMove?: (topicRel: string) => void;
  onCreateMove?: (topicTitle: string) => void;
  onDelete?: () => void;
};

/** 普通行：标题截断，右边浅灰小字；当前这篇浅底、右边写「本页」。带 actions 的行悬停出「⋯」 */
function ListRow({ row, indent, onOpen, actions }: { row: TopicListRow; indent?: boolean; onOpen: () => void; actions?: PageActions }) {
  const { t } = useTranslation('page');
  const hover = useRowHover(row.id);
  const pending = useWikiIndexStore(s => !!row.rel && s.reviewStates.get(row.rel) === 'dirty');
  const canMove = !!actions?.onMove && (actions.topics.length > 0 || !!actions.onCreateMove);
  const button = (
    <button
      type="button"
      title={row.title}
      data-row={row.id}
      aria-current={row.current ? 'page' : undefined}
      onClick={onOpen}
      {...hover}
      className={cn(ROW, 'text-foreground hover:bg-muted', row.current && 'bg-muted', indent && 'pl-11')}
    >
      <span className="min-w-0 flex-1 truncate">{row.title}</span>
      {pending && <span aria-label={t('review.pending')} title={t('review.pending')} className={cn('size-1.5 shrink-0 rounded-full', REVIEW_DOT.dirty)} />}
      <span className={cn(DETAIL, row.current && 'text-fg-2', actions && LABEL_SWAP)}>{row.label}</span>
    </button>
  );
  if (!actions || (!canMove && !actions.onDelete)) return button;
  return (
    <div className="group/row relative">
      {button}
      <RowMenu title={row.title} topics={actions.topics} onMove={canMove ? actions.onMove : undefined} onCreateMove={canMove ? actions.onCreateMove : undefined}>
        {openMove => (
          <>
            {canMove && <MoveToItem disabled={actions.disabled} onOpen={openMove} />}
            {canMove && actions.onDelete && <DropdownMenuSeparator />}
            {actions.onDelete && <DeleteItem disabled={actions.disabled} onDelete={actions.onDelete} />}
          </>
        )}
      </RowMenu>
    </div>
  );
}

/** 组名前的小色块：与地图上主题区域同色；主题本身被引用时描一圈边，与地图上那块区域描边一致 */
function RegionSwatch({ cited }: { cited?: boolean }) {
  return <span aria-hidden="true" className={cn('h-[9px] w-3 shrink-0 rounded-xs bg-foreground/[0.08]', cited && 'ring-1 ring-foreground/35 ring-inset')} />;
}

/** 框外一块区域：组名可点（打开那个主题），下面只列被链接到的条目 */
function LinkedGroup({ group, onOpenTopic, renderRow }: { group: TopicListGroup; onOpenTopic: (rel: string) => void; renderRow: (row: TopicListRow) => ReactNode }) {
  const { t } = useTranslation('map');
  const hover = useRowHover(group.topicId ?? '');
  const head = (
    <>
      <RegionSwatch cited={group.cited} />
      <span className="min-w-0 truncate text-xs font-semibold text-fg-2">{group.title}</span>
      {group.cited && <span className="shrink-0 text-xs text-muted-foreground">{t('drawer.cited')}</span>}
    </>
  );
  return (
    <section aria-label={group.title}>
      {group.rel
        ? <button type="button" title={t('drawer.openTopic', { title: group.title })} data-region={group.topicId} onClick={() => onOpenTopic(group.rel!)} {...hover} className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">{head}</button>
        : <h3 className="flex h-7 min-w-0 items-center gap-2 px-2">{head}</h3>}
      {group.rows.map(renderRow)}
    </section>
  );
}

/** 主题首页组名行的「新建 ▾」：新建总结 / 概念… / 实体…（概念实体原地换成起名框） */
export function NewPageButton({ disabled, actions }: { disabled: boolean; actions?: NewPageActions }) {
  const { t } = useTranslation('map');
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState<KnowledgeKind | null>(null);
  return (
    <DropdownMenu open={open} onOpenChange={next => { setOpen(next); if (!next) setNaming(null); }}>
      <DropdownMenuTrigger disabled={disabled || !actions} className={HOME_ACTION}>
        <FilePlus aria-hidden="true" className="size-3" />{t('drawer.newPage')}<ChevronDown aria-hidden="true" className="size-3" />
      </DropdownMenuTrigger>
      {actions && (
        <DropdownMenuContent align="end" className="w-auto min-w-[200px]">
          {naming
            ? <KnowledgeNamePanel kind={naming} actions={actions} onBack={() => setNaming(null)} onDone={() => { setOpen(false); setNaming(null); }} />
            : <NewPageItems actions={actions} onNaming={setNaming} />}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

/**
 * 抽屉里关系图下方的列表 = 地图的文字版，固定列当前主题，不跟标签页切换（数据见 topicListing）。
 * 一组对应地图上一块主题区域，组名前的小色块与区域同色：
 *   · 第一组是本主题，组名旁标「本主题」，右侧两个小按钮「添加资料」「导入」；原文下缩进挂摘录；
 *     焦点页引用了的标「本篇引用」，焦点页自己浅底标「本页」。主题里什么都没有时只剩组名行。
 *   · 其余每组是框里链接出去、落在别的主题区域里的内容；主题本身被链接的标「被引用」；没有区域的收进「其他」。
 * 悬停与地图联动（mapHoverStore）。
 */
export function TopicMapList({
  topic, graph, index, focusedRel, disabled = false,
  onOpenPage, onAddExisting, onImport, onOpenMaterialFullScreen, onRemoveBook, onMoveBook, onAddBook, onDeleteBook,
  onMovePage, onDeletePage, onCreateTopicMove, home = false, newPage,
}: {
  topic: WikiPage;
  /** 铺在主题首页上（不在抽屉里）：组名行的动作带字，并多一个「新建 ▾」 */
  home?: boolean;
  /** 首页「新建 ▾」：新建总结 / 概念 / 实体（抽屉里走标签条「+」） */
  newPage?: Omit<NewPageActions, 'index'>;
  /** 地图抽屉画的那张图（与索引同步，含编辑器草稿） */
  graph: RelationMap;
  /** 全库索引：「移到其他主题…」的候选主题从这里取 */
  index: WikiIndex;
  /** 聚焦栏当前那一页；null = 停在主题概览 */
  focusedRel: string | null;
  disabled?: boolean;
  /** 开标签：原文走 `book:<id>` 哨兵 rel */
  onOpenPage: OpenPeek;
  onAddExisting?: () => void;
  onImport?: () => void;
  onOpenMaterialFullScreen?: (bookId: string) => void;
  onRemoveBook?: (bookId: string) => void;
  /** 本主题的原文移到别的主题（单一归属：从本主题摘掉、放进那个主题） */
  onMoveBook?: (bookId: string, topicRel: string) => void;
  /** 「其他」组里未归类的原文加入本主题 */
  onAddBook?: (bookId: string) => void;
  /** 删除原文（不可撤销，由调用方弹确认） */
  onDeleteBook?: (bookId: string) => void;
  /** 本主题的一篇总结 / 概念 / 实体移到别的主题 */
  onMovePage?: (rel: string, topicRel: string) => void;
  /** 删除本主题的一篇总结 / 概念 / 实体（带撤销） */
  onDeletePage?: (rel: string) => void;
  /** 「移到其他主题…」里输入新名字：新建这个主题并把原文（bookId）或页面（rel）移过去 */
  onCreateTopicMove?: (topicTitle: string, item: { bookId: string } | { rel: string }) => void;
}) {
  const { t } = useTranslation('map');
  const books = useBookStore(s => s.books);
  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  // 原文标签不算焦点页：书不会引用别的
  const focusId = focusedRel && !bookIdOfTabRel(focusedRel) ? `page:${focusedRel}` : null;
  const topicId = `page:${topic.rel}`;
  const listing = useMemo(
    () => topicListing({ graph, topicId, focusId, books }),
    [graph, topicId, focusId, books],
  );
  const { linked } = listing;
  // 首页上照片集已经铺成文件夹卡，组 1 不再列；抽屉里照列
  const members = home
    ? listing.members.filter(row => !(row.type === 'book' && row.bookId && booksById.get(row.bookId)?.format === 'photos'))
    : listing.members;
  const topicHover = useRowHover(topicId);

  // 「移到其他主题…」的候选：除本主题外的全部主题，最近编辑的在前
  const topics = useMemo<TopicOption[]>(() => index.byType.question
    .filter(page => page.rel !== topic.rel)
    .sort((a, b) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity))
    .map(page => ({ rel: page.rel, title: page.title })), [index, topic.rel]);
  const shared = { disabled, topics, onOpenMaterialFullScreen, onDeleteBook };
  const actions: MaterialActions = {
    ...shared, inTopic: true, onRemoveBook, onMoveBook,
    onCreateMoveBook: onCreateTopicMove ? (bookId, topicTitle) => onCreateTopicMove(topicTitle, { bookId }) : undefined,
  };
  const unfiledActions: MaterialActions = { ...shared, inTopic: false, onAddBook };
  const open = (row: TopicListRow) => onOpenPage(row.bookId && row.type === 'book' ? bookTabRel(row.bookId) : row.rel!);
  const pageActions = (row: TopicListRow): PageActions | undefined => {
    if (!row.rel || (row.type !== 'output' && row.type !== 'concept' && row.type !== 'entity')) return undefined;
    const rel = row.rel;
    return {
      disabled,
      topics,
      onMove: onMovePage ? topicRel => onMovePage(rel, topicRel) : undefined,
      onCreateMove: onCreateTopicMove ? topicTitle => onCreateTopicMove(topicTitle, { rel }) : undefined,
      onDelete: onDeletePage ? () => onDeletePage(rel) : undefined,
    };
  };
  // 框外各组：「其他」里未归类的原文能加入本主题 / 删除；别的主题区域里的只是引用，不出菜单
  const linkedRow = (group: TopicListGroup) => (row: TopicListRow) => group.topicId === null && row.type === 'book' && row.bookId
    ? <MaterialRow key={row.id} bookId={row.bookId} book={booksById.get(row.bookId)} title={row.title} label={row.label} onOpen={() => open(row)} actions={unfiledActions} />
    : <ListRow key={row.id} row={row} onOpen={() => open(row)} />;
  const caption = t('drawer.thisTopicCaption', { title: topic.title });

  return (
    <div className="mt-5 space-y-3.5">
      <section aria-label={caption}>
        <div {...topicHover} className="flex h-7 min-w-0 items-center gap-2 pr-1 pl-2">
          <RegionSwatch />
          <h3 className="min-w-0 truncate text-xs font-semibold text-fg-2">{topic.title}</h3>
          <span className="shrink-0 text-xs text-muted-foreground">{t('drawer.thisTopic')}</span>
          <span className="flex-1" />
          {home ? (
            // 首页地方宽：三个动作带字，多一个「新建 ▾」（抽屉里新建走标签条「+」）
            <>
              <NewPageButton disabled={disabled} actions={newPage && { ...newPage, index }} />
              <button type="button" disabled={disabled || !onAddExisting} onClick={onAddExisting} className={HOME_ACTION}>
                <Plus aria-hidden="true" className="size-3" />{t('drawer.addSources')}
              </button>
              <button type="button" disabled={disabled || !onImport} onClick={onImport} className={HOME_ACTION}>
                <Download aria-hidden="true" className="size-3" />{t('drawer.import')}
              </button>
            </>
          ) : (
            <>
              <button type="button" aria-label={t('drawer.addSources')} title={t('drawer.addSources')} disabled={disabled || !onAddExisting} onClick={onAddExisting} className={GROUP_ACTION}>
                <Plus aria-hidden="true" className="size-3" />
              </button>
              <button type="button" aria-label={t('drawer.import')} title={t('drawer.import')} disabled={disabled || !onImport} onClick={onImport} className={GROUP_ACTION}>
                <Download aria-hidden="true" className="size-3" />
              </button>
            </>
          )}
        </div>
        {members.map(row => row.type === 'book' ? (
          <div key={row.id}>
            <MaterialRow
              bookId={row.bookId!}
              book={booksById.get(row.bookId!)}
              title={row.title}
              label={row.label}
              onOpen={() => open(row)}
              actions={actions}
            />
            {row.satellites?.map(satellite => <ListRow key={satellite.id} row={satellite} indent onOpen={() => open(satellite)} />)}
          </div>
        ) : <ListRow key={row.id} row={row} onOpen={() => open(row)} actions={pageActions(row)} />)}
      </section>
      {linked.map(group => (
        <LinkedGroup key={group.topicId ?? 'other'} group={group} onOpenTopic={rel => onOpenPage(rel)} renderRow={linkedRow(group)} />
      ))}
    </div>
  );
}
