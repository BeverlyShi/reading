/**
 * TopicMapDrawer — 主题工作区的「地图」抽屉（页头「地图」按钮开关），取代原来的左栏（资料 / 关系）。
 *
 * ui/drawer（shadcn Drawer 样式、base-ui Dialog 引擎）从右侧滑出、盖在正文上，360 宽；宽窄屏同一套。**不是模态**：
 * 没有遮罩、不抢焦点、不困焦点，用户要边看地图边写。头部只有「地图」+ 放大到全库地图 + 关闭；焦点在抽屉里按 Esc 也关。
 *
 * 内容自上而下：以当前焦点为中心的一层局部关系图（外壳把 KnowledgeMap portal 进 graph 槽位）、
 * 引用列表（TopicMapList）。
 */

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { BookOpen, ChevronRight, Download, FileText, Lightbulb, LogOut, Maximize2, MoreHorizontal, PenLine, Plus, User, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import { topicOutputs } from '@/services/topics/topicStats';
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

const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
const ROW = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
const CAPTION = 'px-2 pb-1 text-xs font-semibold text-muted-foreground';
const NOTE = 'px-2 py-1 text-xs leading-relaxed text-muted-foreground/80';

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

/** 一页引用了哪些资料：页头 book_ids 并上正文 `[[book:]]` 引用（与主题资料同一口径） */
function citedBookIds(page: WikiPage): string[] {
  return [...new Set([...(page.bookIds ?? []), ...referencedBookIds(page.linkNames)])];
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

function MaterialRow({ bookId, book, index, muted, onOpen, actions }: {
  bookId: string;
  book: Book | undefined;
  index: WikiIndex;
  muted?: boolean;
  onOpen: () => void;
  actions: MaterialActions;
}) {
  const title = book?.title ?? `原书已不可用（${bookId}）`;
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
        className={cn(ROW, 'pr-8 disabled:cursor-default', muted ? 'text-muted-foreground/80' : 'text-foreground')}
      >
        {book ? <FormatIcon format={book.format} className="size-3 shrink-0 text-muted-foreground" /> : <BookOpen aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate">{title}</span>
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

/**
 * 抽屉里关系图下方的列表，跟着焦点标签走：
 *   · 焦点是总结（或别的 wiki 页）→「本篇引用的资料」；
 *   · 焦点是原文标签 →「引用了它的总结」（本主题里的）；
 *   · 停在主题概览 →「本主题的资料」。
 * 最底下一行淡色「还没引用的资料」，默认收起：主题收了、但本主题哪篇总结都没引用的资料，外加添加 / 导入入口。
 */
export function TopicMapList({
  topic, bookIds: bookIdsOverride, index, focusedRel, disabled = false,
  onOpenPage, onAddExisting, onImport, onOpenMaterialFullScreen, onRemoveBook, onNewSummary, onNewKnowledge,
}: {
  topic: WikiPage;
  /** 打开中主题文档的 book_ids（草稿版）；不给就用索引里的 */
  bookIds?: string[];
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
  const [uncitedOpen, setUncitedOpen] = useState(false);

  const topicBookIds = bookIdsOverride ?? topic.bookIds ?? [];
  const materialIds = useMemo(
    () => [...new Set([...topicBookIds, ...referencedBookIds(topic.linkNames)])],
    [topicBookIds, topic.linkNames],
  );
  const outputs = useMemo(() => topicOutputs(index, topic.rel), [index, topic.rel]);
  const citedByOutputs = useMemo(() => new Set(outputs.flatMap(citedBookIds)), [outputs]);
  const uncited = materialIds.filter(id => !citedByOutputs.has(id));

  const actionsFor = (bookId: string): MaterialActions => ({
    inTopic: materialIds.includes(bookId), disabled, onOpenMaterialFullScreen, onRemoveBook, onNewSummary, onNewKnowledge,
  });
  const materialRow = (bookId: string, muted?: boolean) => (
    <MaterialRow
      key={bookId}
      bookId={bookId}
      book={booksById.get(bookId)}
      index={index}
      muted={muted}
      onOpen={() => onOpenPage(bookTabRel(bookId))}
      actions={actionsFor(bookId)}
    />
  );

  const focusBookId = focusedRel ? bookIdOfTabRel(focusedRel) : null;
  const focusPage = focusedRel && !focusBookId ? index.byRel.get(focusedRel) : undefined;

  // 空的区块整块不出：没有可列的就什么都不显示，不写「还没有……」占位
  let list: ReactNode = null;
  if (focusBookId) {
    const citing = outputs.filter(output => citedBookIds(output).includes(focusBookId));
    if (citing.length > 0) list = (
      <section aria-label="引用了它的总结">
        <h3 className={CAPTION}>引用了它的总结</h3>
        {citing.map(output => (
          <button key={output.rel} type="button" title={output.title} onClick={() => onOpenPage(output.rel)} className={ROW}>
            <PenLine aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{output.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{formatMonthDayFromMs(output.mtimeMs)}</span>
          </button>
        ))}
      </section>
    );
  } else if (focusPage && focusPage.rel !== topic.rel) {
    const ids = citedBookIds(focusPage);
    if (ids.length > 0) list = (
      <section aria-label="本篇引用的资料">
        <h3 className={CAPTION}>本篇引用的资料</h3>
        {ids.map(id => materialRow(id))}
      </section>
    );
  } else if (materialIds.length > 0) {
    list = (
      <section aria-label="本主题的资料">
        <h3 className={CAPTION}>本主题的资料</h3>
        {materialIds.map(id => materialRow(id))}
      </section>
    );
  }
  // 「还没引用的资料」：有没引用的才出；主题一份资料都没有时也出（里面是添加 / 导入，是这屏唯一的入口）
  const showUncited = uncited.length > 0 || materialIds.length === 0;
  if (!list && !showUncited) return null;

  return (
    <div className="mt-4 space-y-5">
      {list}
      {showUncited && <section aria-label="还没引用的资料">
        <button
          type="button"
          aria-expanded={uncitedOpen}
          onClick={() => setUncitedOpen(open => !open)}
          className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground/80 outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          还没引用的资料
          <ChevronRight aria-hidden="true" className={cn('size-3 transition-transform', uncitedOpen && 'rotate-90')} />
        </button>
        {uncitedOpen && (
          <div className="mt-1">
            {uncited.length > 0
              ? uncited.map(id => materialRow(id, true))
              : <p className={NOTE}>主题里还没有资料。</p>}
            <button type="button" disabled={disabled || !onAddExisting} onClick={onAddExisting} className={cn(ROW, 'text-xs text-muted-foreground/80 disabled:opacity-50')}>
              <Plus aria-hidden="true" className="size-3 shrink-0" />添加资料
            </button>
            <button type="button" disabled={disabled || !onImport} onClick={onImport} className={cn(ROW, 'text-xs text-muted-foreground/80 disabled:opacity-50')}>
              <Download aria-hidden="true" className="size-3 shrink-0" />导入
            </button>
          </div>
        )}
      </section>}
    </div>
  );
}
