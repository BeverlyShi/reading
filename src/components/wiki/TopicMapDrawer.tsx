/**
 * TopicMapDrawer — 主题工作区的「地图」抽屉（页头「地图」按钮开关），取代原来的左栏（资料 / 关系）。
 *
 * ui/drawer（shadcn Drawer 样式、base-ui Dialog 引擎）从右侧滑出、盖在正文上，360 宽；宽窄屏同一套。**不是模态**：
 * 没有遮罩、不抢焦点、不困焦点，用户要边看地图边写。头部只有「地图」+ 放大到全库地图 + 关闭；焦点在抽屉里按 Esc 也关。
 *
 * 内容自上而下：以当前焦点为中心的一层局部关系图（外壳把 KnowledgeMap portal 进 graph 槽位）、
 * 地图的文字版列表（TopicMapList）。
 */

import { useMemo, useRef, type ReactNode } from 'react';
import { BookOpen, Download, FileText, Lightbulb, LogOut, Maximize2, MoreHorizontal, Plus, User, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import { useBookStore } from '@/stores/bookStore';
import type { Book } from '@/types/book';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FormatIcon } from '@/components/topics/topicVisuals';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { TREE_ACTION } from '@/components/topics/workspaceTree';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { bookIdOfTabRel, bookTabRel } from './DocCard';
import type { OpenPeek } from './peekContext';
import { topicListing, type TopicListRow } from './topicListing';

const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
const ROW = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
const CAPTION = 'px-2 pb-1 text-xs font-semibold text-muted-foreground';
/** 行右侧的类型小字 */
const DETAIL = 'max-w-[50%] shrink-0 truncate text-xs text-muted-foreground';

