/**
 * TopicMaterialsRail — 主题工作区左栏「资料」面板（照原型 topic.js 的 `wsTree`，views.css `.grp .node .kids .also`）。
 *
 * 两组：
 *   · 工作台：研究笔记（主标签，行上显示主题名，行尾「⋯」可删除；删掉后这一行换成「+ 新建研究笔记」）、
 *     这个主题的各篇产出（链到本主题的输出文档，行尾「⋯」可重命名、删除）、新建产出；
 *   · 资料：本主题的资料（页头 book_ids 并上正文 `[[book:]]` 引用，口径同 buildBookTopicIndex），可装进两层文件夹。
 *     资料节点展开依次是「也在：」其他主题 chip、原文、内容总结、概念 · x、实体 · x；被多个主题使用时带共享人数。
 * 资料「⋯」：打开原文 / 整屏阅读 / 引用到文章 / 移到文件夹… /（写内容总结 / 新建概念… / 新建实体…）/ 从本主题移出；删除资料只在「全部资料」里做。
 * 用户自建（批 7）：给了 onNewSummary / onNewKnowledge 才出入口——没有内容总结的灰行可点「＋ 写一篇」，展开区末行「＋ 新建…」下拉，
 * 以及「⋯」里的三项。内容总结、概念、实体行带 `data-tree-rel`，新建后调用方靠它找到新行高亮。
 * 「资料」组的「+」：添加已有资料… / 导入新资料 / 新建文件夹。文件夹最多两层：二级文件夹的「+」里没有新建文件夹，
 * 拖动也不许移成第三层（只限界面，存量数据不动）。文件夹的新建、重命名、删除、移动沿用对话框；
 * 资料与文件夹可拖进文件夹，拖到「资料」组标题回根目录。
 */

import { useMemo, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen, ChevronRight, Download, File, FileText, Folder, FolderInput, FolderPlus, Library, Lightbulb, Link2,
  LogOut, Maximize2, MoreHorizontal, PenLine, Pencil, Pin, Plus, Quote, Trash2, Upload, User,
} from 'lucide-react';
import { useCardDrag } from '@/hooks/useCardDrag';
import { cn } from '@/lib/utils';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import {
  deleteMaterialFolder, EMPTY_TOPIC_MATERIALS, exceedsFolderDepth, moveTopicMaterials, saveMaterialFolder, type TopicMaterialFolder, type TopicMaterials,
} from '@/services/wiki/topicMaterials';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import { buildKnowledgeUsage } from '@/services/topics/knowledgeUsage';
import { topicOutputs } from '@/services/topics/topicStats';
import { useBookStore } from '@/stores/bookStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FormatIcon, FormatTile, truncateTitle } from '@/components/topics/topicVisuals';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import {
  PendingSummaryNode, ShareCount, TREE_ACTION, TREE_NODE, TREE_NODE_HOVER, TreeBadge, TreeGroup, TreeNode,
} from '@/components/topics/workspaceTree';
import { bookTabRel } from './DocCard';
import type { OpenPeek } from './peekContext';

type FolderDialog =
  | { kind: 'create'; parentId: string | null }
  | { kind: 'rename' | 'delete'; folder: TopicMaterialFolder }
  | { kind: 'move'; bookId: string; title: string };

/** .kids */
const KIDS = 'ml-[13px] border-l border-black/[0.08] pl-[7px]';
/** .also */
const ALSO = 'flex flex-wrap items-center gap-1 px-1.5 pt-[3px] pb-[5px] text-[11px] text-muted-foreground';
/** .also .chip */
const ALSO_CHIP = 'inline-flex h-[18px] max-w-[160px] cursor-pointer items-center rounded-full bg-background px-1.5 text-[10px] whitespace-nowrap text-foreground/70 hover:text-foreground';
const NODE_ICON = 'size-[15px] shrink-0 text-muted-foreground';
const KID_ICON = 'size-3.5 shrink-0 text-muted-foreground';
/** 行尾悬停才出的小按钮 */
const ROW_ACTION = TREE_ACTION;
const DROP_TARGET = 'data-[drop-target=true]:bg-primary/8 data-[drop-target=true]:ring-1 data-[drop-target=true]:ring-primary/40';
/** .menu-cap */
const MENU_CAP = 'px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground';

