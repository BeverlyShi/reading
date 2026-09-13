import { createPortal } from 'react-dom';
import { useCardDrag } from '@/hooks/useCardDrag';
import { BookOpen, ChevronRight, FileText, Folder, FolderOpen, FolderPlus, FolderInput, Link2, MoreHorizontal, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarProvider } from '@/components/ui/sidebar';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { deleteMaterialFolder, EMPTY_TOPIC_MATERIALS, moveTopicMaterials, saveMaterialFolder, type TopicMaterialFolder, type TopicMaterials } from '@/services/wiki/topicMaterials';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useMemo, useState, type PointerEvent, type ReactNode } from 'react';
import { useBookStore } from '@/stores/bookStore';
import { buildNameIndex, resolveName } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { OpenPeek } from './peekContext';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';

type MaterialRow = { key: string; title: string; bookId?: string; rel?: string; available?: boolean; groupBookId?: string };
type FolderDialog = { kind: 'create'; parentId: string | null } | { kind: 'rename' | 'delete'; folder: TopicMaterialFolder } | { kind: 'move'; row: MaterialRow };

const BOOK_GROUP_DRAG_PREFIX = 'book-group:';
const bookGroupDragKey = (parentId: string | null, bookId: string) =>
  `${BOOK_GROUP_DRAG_PREFIX}${encodeURIComponent(parentId ?? '')}:${encodeURIComponent(bookId)}`;
function parseBookGroupDragKey(key: string): { parentId: string | null; bookId: string } | null {
  if (!key.startsWith(BOOK_GROUP_DRAG_PREFIX)) return null;
  const [parentId, bookId] = key.slice(BOOK_GROUP_DRAG_PREFIX.length).split(':');
  if (bookId === undefined) return null;
  return { parentId: decodeURIComponent(parentId) || null, bookId: decodeURIComponent(bookId) };
}

