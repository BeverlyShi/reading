/**
 * TopicFileTree — 主题工作区左栏：主题名 + 搜索 / 新建 + 文件树（主题即文件夹，原型见 .design/topic-folders）。
 *
 * 浅灰托盘铺在主题白纸里；选中项是浮起的白条（与 workspaceTree 的 TREE_NODE_ACTIVE 同一材质）。
 * 展开箭头在行尾、「⋯」悬停才出；拖到文件夹上 = 挪进去（真挪磁盘文件，由外层接 relocate）。
 * 拖放（2026-11-04 改蓝）：落点文件夹垫链接蓝 10% 浅底、图标换成打开的文件夹、名字变蓝，不描框；拖回根目录整个列表垫一层 5% 的蓝；被拖的那一行原地变淡。
 * 单击开标签，双击固定（外层决定预览标签语义）。树的数据见 topicTreeModel.ts。
 */

import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowUpRight, BookOpen, ChevronDown, ChevronRight, Ellipsis, File, FileText, FileUp, Folder, FolderOpen, FolderPlus, Image as ImageIcon, Images, Lightbulb, Lock, PanelLeftClose, Plus, Search, User } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { convertFileSrc } from '@/platform';
import { imageThumb } from '@/services/sources/fileAccess';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL, TYPE_META } from '@/components/wiki/wikiVisuals';
import { StatusRing } from './topicVisuals';
import { MENU_ITEM } from './TopicActionsMenu';
import { KnowledgeNamePanel, NewPageItems, type NewPageActions } from './NewPageMenu';
import {
  canDropInto, filterTopicTree, flattenTopicTree, treeParentOf, type TopicTreeNode,
} from './topicTreeModel';

const EXPANDED_KEY = (topicDir: string) => `wenji.topicTreeOpen:${topicDir}`;

function loadExpanded(topicDir: string): Set<string> | null {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY(topicDir));
    return raw ? new Set(JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

function saveExpanded(topicDir: string, expanded: Set<string>) {
  try {
    localStorage.setItem(EXPANDED_KEY(topicDir), JSON.stringify([...expanded]));
  } catch { /* 存不了就只在本次会话里记着 */ }
}

const BOOK_ICON_COLOR: Record<string, string> = {
  epub: 'text-type-epub',
  pdf: 'text-type-pdf',
  article: 'text-type-article',
  transcript: 'text-type-video',
  photos: 'text-type-video',
};

/** 图片行首的小缩略图：滚到看得见才要，省得几千张图一次全转 */
function ImageThumb({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const load = () => { void imageThumb(path).then(thumb => { if (alive && thumb) setSrc(convertFileSrc(thumb)); }); };
    if (typeof IntersectionObserver === 'undefined') {
      load();
      return () => { alive = false; };
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    });
    observer.observe(el);
    return () => { alive = false; observer.disconnect(); };
  }, [path]);
  return (
    <span ref={ref} aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-[2px] bg-muted">
      {src
        ? <img src={src} alt="" draggable={false} className="size-full object-cover" />
        : <ImageIcon className="size-3 text-muted-foreground" />}
    </span>
  );
}