const bookKey = (bookId: string) => `book:${bookId}`;

export function TopicMaterialsRail({
  page, bookIds: bookIdsOverride, index, materials = EMPTY_TOPIC_MATERIALS, onChangeMaterials, disabled = false, focusedRel = null,
  onOpenPage, onOpenNote, onNewOutput, onAddExisting, onImport, onInsertLink, onOpenMaterialFullScreen, onOpenTopic, onRemoveBook,
  onNewSummary, onNewKnowledge, onRenameOutput, onDeleteOutput, onDeleteNote, onNewNote,
}: {
  page: WikiPage;
  /** 打开中文档的 book_ids（草稿版）；不给就用索引里的 */
  bookIds?: string[];
  index: WikiIndex;
  materials?: TopicMaterials;
  onChangeMaterials?: (materials: TopicMaterials) => void;
  disabled?: boolean;
  /** 聚焦栏当前那一页；null = 正在看研究笔记 */
  focusedRel?: string | null;
  /** 开标签：原文走 `book:<id>` 哨兵 rel */
  onOpenPage: OpenPeek;
  onOpenNote?: () => void;
  onNewOutput?: () => void;
  onAddExisting?: () => void;
  onImport?: (folderId: string | null) => void;
  onInsertLink?: (target: string) => void;
  /** 整屏阅读（看它在哪些主题） */
  onOpenMaterialFullScreen?: (bookId: string) => void;
  onOpenTopic?: (rel: string) => void;
  onRemoveBook?: (bookId: string) => void;
  /** 在这份资料下新建内容总结（一键建，不弹窗）；不给就不出入口 */
  onNewSummary?: (bookId: string) => void;
  /** 在这份资料下新建概念 / 实体（调用方弹起名框）；不给就不出入口 */
  onNewKnowledge?: (kind: KnowledgeKind, bookId: string) => void;
  /** 产出行「⋯」→ 重命名（调用方开标签并聚焦标题）；不给就没有这一项 */
  onRenameOutput?: (output: WikiPage) => void;
  /** 产出行「⋯」→ 删除（调用方弹确认框）；不给就没有这一项 */
  onDeleteOutput?: (output: WikiPage) => void;
  /** 研究笔记行「⋯」→ 删除（调用方弹确认框）；不给就不出「⋯」 */
  onDeleteNote?: () => void;
  /** 研究笔记已删时的「+ 新建研究笔记」；不给就置灰 */
  onNewNote?: () => void;
}) {
  const books = useBookStore(s => s.books);
  const [closedFolders, setClosedFolders] = useState<Set<string>>(new Set());
  const [openBooks, setOpenBooks] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<FolderDialog | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [dragMessage, setDragMessage] = useState('');

  const bookIds = bookIdsOverride ?? page.bookIds ?? [];
  const materialIds = useMemo(
    () => [...new Set([...bookIds, ...referencedBookIds(page.linkNames)])],
    [bookIds, page.linkNames],
  );
  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  const outputs = useMemo(() => topicOutputs(index, page.rel), [index, page.rel]);
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  const usage = useMemo(() => buildKnowledgeUsage(index), [index]);
  const canOrganize = !!onChangeMaterials && !disabled;

  const folderOf = (bookId: string): string | null => {
    const destination = materials.placements[bookKey(bookId)];
    return destination && materials.folders.some(folder => folder.id === destination) ? destination : null;
  };
  const showDialog = (next: FolderDialog) => {
    setName(next.kind === 'rename' ? next.folder.name : '');
    setError('');
    setDialog(next);
  };
  const openBook = (bookId: string) => setOpenBooks(previous => (previous.has(bookId) ? previous : new Set(previous).add(bookId)));
  const toggleSet = (setter: typeof setOpenBooks, key: string) => setter(previous => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const expandFolder = (folderId: string | null) => {
    setClosedFolders(previous => {
      const next = new Set(previous);
      let id = folderId;
      while (id) {
        next.delete(id);
        id = materials.folders.find(folder => folder.id === id)?.parentId ?? null;
      }
      return next;
    });
  };
  const apply = (next: TopicMaterials) => { onChangeMaterials?.(next); setDialog(null); };
  const movedMaterials = (key: string, folderId: string | null): TopicMaterials | null => {
    if (!canOrganize) return null;
    if (key.startsWith('folder:')) {
      const folder = materials.folders.find(item => `folder:${item.id}` === key);
      if (!folder || folder.parentId === folderId) return null;
      if (exceedsFolderDepth(materials, folder.id, folderId)) throw new Error('文件夹最多两层');
      return saveMaterialFolder(materials, { ...folder, parentId: folderId });
    }
    const bookId = key.slice('book:'.length);
    if (!key.startsWith('book:') || !materialIds.includes(bookId) || folderOf(bookId) === folderId) return null;
    return moveTopicMaterials(materials, [key], folderId);
  };

  const dropPrefix = `topic-material:${page.rel}:`;
  const drag = useCardDrag({
    onDragStart: () => setDragMessage(''),
    onDrop: (dropId, key) => {
      if (!dropId.startsWith(dropPrefix)) return;
      const folderId = dropId.slice(dropPrefix.length) || null;
      try {
        const next = movedMaterials(key, folderId);
        if (next) { onChangeMaterials?.(next); expandFolder(folderId); }
      } catch (e) { setDragMessage(e instanceof Error ? e.message : '无法移动'); }
    },
  });
  let dropTarget: string | null | undefined;
  let dragHint = '拖到文件夹移入，拖到「资料」移回根目录';
  if (drag.dragging && drag.hoverDropId?.startsWith(dropPrefix)) {
    const folderId = drag.hoverDropId.slice(dropPrefix.length) || null;
    try {
      if (movedMaterials(drag.dragging.key, folderId)) {
        dropTarget = folderId;
        dragHint = `移入「${materials.folders.find(folder => folder.id === folderId)?.name ?? '资料'}」`;
      } else dragHint = '已在此目录';
    } catch (e) { dragHint = e instanceof Error ? e.message : '无法移动'; }
  }
  const dropProps = (folderId: string | null) => ({
    'data-drop-id': `${dropPrefix}${folderId ?? ''}`,
    'data-drop-target': dropTarget === folderId ? 'true' : undefined,
  });
  const dragProps = (key: string) => ({
    draggable: false,
    onPointerDown: (event: PointerEvent) => { if (canOrganize) drag.startDrag(event, key); },
    onClickCapture: (event: React.MouseEvent) => {
      if (drag.wasDragged()) { event.preventDefault(); event.stopPropagation(); }
    },
  });

  const renderFolder = (folder: TopicMaterialFolder): ReactNode => {
    const open = !closedFolders.has(folder.id);
    const count = materialIds.filter(id => folderOf(id) === folder.id).length;
    return (
      <div key={folder.id} role="group" aria-label={folder.name}>
        <div className="group/row relative">
          <button
            type="button"
            aria-expanded={open}
            aria-label={`文件夹：${folder.name}`}
            title={folder.name}
            {...dragProps(`folder:${folder.id}`)}
            {...dropProps(folder.id)}
            onClick={() => toggleSet(setClosedFolders, folder.id)}
            className={cn(TREE_NODE, TREE_NODE_HOVER, DROP_TARGET)}
          >
            <ChevronRight aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
            <Folder aria-hidden="true" className={NODE_ICON} />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            <TreeBadge count={count} className="h-[18px] group-hover/row:invisible group-has-[[aria-expanded=true]]/row:invisible" />
          </button>
          <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100">
            <DropdownMenu>
              <DropdownMenuTrigger aria-label={`添加到${folder.name}`} title="添加" disabled={disabled} className={ROW_ACTION}>
                <Plus className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-40">
                <DropdownMenuItem className={MENU_ITEM} disabled={!onImport} onClick={() => { expandFolder(folder.id); onImport?.(folder.id); }}>
                  <Upload className="size-3.5" />导入资料
                </DropdownMenuItem>
                {!exceedsFolderDepth(materials, null, folder.id) && (
                  <DropdownMenuItem className={MENU_ITEM} disabled={!canOrganize} onClick={() => showDialog({ kind: 'create', parentId: folder.id })}>
                    <FolderPlus className="size-3.5" />新建文件夹
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger aria-label={`文件夹操作：${folder.name}`} title="更多操作" disabled={!canOrganize} className={ROW_ACTION}>
                <MoreHorizontal className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem className={MENU_ITEM} onClick={() => showDialog({ kind: 'rename', folder })}><Pencil className="size-3.5" />重命名</DropdownMenuItem>
                <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={() => showDialog({ kind: 'delete', folder })}><Trash2 className="size-3.5" />删除文件夹</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {open && <div className={KIDS}>{renderChildren(folder.id)}</div>}
      </div>
    );
  };

  const renderMaterial = (bookId: string): ReactNode => {
    const book = booksById.get(bookId);
    const title = book?.title ?? `原书已不可用（${bookId}）`;
    const open = openBooks.has(bookId);
    const others = (bookTopics.get(bookId) ?? [])
      .filter(rel => rel !== page.rel)
      .map(rel => index.byRel.get(rel))
      .filter((topic): topic is WikiPage => topic !== undefined);
    const tabRel = bookTabRel(bookId);
    const [sources, excerpts, concepts, entities] = open ? collectBookKnowledge(index, bookId) : [];
    const hasSummary = (index.bookIdToSources.get(bookId) ?? []).some(rel => index.byRel.has(rel));
    const canNewSummary = !!book && !!onNewSummary && !hasSummary;
    const canNewKnowledge = !!book && !!onNewKnowledge;
    /** 从「⋯」进来：先展开这份资料，建好后新行在树里看得见 */
    const fromMenu = (run: () => void) => { openBook(bookId); run(); };
    const knowledgeNode = (knowledge: WikiPage, Icon: typeof Lightbulb, prefix: string) => (
      <TreeNode
        key={knowledge.rel}
        active={focusedRel === knowledge.rel}
        icon={<Icon aria-hidden="true" className={KID_ICON} />}
        label={`${prefix} · ${knowledge.title}`}
        tail={<ShareCount count={usage.get(knowledge.rel)?.length ?? 0} />}
        treeRel={knowledge.rel}
        onClick={() => onOpenPage(knowledge.rel, { readOnly: true })}
      />
    );
    return (
      <div key={bookId} role="group" aria-label={title} data-material={bookId}>
        <div className="group/row relative">
          <button
            type="button"
            aria-expanded={open}
            aria-label={`资料：${title}`}
            title={title}
            {...dragProps(bookKey(bookId))}
            onClick={() => toggleSet(setOpenBooks, bookId)}
            className={cn(TREE_NODE, TREE_NODE_HOVER, 'pr-7')}
          >
            <ChevronRight aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
            {book ? <FormatTile format={book.format} /> : <span aria-hidden="true" className="size-[22px] shrink-0 rounded-md bg-muted-foreground/10" />}
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {others.length > 0 && <ShareCount count={others.length + 1} title={`同时在 ${others.length + 1} 个主题里`} />}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`资料操作：${title}`}
              title="更多"
              className={cn(ROW_ACTION, 'absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100')}
            >
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-[220px]">
              <DropdownMenuItem className={MENU_ITEM} disabled={!book} onClick={() => onOpenPage(tabRel)}>
                <BookOpen className="size-3.5" /><span className="flex-1">打开原文</span>
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} disabled={!book || !onOpenMaterialFullScreen} onClick={() => onOpenMaterialFullScreen?.(bookId)}>
                <Maximize2 className="size-3.5" /><span className="flex-1">整屏阅读（看它在哪些主题）</span>
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} disabled={!onInsertLink || disabled || !book} onClick={() => onInsertLink?.(tabRel)}>
                <Link2 className="size-3.5" /><span className="flex-1">引用到文章</span>
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} disabled={!canOrganize} onClick={() => showDialog({ kind: 'move', bookId, title })}>
                <FolderInput className="size-3.5" /><span className="flex-1">移到文件夹…</span>
              </DropdownMenuItem>
              {(canNewSummary || canNewKnowledge) && <DropdownMenuSeparator />}
              {canNewSummary && (
                <DropdownMenuItem className={MENU_ITEM} onClick={() => fromMenu(() => onNewSummary?.(bookId))}>
                  <FileText className="size-3.5" /><span className="flex-1">写内容总结</span>
                </DropdownMenuItem>
              )}
              {canNewKnowledge && (
                <>
                  <DropdownMenuItem className={MENU_ITEM} onClick={() => fromMenu(() => onNewKnowledge?.('concept', bookId))}>
                    <Lightbulb className="size-3.5" /><span className="flex-1">新建概念…</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem className={MENU_ITEM} onClick={() => fromMenu(() => onNewKnowledge?.('entity', bookId))}>
                    <User className="size-3.5" /><span className="flex-1">新建实体…</span>
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem className={MENU_ITEM} disabled={disabled || !onRemoveBook} onClick={() => onRemoveBook?.(bookId)}>
                <LogOut className="size-3.5" /><span className="flex-1">从本主题移出</span>
              </DropdownMenuItem>
              <div className="px-2 pt-1.5 pb-1.5 text-[11px] text-muted-foreground">删除资料只能在「全部资料」里做</div>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {open && sources && excerpts && concepts && entities && (
          <div className={KIDS}>
            {others.length > 0 && (
              <div className={ALSO}>
                也在：
                {others.map(topic => (
                  <button key={topic.rel} type="button" title={topic.title} onClick={() => onOpenTopic?.(topic.rel)} className={ALSO_CHIP}>
                    <span className="truncate">{truncateTitle(topic.title, 10)}</span>
                  </button>
                ))}
              </div>
            )}
            <TreeNode
              active={focusedRel === tabRel}
              disabled={!book}
              icon={book ? <FormatIcon format={book.format} className={KID_ICON} /> : <BookOpen aria-hidden="true" className={KID_ICON} />}
              label="原文"
              onClick={() => onOpenPage(tabRel)}
            />
            {sources.pages.length > 0 ? sources.pages.map(source => (
              <TreeNode
                key={source.rel}
                active={focusedRel === source.rel}
                icon={<File aria-hidden="true" className={KID_ICON} />}
                label={sources.pages.length > 1 ? `内容总结 · ${source.title}` : '内容总结'}
                treeRel={source.rel}
                onClick={() => onOpenPage(source.rel)}
              />
            )) : canNewSummary ? (
              <PendingSummaryNode iconClassName="size-3.5" onClick={() => onNewSummary?.(bookId)} />
            ) : (
              <TreeNode disabled icon={<File aria-hidden="true" className="size-3.5 shrink-0" />} label="内容总结 · 未收录" />
            )}
            {excerpts.pages.map(excerpt => (
              <TreeNode
                key={excerpt.rel}
                active={focusedRel === excerpt.rel}
                icon={<Quote aria-hidden="true" className={KID_ICON} />}
                label={excerpts.pages.length > 1 ? `摘录 · ${excerpt.title}` : '摘录'}
                treeRel={excerpt.rel}
                onClick={() => onOpenPage(excerpt.rel)}
              />
            ))}
            {concepts.pages.map(concept => knowledgeNode(concept, Lightbulb, '概念'))}
            {entities.pages.map(entity => knowledgeNode(entity, User, '实体'))}
            {(onNewSummary || onNewKnowledge) && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  title="在这份资料下新建内容总结、概念或实体"
                  disabled={!book}
                  className={cn(TREE_NODE, 'cursor-pointer text-muted-foreground outline-hidden hover:bg-black/[0.045] hover:text-primary focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-muted-foreground')}
                >
                  <span aria-hidden="true" className="w-3.5 shrink-0" />
                  <Plus aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">新建…</span>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-auto min-w-44">
                  <div className={MENU_CAP}>新建到这份资料下</div>
                  {onNewSummary && (
                    <DropdownMenuItem
                      className={cn(MENU_ITEM, 'data-disabled:text-muted-foreground data-disabled:opacity-100')}
                      disabled={hasSummary}
                      onClick={() => onNewSummary(bookId)}
                    >
                      <FileText className="size-3.5" /><span className="flex-1">内容总结</span>
                      {hasSummary && <span className="text-[11px] text-muted-foreground">已有</span>}
                    </DropdownMenuItem>
                  )}
                  {onNewKnowledge && (
                    <>
                      <DropdownMenuItem className={MENU_ITEM} onClick={() => onNewKnowledge('concept', bookId)}>
                        <Lightbulb className="size-3.5" /><span className="flex-1">概念…</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className={MENU_ITEM} onClick={() => onNewKnowledge('entity', bookId)}>
                        <User className="size-3.5" /><span className="flex-1">实体…</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>
    );
  };

  /** 工作台里的一篇产出：点了开标签；给了操作回调才出行尾「⋯」（出现规则同资料行） */
  const renderOutput = (output: WikiPage): ReactNode => {
    const hasActions = !!onRenameOutput || !!onDeleteOutput;
    return (
      <div key={output.rel} className="group/row relative">
        <TreeNode
          active={focusedRel === output.rel}
          icon={<PenLine aria-hidden="true" className={NODE_ICON} />}
          label={output.title}
          treeRel={output.rel}
          className={hasActions ? 'pr-7' : undefined}
          onClick={() => onOpenPage(output.rel)}
        />
        {hasActions && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`产出操作：${output.title}`}
              title="更多"
              className={cn(ROW_ACTION, 'absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100')}
            >
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-40">
              {onRenameOutput && (
                <DropdownMenuItem className={MENU_ITEM} onClick={() => onRenameOutput(output)}>
                  <Pencil className="size-3.5" /><span className="flex-1">重命名</span>
                </DropdownMenuItem>
              )}
              {onRenameOutput && onDeleteOutput && <DropdownMenuSeparator />}
              {onDeleteOutput && (
                <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={() => onDeleteOutput(output)}>
                  <Trash2 className="size-3.5" /><span className="flex-1">删除</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );
  };

  const renderChildren = (parentId: string | null): ReactNode => {
    const folders = materials.folders.filter(folder => folder.parentId === parentId);
    const ids = materialIds.filter(id => folderOf(id) === parentId);
    return (
      <>
        {folders.map(renderFolder)}
        {ids.map(renderMaterial)}
        {parentId && folders.length === 0 && ids.length === 0 && <div className={ALSO}>空文件夹</div>}
      </>
    );
  };

  const folderLabel = (folderId: string | null) => (folderId ? materials.folders.find(folder => folder.id === folderId)?.name : null) ?? '资料';

  return (
    <section aria-label="主题资料">
      <TreeGroup icon={<PenLine aria-hidden="true" className="size-[13px] shrink-0" />} label="工作台" className="mt-0" />
      {/* 研究笔记就是主题页本身：显示主题名（与页头大标题同源），过长截断、悬停看全名；删掉之后只剩新建入口 */}
      {page.noResearchNote ? (
        <TreeNode add disabled={!onNewNote} icon={<Plus aria-hidden="true" className="size-[15px] shrink-0" />} label="新建研究笔记" onClick={onNewNote} />
      ) : (
        <div className="group/row relative">
          <TreeNode
            active={focusedRel === null}
            icon={<Pin aria-hidden="true" className={NODE_ICON} />}
            label={page.title}
            className={onDeleteNote ? 'pr-7' : undefined}
            onClick={onOpenNote}
          />
          {onDeleteNote && (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={`研究笔记操作：${page.title}`}
                title="更多"
                className={cn(ROW_ACTION, 'absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100')}
              >
                <MoreHorizontal className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-auto min-w-40">
                <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={onDeleteNote}>
                  <Trash2 className="size-3.5" /><span className="flex-1">删除</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      {outputs.map(renderOutput)}
      <TreeNode add disabled={!onNewOutput} icon={<Plus aria-hidden="true" className="size-[15px] shrink-0" />} label="新建产出" onClick={onNewOutput} />

      <TreeGroup
        data-materials-group=""
        icon={<Library aria-hidden="true" className="size-[13px] shrink-0" />}
        label="资料"
        badge={materialIds.length}
        className={DROP_TARGET}
        {...dropProps(null)}
        action={(
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="添加资料" title="添加资料" disabled={disabled} className={cn(ROW_ACTION, 'size-6')}>
              <Plus className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-44">
              <DropdownMenuItem className={MENU_ITEM} disabled={!onAddExisting} onClick={onAddExisting}>
                <Plus className="size-3.5" />添加已有资料…
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} disabled={!onImport} onClick={() => onImport?.(null)}>
                <Download className="size-3.5" />导入新资料
              </DropdownMenuItem>
              <DropdownMenuItem className={MENU_ITEM} disabled={!canOrganize} onClick={() => showDialog({ kind: 'create', parentId: null })}>
                <FolderPlus className="size-3.5" />新建文件夹
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      />
      {renderChildren(null)}
      {materialIds.length === 0 && materials.folders.length === 0 && (
        <div className={cn(ALSO, 'py-1.5')}>还没有资料。可以从未归类里挑，或者直接导入。</div>
      )}

      {drag.dragging && createPortal(<div className="pointer-events-none fixed z-50 max-w-64 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
        style={{ left: drag.dragging.x + 12, top: drag.dragging.y + 12 }} role="status">{dragHint}</div>, document.body)}
      {dragMessage && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{dragMessage}</p>}
      <Dialog open={dialog !== null} onOpenChange={value => { if (!value) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog?.kind === 'create' ? '新建文件夹' : dialog?.kind === 'rename' ? '重命名文件夹' : dialog?.kind === 'delete' ? '删除文件夹' : '移动资料'}</DialogTitle>
            <DialogDescription>
              {dialog?.kind === 'delete' ? `删除“${dialog.folder.name}”后，里面的资料和子文件夹会移到上一层。「全部资料」中的原文件会保留。`
                : dialog?.kind === 'move' ? `选择“${dialog.title}”的存放位置。`
                  : `位置：${folderLabel(dialog?.kind === 'create' ? dialog.parentId : dialog?.kind === 'rename' ? dialog.folder.parentId : null)}`}
            </DialogDescription>
          </DialogHeader>
          {(dialog?.kind === 'create' || dialog?.kind === 'rename') && <form onSubmit={event => {
            event.preventDefault();
            if (!canOrganize || (dialog.kind !== 'create' && dialog.kind !== 'rename')) return;
            try {
              if (dialog.kind === 'create' && exceedsFolderDepth(materials, null, dialog.parentId)) throw new Error('文件夹最多两层');
              const folder = dialog.kind === 'create' ? { id: crypto.randomUUID(), parentId: dialog.parentId, name } : { ...dialog.folder, name };
              apply(saveMaterialFolder(materials, folder));
              expandFolder(folder.parentId);
            } catch (e) { setError(e instanceof Error ? e.message : '无法保存文件夹'); }
          }} className="space-y-4">
            <Input aria-label="文件夹名称" placeholder="文件夹名称" value={name} onChange={event => { setName(event.target.value); setError(''); }} autoFocus />
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => setDialog(null)}>取消</Button><Button type="submit" disabled={!name.trim() || !canOrganize}>保存</Button></DialogFooter>
          </form>}
          {dialog?.kind === 'delete' && <DialogFooter><Button variant="outline" onClick={() => setDialog(null)}>取消</Button><Button variant="destructive" disabled={!canOrganize} onClick={() => apply(deleteMaterialFolder(materials, dialog.folder.id))}>删除文件夹</Button></DialogFooter>}
          {dialog?.kind === 'move' && <div className="max-h-72 space-y-1 overflow-y-auto">
            {[{ id: null, name: '资料', parentId: null }, ...materials.folders].map(folder => <Button
              key={folder.id ?? 'root'} variant="ghost" className="w-full justify-start" disabled={!canOrganize || folderOf(dialog.bookId) === folder.id}
              onClick={() => { apply(moveTopicMaterials(materials, [bookKey(dialog.bookId)], folder.id)); expandFolder(folder.id); }}
            ><Folder /><span className="truncate">{folder.parentId ? `${materials.folders.find(parent => parent.id === folder.parentId)?.name} / ` : ''}{folder.name}</span></Button>)}
          </div>}
        </DialogContent>
      </Dialog>
    </section>
  );
}