export function TopicMapDrawer({ open, onClose, onExpand, graph, children }: {
  open: boolean;
  onClose: () => void;
  /** 放大成全库地图（定位到当前中心） */
  onExpand: () => void;
  /** 局部关系图的挂载槽 */
  graph: ReactNode;
  children?: ReactNode;
}) {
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
          <DrawerTitle className="flex-1 text-[13px]">地图</DrawerTitle>
          <button type="button" aria-label="在全库地图中查看" title="在全库地图中查看" onClick={onExpand} className={ICON_BTN}>
            <Maximize2 className="size-3" />
          </button>
          <button type="button" aria-label="关闭地图" title="关闭地图" onClick={onClose} className={ICON_BTN}>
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

type MaterialActions = {
  /** 这份资料在本主题里才能「从本主题移出」 */
  inTopic: boolean;
  disabled: boolean;
  onOpenMaterialFullScreen?: (bookId: string) => void;
  onRemoveBook?: (bookId: string) => void;
  onNewSummary?: (bookId: string) => void;
  onNewKnowledge?: (kind: KnowledgeKind, bookId: string) => void;
};

function MaterialRow({ bookId, book, title, label, index, onOpen, actions }: {
  bookId: string;
  book: Book | undefined;
  title: string;
  /** 右侧浅灰小字 */
  label: string;
  index: WikiIndex;
  onOpen: () => void;
  actions: MaterialActions;
}) {
  const hasSummary = (index.bookIdToSources.get(bookId) ?? []).some(rel => index.byRel.has(rel));
  const canNewSummary = !!book && !!actions.onNewSummary && !hasSummary;
  const canNewKnowledge = !!book && !!actions.onNewKnowledge;
  return (
    <div className="group/row relative" data-material={bookId}>
      <button
        type="button"
        aria-label={`资料：${title}`}
        title={title}
        disabled={!book}
        onClick={onOpen}
        className={cn(ROW, 'pr-8 text-foreground disabled:cursor-default')}
      >
        {book ? <FormatIcon format={book.format} className="size-3 shrink-0 text-muted-foreground" /> : <BookOpen aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className={DETAIL}>{label}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`资料操作：${title}`}
          title="更多"
          className={cn(TREE_ACTION, 'absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100')}
        >
          <MoreHorizontal className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-[200px]">
          <DropdownMenuItem className={MENU_ITEM} disabled={!book} onClick={onOpen}>
            <BookOpen className="size-3" /><span className="flex-1">打开原文</span>
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} disabled={!book || !actions.onOpenMaterialFullScreen} onClick={() => actions.onOpenMaterialFullScreen?.(bookId)}>
            <Maximize2 className="size-3" /><span className="flex-1">整屏阅读</span>
          </DropdownMenuItem>
          {(canNewSummary || canNewKnowledge) && <DropdownMenuSeparator />}
          {canNewSummary && (
            <DropdownMenuItem className={MENU_ITEM} onClick={() => actions.onNewSummary?.(bookId)}>
              <FileText className="size-3" /><span className="flex-1">写内容总结</span>
            </DropdownMenuItem>
          )}
          {canNewKnowledge && (
            <>
              <DropdownMenuItem className={MENU_ITEM} onClick={() => actions.onNewKnowledge?.('concept', bookId)}>
                <Lightbulb className="size-3" /><span className="flex-1">新建概念…</span>
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} onClick={() => actions.onNewKnowledge?.('entity', bookId)}>
                <User className="size-3" /><span className="flex-1">新建实体…</span>
              </DropdownMenuItem>
            </>
          )}
          {actions.inTopic && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className={MENU_ITEM} disabled={actions.disabled || !actions.onRemoveBook} onClick={() => actions.onRemoveBook?.(bookId)}>
                <LogOut className="size-3" /><span className="flex-1">从本主题移出</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** 普通行：标题截断，右边浅灰小字 */
function ListRow({ row, indent, onOpen }: { row: TopicListRow; indent?: boolean; onOpen: () => void }) {
  return (
    <button type="button" title={row.title} data-row={row.id} onClick={onOpen} className={cn(ROW, 'text-foreground', indent && 'pl-7')}>
      <span className="min-w-0 flex-1 truncate">{row.title}</span>
      <span className={DETAIL}>{row.label}</span>
    </button>
  );
}

/**
 * 抽屉里关系图下方的列表 = 地图的文字版，固定列当前主题，不跟标签页切换（数据见 topicListing）：
 *   · 「本主题 · 主题名」：主题区域框住的全部内容，原文下缩进挂内容总结与摘录；焦点页引用了的标「本篇引用」。
 *     组末始终有「添加资料」「导入」两行；主题里什么都没有时只剩这两行。
 *   · 「关联的内容」：框里链接出去、落在框外的一切；没有就整组不出。
 */
export function TopicMapList({
  topic, graph, index, focusedRel, disabled = false,
  onOpenPage, onAddExisting, onImport, onOpenMaterialFullScreen, onRemoveBook, onNewSummary, onNewKnowledge,
}: {
  topic: WikiPage;
  /** 地图抽屉画的那张图（与索引同步，含编辑器草稿） */
  graph: RelationMap;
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
  onNewSummary?: (bookId: string) => void;
  onNewKnowledge?: (kind: KnowledgeKind, bookId: string) => void;
}) {
  const books = useBookStore(s => s.books);
  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  // 原文标签不算焦点页：书不会引用别的
  const focusId = focusedRel && !bookIdOfTabRel(focusedRel) ? `page:${focusedRel}` : null;
  const topicId = `page:${topic.rel}`;
  const { members, linked } = useMemo(
    () => topicListing({ graph, topicId, focusId, books, index }),
    [graph, topicId, focusId, books, index],
  );

  const actions: MaterialActions = { inTopic: true, disabled, onOpenMaterialFullScreen, onRemoveBook, onNewSummary, onNewKnowledge };
  const open = (row: TopicListRow) => onOpenPage(row.bookId && row.type === 'book' ? bookTabRel(row.bookId) : row.rel!);
  const caption = `本主题 · ${topic.title}`;

  return (
    <div className="mt-4 space-y-5">
      <section aria-label={caption}>
        <h3 className={cn(CAPTION, 'truncate')}>{caption}</h3>
        {members.map(row => row.type === 'book' ? (
          <div key={row.id}>
            <MaterialRow
              bookId={row.bookId!}
              book={booksById.get(row.bookId!)}
              title={row.title}
              label={row.label}
              index={index}
              onOpen={() => open(row)}
              actions={actions}
            />
            {row.satellites?.map(satellite => <ListRow key={satellite.id} row={satellite} indent onOpen={() => open(satellite)} />)}
          </div>
        ) : <ListRow key={row.id} row={row} onOpen={() => open(row)} />)}
        <button type="button" disabled={disabled || !onAddExisting} onClick={onAddExisting} className={cn(ROW, 'text-xs text-muted-foreground/80 disabled:opacity-50')}>
          <Plus aria-hidden="true" className="size-3 shrink-0" />添加资料
        </button>
        <button type="button" disabled={disabled || !onImport} onClick={onImport} className={cn(ROW, 'text-xs text-muted-foreground/80 disabled:opacity-50')}>
          <Download aria-hidden="true" className="size-3 shrink-0" />导入
        </button>
      </section>
      {linked.length > 0 && (
        <section aria-label="关联的内容">
          <h3 className={CAPTION}>关联的内容</h3>
          {linked.map(row => <ListRow key={row.id} row={row} onOpen={() => open(row)} />)}
        </section>
      )}
    </div>
  );
}