function NodeIcon({ node, dropping = false, wikiRoot }: { node: TopicTreeNode; dropping?: boolean; wikiRoot?: string | null }) {
  if (node.kind === 'book' && node.reference) {
    // 替身：图标右下角带小箭头
    return (
      <span className="relative flex shrink-0">
        <NodeIcon node={{ ...node, reference: false }} wikiRoot={wikiRoot} />
        <span aria-hidden="true" className="absolute -right-1 -bottom-1 flex items-center justify-center rounded-[2px] bg-hover text-foreground">
          <ArrowUpRight className="size-2.5" />
        </span>
      </span>
    );
  }
  if (node.kind === 'book' && node.format === 'image') {
    return wikiRoot ? <ImageThumb path={`${wikiRoot.replace(/\/+$/, '')}/${node.fileRel}`} /> : <ImageIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (node.kind === 'book' && node.format === 'file') {
    return <File aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (node.kind === 'folder') {
    // 拖着东西停在文件夹上：文件夹打开、变蓝（与选中同一个链接蓝）
    if (dropping) return <FolderOpen aria-hidden="true" className="size-3.5 shrink-0 fill-link/15 text-link" />;
    return <Folder aria-hidden="true" className="size-3.5 shrink-0 fill-muted text-muted-foreground" />;
  }
  if (node.kind === 'book') {
    const Icon = node.format === 'photos' ? Images : node.format === 'epub' ? BookOpen : FileText;
    return <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', BOOK_ICON_COLOR[node.format] ?? 'text-muted-foreground')} />;
  }
  const meta = TYPE_META[node.pageType];
  const color = meta.dot.replace('bg-', 'text-');
  // 概念、实体和总结混在一起放，靠图标认
  const Icon = node.pageType === 'concept' ? Lightbulb : node.pageType === 'entity' ? User : FileText;
  return <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', node.pageType === 'output' ? 'text-muted-foreground' : color)} />;
}

export interface TopicFileTreeProps {
  topicDir: string;
  /** wiki 根：图片行的缩略图按它拼绝对路径 */
  wikiRoot?: string | null;
  title: string;
  status: QuestionStatus;
  nodes: TopicTreeNode[];
  /** 当前标签对应的树节点 rel（页面 rel 或原文的 rel_path）；首页时为 null */
  activeRel: string | null;
  /** 只读（迁移前的老布局或没有 wiki 根）：不出新建、拖动、「⋯」 */
  readOnly?: boolean;
  onGoHome: () => void;
  onOpen: (node: TopicTreeNode, pin: boolean) => void;
  /** 行尾「在右侧打开」：开在另一栏，当前页面不动 */
  onOpenBeside?: (node: TopicTreeNode) => void;
  onMove: (node: TopicTreeNode, targetDir: string) => void;
  /** 能不能在树里改名（不给 = 都能改） */
  canRename?: (node: TopicTreeNode) => boolean;
  onRename: (node: TopicTreeNode, name: string) => void;
  onDelete: (node: TopicTreeNode) => void;
  onAsk: (node: TopicTreeNode) => void;
  /** 查概念 / 实体的名字有没有被占用 */
  knowledgeIndex: WikiIndex;
  onNewSummary: (dir: string) => void;
  onNewKnowledge: (dir: string, kind: KnowledgeKind, name: string) => void;
  /** 起的名字已是同类页：打开它，不新建 */
  onOpenExisting: (rel: string) => void;
  onNewFolder: (dir: string) => Promise<string | null>;
  onImport: (dir: string) => void;
  /** 收起整棵树（树顶那一行右端的面板按钮；展开按钮在标签条最左边） */
  onCollapse?: () => void;
}

export function TopicFileTree({
  topicDir, wikiRoot, title, status, nodes, activeRel, readOnly = false,
  onGoHome, onOpen, onOpenBeside, onMove, canRename, onRename, onDelete, onAsk, knowledgeIndex, onNewSummary, onNewKnowledge, onOpenExisting, onNewFolder, onImport, onCollapse,
}: TopicFileTreeProps) {
  const { t } = useTranslation(['topics', 'page']);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(topicDir) ?? new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** 最近点过的文件夹：「+」里新建的东西和导入的文件落在这里 */
  const [focusDir, setFocusDir] = useState<string>(topicDir);
  const dragging = useRef<TopicTreeNode | null>(null);
  /** 正被拖着的那一行（原地变淡） */
  const [draggingRel, setDraggingRel] = useState<string | null>(null);
  /** 「+」菜单：开合由这里管，新建概念 / 实体时原地换成起名框 */
  const [newOpen, setNewOpen] = useState(false);
  const [naming, setNaming] = useState<KnowledgeKind | null>(null);

  useEffect(() => {
    setExpanded(loadExpanded(topicDir) ?? new Set());
    setFocusDir(topicDir);
  }, [topicDir]);

  // 打开的文件所在的文件夹自动展开
  useEffect(() => {
    if (!activeRel || !activeRel.startsWith(`${topicDir}/`)) return;
    setExpanded(prev => {
      const next = new Set(prev);
      let changed = false;
      for (let dir = treeParentOf(activeRel); dir && dir !== topicDir; dir = treeParentOf(dir)) {
        if (!next.has(dir)) { next.add(dir); changed = true; }
      }
      if (!changed) return prev;
      saveExpanded(topicDir, next);
      return next;
    });
  }, [activeRel, topicDir]);

  const searching = query.trim().length > 0;
  const rows = useMemo(
    () => flattenTopicTree(searching ? filterTopicTree(nodes, query) : nodes, expanded, searching),
    [nodes, expanded, query, searching],
  );

  const isActive = (node: TopicTreeNode) => activeRel !== null && (activeRel === node.rel || (node.kind === 'book' && node.fileRel === activeRel));

  // 上下键在文件之间走（文件夹跳过），连续翻图不用回鼠标
  const stepFile = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if ((event.target as HTMLElement).closest('input')) return;
    const files = rows.filter(row => row.node.kind !== 'folder');
    const at = files.findIndex(row => isActive(row.node));
    const next = files[at === -1 ? 0 : at + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    onOpen(next.node, false);
  };

  // 走到哪一行，滚到哪一行
  const treeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    treeRef.current?.querySelector('[role="treeitem"][aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [activeRel]);

  const toggle = (rel: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel); else next.add(rel);
      saveExpanded(topicDir, next);
      return next;
    });
  };

  const focusedDirName = focusDir === topicDir ? null : focusDir.slice(topicDir.length + 1);

  const newPageActions: NewPageActions = {
    index: knowledgeIndex,
    onNewSummary: () => onNewSummary(focusDir),
    onNewKnowledge: (kind, name) => onNewKnowledge(focusDir, kind, name),
    onOpenExisting,
  };

  async function newFolder() {
    const rel = await onNewFolder(focusDir);
    if (rel) setRenaming(rel);
  }

  function dropOn(event: DragEvent, targetDir: string) {
    event.preventDefault();
    event.stopPropagation();
    const node = dragging.current;
    dragging.current = null;
    setDropTarget(null);
    setDraggingRel(null);
    if (node && canDropInto(node, targetDir)) onMove(node, targetDir);
  }

  function overTarget(event: DragEvent, targetDir: string) {
    const node = dragging.current;
    if (!node) return;
    if (!canDropInto(node, targetDir)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== targetDir) setDropTarget(targetDir);
  }

  return (
    // 顶上那一行贴着托盘上沿：中线与右边标签条的标签对齐
    <aside aria-label={t('tree.label')} className="flex w-[248px] shrink-0 flex-col gap-2 rounded-xl bg-hover px-1.5 pb-2.5">
      <div className="flex h-8 items-center gap-0.5">
        <button
          type="button"
          onClick={onGoHome}
          title={t('tree.backHome')}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left outline-hidden hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring"
        >
          <StatusRing status={status} className="size-4" />
          <span className="min-w-0 flex-1 truncate text-base font-semibold">{title}</span>
          <span className="shrink-0 text-meta text-muted-foreground">{STATUS_LABEL[status]}</span>
        </button>
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            aria-label={t('page:tabs.collapseTree')}
            aria-expanded="true"
            title={t('page:tabs.collapseTreeShortcut')}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PanelLeftClose aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 pr-0.5">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-background px-2 text-muted-foreground shadow-[0_0_0_1px_rgb(0_0_0/0.06)] focus-within:shadow-[0_0_0_1px_rgb(0_0_0/0.16)]">
          <Search aria-hidden="true" className="size-3 shrink-0" />
          <span className="sr-only">{t('tree.search')}</span>
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') setQuery(''); }}
            placeholder={t('tree.search')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-fg-4"
          />
        </label>
        {!readOnly && (
          <DropdownMenu open={newOpen} onOpenChange={next => { setNewOpen(next); if (!next) setNaming(null); }}>
            <DropdownMenuTrigger
              aria-label={t('tree.new')}
              title={t('tree.new')}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-2 outline-hidden hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-foreground/[0.07]"
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-[208px]">
              {naming ? (
                <KnowledgeNamePanel kind={naming} actions={newPageActions} onBack={() => setNaming(null)} onDone={() => { setNewOpen(false); setNaming(null); }} />
              ) : (
                <>
                  <p className="px-2 py-1 text-meta text-muted-foreground">
                    {focusedDirName ? t('tree.inFolder', { name: focusedDirName }) : t('tree.inTopicRoot')}
                  </p>
                  <NewPageItems actions={newPageActions} onNaming={setNaming} />
                  <DropdownMenuItem className={MENU_ITEM} onClick={() => void newFolder()}>
                    <FolderPlus aria-hidden="true" className="size-3" /><span className="flex-1">{t('tree.newFolder')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className={MENU_ITEM} onClick={() => onImport(focusDir)}>
                    <FileUp aria-hidden="true" className="size-3" /><span className="flex-1">{t('tree.import')}</span>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div
        ref={treeRef}
        role="tree"
        aria-label={t('tree.label')}
        onKeyDown={stepFile}
        onDragOver={event => overTarget(event, topicDir)}
        onDragLeave={event => { if (event.currentTarget === event.target) setDropTarget(null); }}
        onDrop={event => dropOn(event, topicDir)}
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-px overflow-y-auto rounded-lg pb-6',
          // 拖回主题根目录：整个列表垫一层很浅的链接蓝
          'transition-colors duration-150',
          dropTarget === topicDir && 'bg-link/5',
        )}
      >
        {searching && rows.length === 0 && (
          <p className="px-2 py-3 text-xs leading-prose text-muted-foreground">{t('tree.noResults', { query: query.trim() })}</p>
        )}
        {!searching && rows.length === 0 && (
          <p className="px-2 py-3 text-xs leading-prose text-muted-foreground">{t('tree.empty')}</p>
        )}
        {rows.map((row, i) => {
          const { node, depth, open } = row;
          const prev = rows[i - 1]?.node;
          // 文件夹一组、文件一组：根层从文件夹换到文件时空一点
          const gap = depth === 0 && prev && prev.kind === 'folder' && node.kind !== 'folder' && rows[i - 1].depth === 0;
          const active = isActive(node);
          const dropping = node.kind === 'folder' && dropTarget === node.rel;
          const targetDir = node.kind === 'folder' ? node.rel : treeParentOf(node.rel);
          const editable = !readOnly;
          return (
            <div key={node.rel} className={cn(gap && 'mt-2.5')}>
              <div
                role="treeitem"
                aria-selected={active}
                aria-expanded={node.kind === 'folder' ? open : undefined}
                draggable={editable}
                onDragStart={event => {
                  dragging.current = node;
                  setDraggingRel(node.rel);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', node.rel);
                }}
                onDragEnd={() => { dragging.current = null; setDropTarget(null); setDraggingRel(null); }}
                onDragOver={event => overTarget(event, targetDir)}
                onDrop={event => dropOn(event, targetDir)}
                className={cn(
                  // 文件很多时，屏幕外的行不绘制
                  'group relative flex h-7 items-center rounded-md transition-[background-color,opacity] duration-150 [contain-intrinsic-size:auto_28px] [content-visibility:auto]',
                  // 落点文件夹：链接蓝 10% 浅底 + 蓝字（不描框）；被拖的那一行原地变淡
                  dropping ? 'bg-link/10' : active ? 'bg-background shadow-card' : 'hover:bg-foreground/[0.045]',
                  draggingRel === node.rel && 'opacity-40',
                )}
                style={{ paddingLeft: 8 + depth * 18 }}
              >
                {renaming === node.rel ? (
                  <RenameInput
                    initial={node.name}
                    onDone={name => {
                      setRenaming(null);
                      if (name && name !== node.name) onRename(node, name);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (node.kind === 'folder') { toggle(node.rel); setFocusDir(node.rel); return; }
                      setFocusDir(treeParentOf(node.rel));
                      onOpen(node, false);
                    }}
                    onDoubleClick={() => { if (node.kind !== 'folder') onOpen(node, true); }}
                    className={cn(
                      'flex h-full min-w-0 flex-1 items-center gap-1.5 pr-2 text-left text-ui outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-md',
                      dropping ? 'text-link' : active ? 'text-foreground' : 'text-fg-2',
                    )}
                  >
                    <NodeIcon node={node} dropping={dropping} wikiRoot={wikiRoot} />
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={node.kind === 'book' && node.reference ? t('tree.alsoIn', { topic: node.fileRel.split('/')[0] }) : undefined}
                    >
                      {node.name}
                    </span>
                    {/* 行尾标记一律靠右对齐；悬停时让位给「⋯」（同一个位置） */}
                    <span className={cn('flex shrink-0 items-center gap-1.5', editable && 'group-hover:invisible group-has-[[data-popup-open]]:invisible')}>
                      {node.kind === 'book' && node.unseen && (
                        <span role="img" aria-label={t('tree.unseen')} className="size-1.5 shrink-0 rounded-full bg-primary" />
                      )}
                      {node.kind === 'book' && (
                        <Lock role="img" aria-label={t('tree.readOnly')} className="size-2.5 shrink-0 text-fg-4" />
                      )}
                      {node.kind === 'folder' && (
                        open
                          ? <ChevronDown aria-hidden="true" className="size-2.5 shrink-0 text-fg-4" />
                          : <ChevronRight aria-hidden="true" className="size-2.5 shrink-0 text-fg-4" />
                      )}
                    </span>
                  </button>
                )}
                {editable && renaming !== node.rel && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={t('tree.more', { name: node.name })}
                      className="absolute top-1/2 right-1 flex size-[22px] -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover:opacity-100 hover:bg-foreground/[0.06] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:opacity-100"
                    >
                      <Ellipsis aria-hidden="true" className="size-3" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto min-w-[164px]">
                      {(canRename?.(node) ?? true) && (
                        <DropdownMenuItem className={MENU_ITEM} onClick={() => setRenaming(node.rel)}>{t('tree.rename')}</DropdownMenuItem>
                      )}
                      {node.kind !== 'folder' && onOpenBeside && (
                        <DropdownMenuItem className={MENU_ITEM} onClick={() => onOpenBeside(node)}>{t('tree.openBeside')}</DropdownMenuItem>
                      )}
                      {node.kind !== 'folder' && (
                        <DropdownMenuItem className={MENU_ITEM} onClick={() => onAsk(node)}>{t('tree.ask')}</DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={() => onDelete(node)}>
                        {node.kind === 'book' && node.reference ? t('tree.removeFromTopic') : t('tree.delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      autoFocus
      aria-label={initial}
      value={value}
      onChange={event => setValue(event.target.value)}
      onFocus={event => event.currentTarget.select()}
      onBlur={() => finish(value.trim() || null)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') finish(value.trim() || null);
        if (event.key === 'Escape') finish(null);
      }}
      className="mr-1.5 ml-5 h-[22px] min-w-0 flex-1 rounded-sm bg-background px-1.5 text-ui text-foreground shadow-[0_0_0_1.5px_var(--color-foreground)] outline-none"
    />
  );
}