/** sidebar-11 的递归文件树；文件夹仅组织当前主题中的资料。 */
export function TopicMaterialsRail({
  page, bookIds: bookIdsOverride, index, onChangeBookIds, onOpenBook, onOpenPage, onInsertLink, onImport,
  materials = EMPTY_TOPIC_MATERIALS, onChangeMaterials, disabled = false, focusedRel = null,
}: {
  page: WikiPage;
  bookIds?: string[];
  index: WikiIndex;
  onChangeBookIds: (bookIds: string[]) => void;
  onOpenBook: (bookId: string) => void;
  onOpenPage: OpenPeek;
  onInsertLink?: (rel: string) => void;
  onImport?: (folderId: string | null) => void;
  materials?: TopicMaterials;
  onChangeMaterials?: (materials: TopicMaterials) => void;
  disabled?: boolean;
  /** 当前真正正在查看的预览资料；null 表示正在看主题主栏或原文。 */
  focusedRel?: string | null;
}) {
  const books = useBookStore(s => s.books);
  const [closedFolders, setClosedFolders] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<FolderDialog | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [dragMessage, setDragMessage] = useState('');
  const [open, setOpen] = useState(true);
  const bookIds = bookIdsOverride ?? page.bookIds ?? [];
  const names = useMemo(() => buildNameIndex(index), [index]);
  const linkedPages = useMemo(() => {
    const namesToResolve = page.outLinks;
    const out: WikiPage[] = [];
    const seen = new Set<string>();
    for (const name of namesToResolve) {
      const linked = index.byRel.get(name) ?? resolveName(names, name, page.type);
      if (!linked || linked.rel === page.rel || seen.has(linked.rel)) continue;
      seen.add(linked.rel);
      out.push(linked);
    }
    return out;
  }, [index, names, page]);

  const referenceBooks = useMemo(() => {
    const result = new Map<string, string>();
    for (const [target, bookId] of Object.entries(page.referenceBooks ?? {})) {
      const linked = index.byRel.get(target) ?? resolveName(names, target, page.type);
      if (linked && !result.has(linked.rel)) result.set(linked.rel, bookId);
    }
    // 搜索直达的共享知识优先放进本主题已经使用的书籍分组。
    const preferred = new Set([...bookIds, ...referencedBookIds(page.linkNames), ...result.values()]);
    const ordered = books.slice().sort((a, b) => Number(preferred.has(b.id)) - Number(preferred.has(a.id)));
    for (const book of ordered) {
      for (const group of collectBookKnowledge(index, book.id)) {
        for (const linked of group.pages) if (!result.has(linked.rel)) result.set(linked.rel, book.id);
      }
    }
    return result;
  }, [bookIds, books, index, names, page.linkNames, page.referenceBooks, page.type]);
  const rows: MaterialRow[] = [
    ...[...new Set([...bookIds, ...referencedBookIds(page.linkNames)])].map(id => {
      const book = books.find(book => book.id === id);
      return { key: `book:${id}`, bookId: id, groupBookId: id, title: book?.title ?? `原书已不可用（${id}）`, available: !!book };
    }),
    ...linkedPages.map(linked => ({
      key: `wiki:${linked.rel}`, rel: linked.rel, title: linked.title,
      groupBookId: referenceBooks.get(linked.rel) ?? linked.bookId ?? undefined,
    })),
  ];
  const canOrganize = !!onChangeMaterials && !disabled;
  const folderOf = (row: MaterialRow): string | null => {
    const sourceBook = row.groupBookId;
    const destination = Object.prototype.hasOwnProperty.call(materials.placements, row.key)
      ? materials.placements[row.key] : sourceBook ? materials.placements[`book:${sourceBook}`] : null;
    return materials.folders.some(folder => folder.id === destination) ? destination ?? null : null;
  };
  const showDialog = (next: FolderDialog) => {
    setName(next.kind === 'rename' ? next.folder.name : '');
    setError('');
    setDialog(next);
  };
  const expand = (folderId: string | null) => {
    setOpen(true);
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
    const group = parseBookGroupDragKey(key);
    if (group) {
      const visibleRows = rows.filter(row => row.groupBookId === group.bookId && folderOf(row) === group.parentId);
      if (!visibleRows.length || visibleRows.every(row => folderOf(row) === folderId)) return null;
      return moveTopicMaterials(materials, visibleRows.map(row => row.key), folderId);
    }
    if (key.startsWith('folder:')) {
      const folder = materials.folders.find(folder => `folder:${folder.id}` === key);
      if (!folder || folder.parentId === folderId) return null;
      return saveMaterialFolder(materials, { ...folder, parentId: folderId });
    }
    const row = rows.find(row => row.key === key);
    if (!row || folderOf(row) === folderId) return null;
    return moveTopicMaterials(materials, [row.key, ...(row.bookId ? rows.filter(item => item.groupBookId === row.bookId).map(item => item.key) : [])], folderId);
  };
  const dropPrefix = `topic-material:${page.rel}:`;
  const drag = useCardDrag({
    onDragStart: () => setDragMessage(''),
    onDrop: (dropId, key) => {
      if (!dropId.startsWith(dropPrefix)) return;
      const folderId = dropId.slice(dropPrefix.length) || null;
      try {
        const next = movedMaterials(key, folderId);
        if (next) { onChangeMaterials?.(next); expand(folderId); }
      } catch (e) { setDragMessage(e instanceof Error ? e.message : '无法移动'); }
    },
  });
  let dropTarget: string | null | undefined;
  let dragHint = '拖到文件夹移入，拖到“主题资料”移回根目录';
  if (drag.dragging && drag.hoverDropId?.startsWith(dropPrefix)) {
    const folderId = drag.hoverDropId.slice(dropPrefix.length) || null;
    try {
      if (movedMaterials(drag.dragging.key, folderId)) {
        dropTarget = folderId;
        dragHint = `移入“${materials.folders.find(folder => folder.id === folderId)?.name ?? '主题资料'}”`;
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
  const addMenu = (folder: TopicMaterialFolder | null) => (
    <DropdownMenu>
      <DropdownMenuTrigger render={<SidebarMenuAction
        className={folder ? 'right-7' : undefined} showOnHover={!!folder}
        aria-label={`添加到${folder?.name ?? '主题资料'}`} title="添加" disabled={disabled}
      />}><Plus /></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40">
        <DropdownMenuItem disabled={!onImport} onClick={() => { expand(folder?.id ?? null); onImport?.(folder?.id ?? null); }}><Upload />导入资料</DropdownMenuItem>
        <DropdownMenuItem disabled={!canOrganize} onClick={() => showDialog({ kind: 'create', parentId: folder?.id ?? null })}><FolderPlus />新建文件夹</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const renderRow = (row: MaterialRow) => (
    <SidebarMenuItem key={row.key}>
      <SidebarMenuButton
        title={row.title}
        {...dragProps(row.key)}
        isActive={!!row.rel && row.rel === focusedRel}
        aria-current={row.rel && row.rel === focusedRel ? 'page' : undefined}
        className="my-0.5 h-auto min-h-8 justify-start py-2 text-[13px] font-normal hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:bg-sidebar-accent data-active:text-foreground [&_svg]:!size-3.5 [&_svg]:text-muted-foreground"
        aria-label={row.rel ? `预览：${row.title}` : `阅读《${row.available ? row.title : row.bookId}》`}
        disabled={!row.rel && !row.available}
        onClick={() => row.rel ? onOpenPage(row.rel) : onOpenBook(row.bookId!)}
      >
        {row.rel ? <FileText /> : <BookOpen />}<span>{row.bookId ? '原书' : row.title}</span>
      </SidebarMenuButton>
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={`资料操作：${row.bookId && !row.available ? row.bookId : row.title}`} title="更多操作" />}><MoreHorizontal /></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-40">
          {row.bookId && <DropdownMenuItem aria-label={row.available ? `阅读《${row.title}》原文` : `原书已不在全部资料中（${row.bookId}）`} disabled={!row.available} onClick={() => onOpenBook(row.bookId!)}><BookOpen />阅读原文</DropdownMenuItem>}
          <DropdownMenuItem aria-label={`插入引用：${row.title}`} disabled={!onInsertLink || disabled || (row.rel ? !index.byRel.has(row.rel) : !row.available)} onClick={() => onInsertLink?.(row.rel ?? `book:${row.bookId}`)}><Link2 />引用到文章</DropdownMenuItem>
          <DropdownMenuItem disabled={!canOrganize} onClick={() => showDialog({ kind: 'move', row })}><FolderInput />移动到文件夹</DropdownMenuItem>
          {row.bookId && bookIds.includes(row.bookId) && <DropdownMenuItem disabled={disabled} aria-label={`解除关联：${row.available ? row.title : row.bookId}`} onClick={() => onChangeBookIds(bookIds.filter(id => id !== row.bookId))}><X />解除关联</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
  const renderChildren = (parentId: string | null): ReactNode => {
    const folders = materials.folders.filter(folder => folder.parentId === parentId);
    const children = rows.filter(row => folderOf(row) === parentId);
    return <>
      {folders.map(folder => <SidebarMenuItem key={folder.id}>
        <Collapsible open={!closedFolders.has(folder.id)} onOpenChange={value => setClosedFolders(previous => {
          const next = new Set(previous);
          if (value) next.delete(folder.id); else next.add(folder.id);
          return next;
        })}>
          <SidebarMenuButton render={<CollapsibleTrigger />} {...dragProps(`folder:${folder.id}`)}
            {...dropProps(folder.id)} className="min-h-9 h-auto px-2 py-2 text-[13px] font-normal hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-[drop-target=true]:bg-accent data-[drop-target=true]:ring-1 data-[drop-target=true]:ring-ring group pr-14 group-has-data-[sidebar=menu-action]/menu-item:pr-14" aria-label={`文件夹：${folder.name}`} title={folder.name}>
            <ChevronRight className="!size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-90" /><Folder className="!size-4 text-muted-foreground" /><span>{folder.name}</span>
          </SidebarMenuButton>
          {addMenu(folder)}
          <DropdownMenu>
            <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={`文件夹操作：${folder.name}`} title="更多操作" disabled={!canOrganize} />}><MoreHorizontal /></DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => showDialog({ kind: 'rename', folder })}><Pencil />重命名</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => showDialog({ kind: 'delete', folder })}><Trash2 />删除文件夹</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <CollapsibleContent><SidebarMenuSub className="mx-0 ml-3 mr-0 translate-x-0 gap-0 border-border/60 px-0 pl-2 py-0">{renderChildren(folder.id)}</SidebarMenuSub></CollapsibleContent>
        </Collapsible>
      </SidebarMenuItem>)}
      {children.filter(row => !row.groupBookId).map(renderRow)}
      {[...new Set(children.flatMap(row => row.groupBookId ? [row.groupBookId] : []))].map(bookId => {
        const key = `${parentId ?? 'root'}:book:${bookId}`;
        const dragKey = bookGroupDragKey(parentId, bookId);
        const title = books.find(book => book.id === bookId)?.title ?? `原书已不可用（${bookId}）`;
        return <SidebarMenuItem key={key}>
          <Collapsible open={!closedFolders.has(key)} onOpenChange={value => setClosedFolders(previous => {
            const next = new Set(previous);
            if (value) next.delete(key); else next.add(key);
            return next;
          })}>
            <SidebarMenuButton render={<CollapsibleTrigger />} {...dragProps(dragKey)} className="min-h-9 h-auto px-2 py-2 text-[13px] font-normal hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring group" aria-label={`书籍文件夹：${title}`} title={title}>
              <ChevronRight className="!size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-90" /><Folder className="!size-4 text-muted-foreground" /><span>{title}</span>
            </SidebarMenuButton>
            <CollapsibleContent><SidebarMenuSub className="mx-0 ml-3 mr-0 translate-x-0 gap-0 border-border/60 px-0 pl-2 py-0">{children.filter(row => row.groupBookId === bookId).map(renderRow)}</SidebarMenuSub></CollapsibleContent>
          </Collapsible>
        </SidebarMenuItem>;
      })}
      {!folders.length && !children.length && <li className="px-2 py-2 text-xs leading-relaxed text-muted-foreground">{parentId ? '空文件夹' : '还没有资料，点击＋导入资料或新建文件夹。'}</li>}
    </>;
  };
  return (
    <section aria-label="主题资料" className="pt-3">
      <SidebarProvider keyboardShortcut={false} className="min-h-0 w-full bg-transparent">
        <SidebarMenu>
          <SidebarMenuItem>
            <Collapsible open={open} onOpenChange={setOpen}>
              <SidebarMenuButton render={<CollapsibleTrigger />} {...dropProps(null)} className="min-h-10 h-auto px-2 py-2 text-sm font-medium hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-[drop-target=true]:bg-accent data-[drop-target=true]:ring-1 data-[drop-target=true]:ring-ring group pr-8" aria-label="主题资料">
                <ChevronRight className="!size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-90" /><FolderOpen className="!size-4 text-muted-foreground" /><span className="flex-1">主题资料</span>
                <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal tabular-nums" aria-label={`${rows.length} 项资料`}>{rows.length}</Badge>
              </SidebarMenuButton>
              {addMenu(null)}
              <CollapsibleContent><SidebarMenuSub className="mx-0 ml-3 mr-0 translate-x-0 gap-0 border-border/60 px-0 pl-2 py-0">{renderChildren(null)}</SidebarMenuSub></CollapsibleContent>
            </Collapsible>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarProvider>
      {drag.dragging && createPortal(<div className="pointer-events-none fixed z-50 max-w-64 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
        style={{ left: drag.dragging.x + 12, top: drag.dragging.y + 12 }} role="status">{dragHint}</div>, document.body)}
      {dragMessage && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{dragMessage}</p>}
      <Dialog open={dialog !== null} onOpenChange={value => { if (!value) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog?.kind === 'create' ? '新建文件夹' : dialog?.kind === 'rename' ? '重命名文件夹' : dialog?.kind === 'delete' ? '删除文件夹' : '移动资料'}</DialogTitle>
            <DialogDescription>
              {dialog?.kind === 'delete' ? `删除“${dialog.folder.name}”后，里面的资料和子文件夹会移到上一层。「全部资料」中的原文件会保留。`
                : dialog?.kind === 'move' ? `选择“${dialog.row.title}”的存放位置。`
                  : `位置：${dialog?.kind === 'create' && dialog.parentId ? materials.folders.find(folder => folder.id === dialog.parentId)?.name : dialog?.kind === 'rename' && dialog.folder.parentId ? materials.folders.find(folder => folder.id === dialog.folder.parentId)?.name : '主题资料'}`}
            </DialogDescription>
          </DialogHeader>
          {(dialog?.kind === 'create' || dialog?.kind === 'rename') && <form onSubmit={event => {
            event.preventDefault();
            if (!canOrganize || (dialog.kind !== 'create' && dialog.kind !== 'rename')) return;
            try {
              const folder = dialog.kind === 'create' ? { id: crypto.randomUUID(), parentId: dialog.parentId, name } : { ...dialog.folder, name };
              apply(saveMaterialFolder(materials, folder));
              expand(folder.parentId);
            } catch (e) { setError(e instanceof Error ? e.message : '无法保存文件夹'); }
          }} className="space-y-4">
            <Input aria-label="文件夹名称" placeholder="文件夹名称" value={name} onChange={event => { setName(event.target.value); setError(''); }} autoFocus />
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => setDialog(null)}>取消</Button><Button type="submit" disabled={!name.trim() || !canOrganize}>保存</Button></DialogFooter>
          </form>}
          {dialog?.kind === 'delete' && <DialogFooter><Button variant="outline" onClick={() => setDialog(null)}>取消</Button><Button variant="destructive" disabled={!canOrganize} onClick={() => apply(deleteMaterialFolder(materials, dialog.folder.id))}>删除文件夹</Button></DialogFooter>}
          {dialog?.kind === 'move' && <div className="max-h-72 space-y-1 overflow-y-auto">
            {[{ id: null, name: '主题资料', parentId: null }, ...materials.folders].map(folder => <Button
              key={folder.id ?? 'root'} variant="ghost" className="w-full justify-start" disabled={!canOrganize || folderOf(dialog.row) === folder.id}
              onClick={() => { apply(moveTopicMaterials(materials, [dialog.row.key, ...(dialog.row.bookId ? rows.filter(row => row.groupBookId === dialog.row.bookId).map(row => row.key) : [])], folder.id)); expand(folder.id); }}
            ><Folder /><span className="truncate">{folder.parentId ? `${materials.folders.find(parent => parent.id === folder.parentId)?.name} / ` : ''}{folder.name}</span></Button>)}
          </div>}
        </DialogContent>
      </Dialog>
    </section>
  );
}
