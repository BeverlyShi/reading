/**
 * TopicFileTree — 主题工作区左栏：主题名 + 搜索 / 新建 + 文件树（主题即文件夹，原型见 .design/topic-folders）。
 *
 * 浅灰托盘铺在主题白纸里；选中项是浮起的白条（与 workspaceTree 的 TREE_NODE_ACTIVE 同一材质）。
 * 展开箭头在行尾、「⋯」悬停才出；拖到文件夹上 = 挪进去（真挪磁盘文件，由外层接 relocate）。
 * 混排与手排（2026-12）：同一层文件夹和文件不分先后，按顺序记录排（见 topicTreeModel.sortTreeLevel）。拖动时落点分三块——
 * 文件夹行上下各四分之一是插到它前 / 后，中间一半是挪进去（放到最后）；文件行上半是插到前面、下半是后面；展开着的文件夹下沿 = 插到它里面最前面。
 * 插入处画一条链接蓝横线；跨文件夹插入同样按位置。松手先把整层顺序交给外层记下（onOrderChange），再挪盘。
 * 新建的页面 / 文件夹、导入完的文件放在落点文件夹的最后，「用所选新建文件夹」放在所选第一项的位置。
 * 拖放（2026-11-04 改蓝）：落点文件夹垫链接蓝 10% 浅底、图标换成打开的文件夹、名字变蓝，不描框；拖回根目录整个列表垫一层 5% 的蓝；被拖的那一行原地变淡。
 * 单击开标签，双击固定（外层决定预览标签语义）。树的数据见 topicTreeModel.ts。
 * 多选照 Finder（规则见 topicTreeSelection）：Cmd / Shift 单击只选不打开，选中的行垫链接蓝浅底，拖其中一行整组走，右键或「⋯」批量删除。
 * 移动和批量删除：松手先让树变成结果的样子（applyTreeOp），Motion 做过渡，后台再落盘；失败时行回到原位。动画时长见 design-spec §7。
 * 从 Finder 拖文件进来：蓝框框住落点，松手后文件先以占位行出现在最终位置、行尾走进度（队列见 treeImportStore），不开面板、不挡操作。
 * 新建与导入（2026-11-21，原型 .design/topic-tree-new-folder）：落点 = 点中的文件夹 / 点中文件所在的文件夹 / 点空白处为根目录；
 * 入口三个——顶上「+」、文件夹行悬停的「+」、右键，菜单开着时落点用和拖入同一个蓝框圈出来；行尾「⋯」只管重命名和删除。
 * 新建文件夹先在原地起名，回车才落盘，Esc 不留空壳；多选后右键可「用所选新建文件夹」。新建的行淡入、下面的行顺势滑开。
 * 虚拟列表（2026-12 任务 8）：只挂视野附近的行，每行绝对定位、位置按下标算（见 ROW_STRIDE 那段）；滚到哪一行用 revealWhere 改 scrollTop，
 * 蓝框、插入横线也按下标算，不量 DOM。3000 个节点的树开合文件夹从 0.5–1s 的长任务降到一帧以内。
 */

import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, BookOpen, Check, ChevronDown, ChevronRight, Ellipsis, File, FilePlus, FileText, FileUp, Folder, FolderOpen, FolderPlus, Image as ImageIcon, Images, LoaderCircle, PanelLeftClose, Plus, RefreshCw, Search, X } from '@/components/ui/icons';
import { createPortal } from 'react-dom';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { convertFileSrc, pathForFile } from '@/platform';
import { imageThumb } from '@/services/sources/fileAccess';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { useTreeImportStore, type DroppedFile } from '@/stores/treeImportStore';
import { STATUS_LABEL, TYPE_META } from '@/components/wiki/wikiVisuals';
import { StatusRing } from './topicVisuals';
import { MENU_ITEM } from './TopicActionsMenu';
import {
  applyTreeOp, canDropAllInto, filterTopicTree, flattenTopicTree, mergeTreeImports, NO_TREE_ORDER, planTreeMoves, reorderTreeLevel, treeBaseName, treeLevelNames, treeParentOf,
  type TopicTreeNode, type TopicTreeRow, type TreeImportRow, type TreeMove, type TreeOptimisticOp, type TreeOrder,
} from './topicTreeModel';
import { useTreeNameTip } from './TreeNameTip';
import { NO_SELECTION, selectAll, selectOne, selectRange, stepRange, toggleOne, topLevelNodes, type TreeSelection } from './topicTreeSelection';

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

/** 按文件大小估一个导入时长，只用来让进度环走起来；走到头就换成转圈，直到真的导入完 */
const IMPORT_RING_CAP = 0.9;
const importEstimateMs = (size: number) => 1000 + (size / 40_000_000) * 1000;

/** 进度环；sweepMs 给了就由浏览器自己从 value 走到 IMPORT_RING_CAP（Web Animations），不靠 React 每隔一会儿重渲 */
function ImportRing({ value, sweepMs }: { value: number; sweepMs?: number }) {
  const arc = useRef<SVGCircleElement>(null);
  useEffect(() => {
    const el = arc.current;
    if (!el || !sweepMs || typeof el.animate !== 'function') return;
    const animation = el.animate([{ strokeDasharray: `${value} 1` }, { strokeDasharray: `${IMPORT_RING_CAP} 1` }], { duration: sweepMs, easing: 'linear', fill: 'forwards' });
    return () => animation.cancel();
  }, [value, sweepMs]);
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" className="size-3 shrink-0 -rotate-90 stroke-[1.5]">
      <circle cx="6" cy="6" r="4.75" className="stroke-border" />
      {value > 0 && <circle ref={arc} cx="6" cy="6" r="4.75" strokeLinecap="round" pathLength={1} strokeDasharray={`${value} 1`} className="stroke-link" />}
    </svg>
  );
}

/**
 * 占位行行尾：排队空环 → 导入中走环 → 走到头转圈；失败红点 + 灰字。
 * 走环由 ImportRing 交给浏览器动画，这里只在「走到头」那一刻用一个定时器换成转圈（以前每行每 150ms 重渲一次）
 */
function ImportStatus({ item }: { item: TreeImportRow }) {
  const { t } = useTranslation('topics');
  const running = item.status === 'importing';
  const doneAt = running && item.startedAt ? item.startedAt + importEstimateMs(item.size) : null;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (doneAt === null) return;
    const left = doneAt - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setTick(tick => tick + 1), left);
    return () => clearTimeout(timer);
  }, [doneAt]);
  if (item.status === 'failed') {
    return (
      <>
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />
        <span className="text-meta text-muted-foreground">{t('tree.importFailedMark')}</span>
      </>
    );
  }
  if (item.status === 'queued') return <ImportRing value={0} />;
  const now = Date.now();
  const progress = doneAt !== null && item.startedAt ? ((now - item.startedAt) / importEstimateMs(item.size)) * IMPORT_RING_CAP : IMPORT_RING_CAP;
  if (progress >= IMPORT_RING_CAP || doneAt === null) return <LoaderCircle aria-hidden="true" className="size-3 shrink-0 animate-spin text-link" />;
  return <ImportRing value={Math.max(0.04, progress)} sweepMs={doneAt - now} />;
}

const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes('Files');

/** 整组拖动时跟手的「一叠卡片」：只写第一个的名字，不写数量 */
function setStackDragImage(event: DragEvent, name: string) {
  const stack = document.createElement('div');
  stack.className = 'fixed top-0 -left-[2000px] h-10 w-[216px]';
  const card = (className: string, text?: string) => {
    const el = document.createElement('div');
    el.className = `absolute h-7 w-[200px] rounded-md border border-border bg-background ${className}`;
    if (text) el.textContent = text;
    stack.appendChild(el);
  };
  card('top-2 left-2');
  card('top-1 left-1');
  card('top-0 left-0 truncate px-2.5 text-ui leading-7 text-foreground shadow-raise', name);
  document.body.appendChild(stack);
  event.dataTransfer.setDragImage(stack, 14, 14);
  setTimeout(() => stack.remove(), 0);
}

/** design-spec §7 的两条缓动：标准 / 一次性确认的「盖章」 */
const MOTION_EASE = [0.22, 1, 0.36, 1] as const;
const STAMP_EASE = [0.34, 1.56, 0.64, 1] as const;
/** 行的位置动画 300ms，再留一点余量才开始真正落盘 */
const MOTION_SETTLE_MS = 320;
/** 缩进只加深到第 4 层，再往里名字就被挤没了 */
const MAX_INDENT_DEPTH = 3;
const indentOf = (depth: number) => 8 + Math.min(depth, MAX_INDENT_DEPTH) * 18;
/**
 * 虚拟列表的几何。行高是定的：每行 h-7（28px）、行与行之间 1px，步长 29px，所以第 i 项的位置直接按下标算，不用量。
 * 唯一不定高的是原地起名那一行（起名不合法时下面多一行红字）：挂着时量出它比 28px 多出的高度（creatingExtra），
 * 排在它后面的项整体往下挪这么多。以后谁要给行加不定高的内容，得照这个办法把多出来的高度记进 itemTop，不能只改样式。
 */
const ROW_H = 28;
const ROW_STRIDE = ROW_H + 1;
/** 视野上下各多挂这么多行，快速滚动时不露白 */
const OVERSCAN = 10;
/** 挂载窗口按这么多行取整：滚过这么多行才重渲一次树，而不是每滚一行都重渲 */
const WINDOW_CHUNK = 8;
function windowAt(scrollTop: number, height: number) {
  const start = Math.max(0, Math.floor(scrollTop / ROW_STRIDE) - OVERSCAN);
  const end = Math.ceil((scrollTop + height) / ROW_STRIDE) + OVERSCAN;
  return { start: start - (start % WINDOW_CHUNK), end: end + ((WINDOW_CHUNK - (end % WINDOW_CHUNK)) % WINDOW_CHUNK) };
}
/** 量不到视野高度时（还没挂上、测试环境）按窗口高度估 */
const fallbackViewHeight = () => (typeof window === 'undefined' ? 800 : window.innerHeight || 800);
/** 原地起名那一行的 key：和真实的 rel 不会撞 */
const CREATING_KEY = '\u0000new-folder';

/** 这一次移动 / 删除 / 新建的编排：哪些行新到（延迟毫秒）、哪些行退场（延迟秒） */
interface TreeMotionPlan {
  kind: 'move' | 'delete' | 'create';
  arrivals: ReadonlyMap<string, number>;
  leaveDelays: ReadonlyMap<string, number>;
}

function leaveMotion(plan: TreeMotionPlan | null | undefined, rel: string) {
  if (plan?.kind === 'delete') return { opacity: 0, x: -8, transition: { duration: 0.15, ease: 'easeOut' as const, delay: plan.leaveDelays.get(rel) ?? 0 } };
  if (plan?.kind === 'move') return { opacity: 0, transition: { duration: 0.15, ease: 'easeOut' as const } };
  return {}; // 普通收起文件夹、滚出视野：不做动画（不给目标值，退场当场结束）
}

const isPending = (node: TopicTreeNode) => node.kind === 'book' && !!node.pending;

/** 拖动的落点：放进 dir 这一层、插在 before 前面（null = 最后）；into = 落在文件夹中间（挪进去），line = 插入横线的位置 */
interface DropSpot {
  dir: string;
  before: string | null;
  into: boolean;
  line: { top: number; left: number } | null;
}
const PENDING_ACTION = 'flex size-[22px] items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

type MenuItemLike = ComponentType<{ className?: string; variant?: 'default' | 'destructive'; onClick?: () => void; children?: ReactNode }>;

const BOOK_ICON_COLOR: Record<string, string> = {
  epub: 'text-type-epub',
  pdf: 'text-type-pdf',
  article: 'text-type-article',
  transcript: 'text-type-video',
  photos: 'text-type-video',
};

/** 行挪到新位置是一个新元素：缩略图按书记住，不用重新转一遍 */
const thumbCache = new Map<string, string>();

/** 图片行首的小缩略图：滚到看得见才要，省得几千张图一次全转 */
function ImageThumb({ path, cacheKey }: { path: string; cacheKey: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(() => thumbCache.get(cacheKey) ?? null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const load = () => { void imageThumb(path).then(thumb => { if (!thumb) return;
      const url = convertFileSrc(thumb);
      thumbCache.set(cacheKey, url);
      if (alive) setSrc(url); }); };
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
  if (node.kind === 'book' && node.pending) {
    if (node.pending.folder) return <FolderOpen aria-hidden="true" className="size-3.5 shrink-0 fill-muted text-muted-foreground" />;
    if (node.format === 'image') return <ImageIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
    if (node.format === 'file') return <File aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  }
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
    return wikiRoot ? <ImageThumb path={`${wikiRoot.replace(/\/+$/, '')}/${node.fileRel}`} cacheKey={node.bookId} /> : <ImageIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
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
  return <FileText aria-hidden="true" className={cn('size-3.5 shrink-0', node.pageType === 'output' ? 'text-muted-foreground' : color)} />;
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
  /** 正停在主题首页：首页不占标签，顶上的主题名就是它，和打开中的文件同一种高亮 */
  homeActive?: boolean;
  /** 树外发起、还在后台落盘的操作（页头改标题）：和树里自己的移动 / 删除一样先按结果显示 */
  pendingOps?: readonly TreeOptimisticOp[];
  /** 手排顺序（nodes 已经按它排好）；松手后先按结果显示时，新到的行按它插进位置 */
  order?: TreeOrder;
  /** 某一层的顺序变了（拖动排序、新建、导入完、改名前）：整层名字按显示顺序交给外层记下 */
  onOrderChange?: (dir: string, names: string[]) => void;
  /** 只读（迁移前的老布局或没有 wiki 根）：不出新建、拖动、「⋯」 */
  readOnly?: boolean;
  onGoHome: () => void;
  onOpen: (node: TopicTreeNode, pin: boolean) => void;
  /** 行尾「在右侧打开」：开在另一栏，当前页面不动 */
  onOpenBeside?: (node: TopicTreeNode) => void;
  /** 拖到文件夹上（可能一次一组）；返回挪完之后的新位置，好让这几行保持选中 */
  onMove: (nodes: TopicTreeNode[], targetDir: string) => Promise<string[] | null> | void;
  /** 能不能在树里改名（不给 = 都能改） */
  canRename?: (node: TopicTreeNode) => boolean;
  onRename: (node: TopicTreeNode, name: string) => void;
  onDelete: (node: TopicTreeNode) => void;
  /** 多选后删除（已经问过用户了） */
  /** 返回 false = 有没删掉的（那几行要回来） */
  onDeleteMany?: (nodes: TopicTreeNode[]) => Promise<boolean> | void;
  onAsk: (node: TopicTreeNode) => void;
  /** 新建页面；onPlanned 在新页面进树之前报出它的 rel，好让那一行淡入 */
  onNewSummary: (dir: string, onPlanned?: (rel: string) => void) => Promise<string | null> | void;
  /** 名字已经在树里起好（重名先拦过）；返回新文件夹的 rel，失败 null */
  onNewFolder: (dir: string, name: string) => Promise<string | null>;
  onImport: (dir: string) => void;
  /** 从 Finder 拖进来的文件；不给 = 不接受拖入 */
  onDropFiles?: (files: DroppedFile[], dir: string) => void;
  /** 收起整棵树（树顶那一行右端的面板按钮；展开按钮在标签条最左边） */
  onCollapse?: () => void;
}

export function TopicFileTree({
  topicDir, wikiRoot, title, status, nodes, activeRel, homeActive = false, pendingOps, order = NO_TREE_ORDER, onOrderChange, readOnly = false,
  onGoHome, onOpen, onOpenBeside, onMove, canRename, onRename, onDelete, onDeleteMany, onAsk, onNewSummary, onNewFolder, onImport, onDropFiles, onCollapse,
}: TopicFileTreeProps) {
  const { t } = useTranslation(['topics', 'page']);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(topicDir) ?? new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** 拖动排序时插入处的横线 */
  const [insertLine, setInsertLine] = useState<{ top: number; left: number } | null>(null);
  /** 落点：点中的文件夹、点中文件所在的文件夹、点空白处 = 根目录。「+」、右键里新建的东西和导入的文件落在这里 */
  const [focusDir, setFocusDir] = useState<string>(topicDir);
  /** 新建菜单开着时用蓝框圈出的落点（和拖入同一个样子） */
  const [menuZone, setMenuZone] = useState<string | null>(null);
  /** 右键点在空白处：菜单只有新建，落在根目录 */
  const [menuBlank, setMenuBlank] = useState(false);
  /** 正在原地起名的新文件夹；withSel = 用所选新建（起名那一行和新文件夹都放在所选第一项的位置） */
  const [creating, setCreating] = useState<{ dir: string; withSel: TopicTreeNode[] | null; error?: string } | null>(null);
  /** 刚新建的那一行：垫一下浅蓝再退成白条，告诉用户它落在哪 */
  const [freshRel, setFreshRel] = useState<string | null>(null);
  const dragging = useRef<TopicTreeNode[] | null>(null);
  /** 正被拖着的那几行（原地变淡） */
  const [draggingRels, setDraggingRels] = useState<readonly string[]>([]);
  const [selection, setSelection] = useState<TreeSelection>(NO_SELECTION);
  /** 右键点中的那一行：整棵树共用一个右键菜单 */
  const [menuNode, setMenuNode] = useState<TopicTreeNode | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<TopicTreeNode[] | null>(null);
  /** 文件正从外面拖过这个窗口 */
  const [fileDragging, setFileDragging] = useState(false);
  /** 松手会落进哪个文件夹；没对准这棵树时为 null */
  const [fileOver, setFileOver] = useState<string | null>(null);
  const importItems = useTreeImportStore(s => s.items);
  const flashBookId = useTreeImportStore(s => s.flashBookId);
  const removeImport = useTreeImportStore(s => s.remove);
  const retryImport = useTreeImportStore(s => s.retry);
  const canImportDrop = !readOnly && !!onDropFiles;
  /** 还在后台落盘的移动 / 删除：树先按结果显示 */
  const [ops, setOps] = useState<Array<TreeOptimisticOp & { id: number }>>([]);
  const opSeq = useRef(0);
  const [plan, setPlan] = useState<TreeMotionPlan | null>(null);
  /** 只有这个数变了，各行才量位置、做合拢动画；平时折叠、搜索都不动 */
  const [layoutTick, setLayoutTick] = useState(0);
  const planTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 松手那一刻跟手的卡片收进文件夹 */
  const [absorb, setAbsorb] = useState<{ name: string; stack: boolean; x: number; y: number; toX: number; toY: number } | null>(null);
  useEffect(() => () => clearTimeout(planTimer.current), []);
  const treeNodes = useMemo(
    () => [...ops, ...(pendingOps ?? [])].reduce((tree, op) => applyTreeOp(topicDir, tree, op, order), mergeTreeImports(topicDir, nodes, importItems)),
    [topicDir, nodes, importItems, ops, pendingOps, order],
  );
  const nodeByRel = useMemo(() => {
    const map = new Map<string, TopicTreeNode>();
    const walk = (level: readonly TopicTreeNode[]) => {
      for (const node of level) {
        map.set(node.rel, node);
        if (node.kind === 'folder') walk(node.children);
      }
    };
    walk(treeNodes);
    return map;
  }, [treeNodes]);

  useEffect(() => {
    setExpanded(loadExpanded(topicDir) ?? new Set());
    setFocusDir(topicDir);
    setSelection(NO_SELECTION);
    setCreating(null);
  }, [topicDir]);

  // 打开了哪个文件，落点就跟到它所在的文件夹（从标签条、地图打开的也算）
  useEffect(() => {
    if (activeRel && activeRel.startsWith(`${topicDir}/`)) setFocusDir(treeParentOf(activeRel));
  }, [activeRel, topicDir]);

  useEffect(() => {
    if (!freshRel) return;
    const timer = setTimeout(() => setFreshRel(null), 1600);
    return () => clearTimeout(timer);
  }, [freshRel]);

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
    () => flattenTopicTree(searching ? filterTopicTree(treeNodes, query) : treeNodes, expanded, searching),
    [treeNodes, expanded, query, searching],
  );
  /** 多选范围按这个顺序算；占位行选不了 */
  const selectableRels = rows.filter(row => !isPending(row.node)).map(row => row.node.rel);
  const selectedNodes = () => [...selection.rels].flatMap(rel => {
    const node = nodeByRel.get(rel);
    return node && !isPending(node) ? [node] : [];
  });
  const inMultiSelection = (node: TopicTreeNode) => selection.multi && selection.rels.size > 1 && selection.rels.has(node.rel);

  const isActive = (node: TopicTreeNode) => activeRel !== null && (activeRel === node.rel || (node.kind === 'book' && node.fileRel === activeRel));

  // 没在多选时，选择跟着当前打开的文件走：这样 Cmd 点第二个时，第一个就是打开的这个
  useEffect(() => {
    setSelection(prev => {
      if (prev.multi) return prev;
      const row = rows.find(item => isActive(item.node));
      return row ? selectOne(row.node.rel) : prev;
    });
    // 只在换文件时同步，树刷新不重选
  }, [activeRel]); // eslint-disable-line react-hooks/exhaustive-deps

  const startMotion = (next: TreeMotionPlan) => {
    setPlan(next);
    setLayoutTick(tick => tick + 1);
    clearTimeout(planTimer.current);
    planTimer.current = setTimeout(() => setPlan(null), 800);
  };
  /**
   * 先把树改成结果的样子；返回的收尾在真结果进树之后调。成功时不再让各行重新量位置——
   * 位置没变时 Motion 会把还在播的动画直接跳到终点，看起来就是一顿；只有失败、行要回原处时才量
   */
  const addOp = (op: TreeOptimisticOp) => {
    const id = ++opSeq.current;
    setOps(prev => [...prev, { ...op, id }]);
    return (ok: boolean) => {
      setOps(prev => prev.filter(item => item.id !== id));
      if (!ok) setLayoutTick(tick => tick + 1);
    };
  };
  /** 正在等落盘的行（预估的新位置）：这段时间不能再拖 */
  const settlingRels = useMemo(() => new Set(ops.flatMap(op => (op.kind === 'move' ? op.moves.map(move => move.to) : []))), [ops]);

  const deleteWithMotion = (picked: TopicTreeNode[]) => {
    const inPicked = (rel: string) => picked.some(node => rel === node.rel || rel.startsWith(`${node.rel}/`));
    // 从上到下差一点点，整组最多差 60ms，读起来是一个动作
    const leaving = rows.filter(row => inPicked(row.node.rel));
    startMotion({
      kind: 'delete',
      arrivals: new Map(),
      leaveDelays: new Map(leaving.map((row, i) => [row.node.rel, Math.min(60, i * 16) / 1000])),
    });
    const settle = addOp({ kind: 'delete', rels: picked.map(node => node.rel) });
    setSelection(NO_SELECTION);
    // 等动画播完再真删：删完的刷新、重画都落在动画之后
    const wait = Math.max(0, ...leaving.map((_, i) => Math.min(60, i * 16))) + MOTION_SETTLE_MS;
    setTimeout(() => {
      void Promise.resolve(onDeleteMany?.(picked)).then(ok => settle(ok !== false), () => settle(false));
    }, wait);
  };

  const requestDeleteSelection = () => {
    const picked = topLevelNodes(selectedNodes());
    if (picked.length > 0) setConfirmDelete(picked);
  };

  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('input')) return;
    if (!readOnly) {
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setSelection(selectAll(selectableRels));
        return;
      }
      if (event.key === 'Escape' && selection.multi) {
        event.stopPropagation();
        setSelection(NO_SELECTION);
        return;
      }
      if (meta && (event.key === 'Backspace' || event.key === 'Delete') && onDeleteMany) {
        event.preventDefault();
        requestDeleteSelection();
        return;
      }
      if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        setSelection(prev => stepRange(prev, event.key === 'ArrowUp' ? -1 : 1, selectableRels));
        return;
      }
    }
    stepFile(event);
  };

  // 上下键在文件之间走（文件夹跳过），连续翻图不用回鼠标
  const stepFile = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const files = rows.filter(row => row.node.kind !== 'folder' && !isPending(row.node));
    const at = files.findIndex(row => isActive(row.node));
    const next = files[at === -1 ? 0 : at + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    onOpen(next.node, false);
  };

  const treeRef = useRef<HTMLDivElement>(null);
  const nameTip = useTreeNameTip();

  // ── 虚拟列表：挂载窗口（按行号，WINDOW_CHUNK 取整）跟着滚动和视野高度走 ──
  const [span, setSpan] = useState(() => windowAt(0, fallbackViewHeight()));
  const syncSpan = () => {
    const el = treeRef.current;
    if (!el) return;
    const next = windowAt(el.scrollTop, el.clientHeight || fallbackViewHeight());
    // 换窗口是可打断的低优先级更新：快速拖滚动条时，React 把挂新行切成小段做，不堵住滚动
    startTransition(() => setSpan(prev => (prev.start === next.start && prev.end === next.end ? prev : next)));
  };
  useLayoutEffect(() => {
    syncSpan();
    const el = treeRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncSpan);
    observer.observe(el);
    return () => observer.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 要滚到的那一行：行不一定挂着，所以记下「找哪一行」，每次提交后按下标找、改 scrollTop。
   * tries = 还等几次提交（打开的文件所在文件夹要先展开一轮才有那一行）；用完还没找到就算了，免得以后展开时突然跳过去
   */
  const reveal = useRef<{ match: (row: TopicTreeRow) => boolean; tries: number } | null>(null);
  // 走到哪一行，滚到哪一行
  useLayoutEffect(() => {
    reveal.current = activeRel ? { match: row => isActive(row.node), tries: 2 } : null;
  }, [activeRel]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (rel: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel); else next.add(rel);
      saveExpanded(topicDir, next);
      return next;
    });
  };

  const expandTo = (dir: string) => {
    if (dir !== topicDir && !dir.startsWith(`${topicDir}/`)) return;
    setExpanded(prev => {
      const next = new Set(prev);
      let changed = false;
      for (let at = dir; at && at !== topicDir; at = treeParentOf(at)) {
        if (!next.has(at)) { next.add(at); changed = true; }
      }
      if (!changed) return prev;
      saveExpanded(topicDir, next);
      return next;
    });
  };

  // 新进队列的文件所在的文件夹展开一次（拖进来的文件夹清点完会多出子文件夹）；之后用户收起就收起
  const seenImports = useRef(new Set<string>());
  useEffect(() => {
    for (const item of importItems) {
      if (seenImports.current.has(item.id)) continue;
      seenImports.current.add(item.id);
      expandTo(item.dir);
    }
  }, [importItems, topicDir]); // eslint-disable-line react-hooks/exhaustive-deps

  // 拖进来的文件本主题已有：那一行所在的文件夹打开，滚到那一行
  useEffect(() => {
    if (!flashBookId) return;
    const node = [...nodeByRel.values()].find(item => item.kind === 'book' && item.bookId === flashBookId);
    if (!node) return;
    expandTo(treeParentOf(node.rel));
    reveal.current = { match: row => row.node.rel === node.rel, tries: 2 };
  }, [flashBookId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 文件从外面拖过窗口：dragover 会一直触发，一段时间收不到就算拖走了
  useEffect(() => {
    if (!canImportDrop) return;
    let timer: ReturnType<typeof setTimeout>;
    const clear = () => { setFileDragging(false); setFileOver(null); };
    const onOver = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer || ![...event.dataTransfer.types].includes('Files')) return;
      setFileDragging(true);
      setFileOver(null); // 捕获阶段先清掉，对准树的话行上的处理会紧接着设回来（同一批更新）
      clearTimeout(timer);
      timer = setTimeout(clear, 450);
    };
    window.addEventListener('dragover', onOver, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('dragover', onOver, true);
    };
  }, [canImportDrop]);

  // 在折叠的文件夹上停一下就展开，好往里面的子文件夹放
  useEffect(() => {
    if (!fileOver || fileOver === topicDir || expanded.has(fileOver)) return;
    const timer = setTimeout(() => expandTo(fileOver), 700);
    return () => clearTimeout(timer);
  }, [fileOver, topicDir]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 拖入时对准的文件夹优先；没在拖就是新建菜单开着时的落点 */
  const zoneDir = fileOver ?? menuZone;


  const dirLabel = (dir: string) => (dir === topicDir ? t('tree.inTopicRoot') : t('tree.inFolder', { name: dir.slice(topicDir.length + 1) }));

  /** 菜单关掉时默认把焦点还给触发按钮：新建之后光标要留在起名框 / 新页面标题上，这一次不还 */
  const skipMenuFocus = useRef(false);
  const menuFinalFocus = () => {
    if (!skipMenuFocus.current) return true;
    skipMenuFocus.current = false;
    return false;
  };

  /** 新建页面：那一行淡入、下面的行顺势滑开，垫一下浅蓝；标签和光标由外层开 */
  function newPage(dir: string) {
    skipMenuFocus.current = true;
    setCreating(null);
    expandTo(dir);
    void onNewSummary(dir, rel => {
      placeNew(treeParentOf(rel), treeBaseName(rel));
      startMotion({ kind: 'create', arrivals: new Map([[rel, 0]]), leaveDelays: new Map() });
      setFreshRel(rel);
    });
  }

  /** 新建文件夹：先在落点原地出一行起名，回车才落盘 */
  function startNewFolder(dir: string, withSel: TopicTreeNode[] | null = null) {
    skipMenuFocus.current = true;
    setQuery('');
    expandTo(dir);
    setFocusDir(dir);
    // 起名那一行插进来时，下面的行顺势滑开
    startMotion({ kind: 'create', arrivals: new Map(), leaveDelays: new Map() });
    setCreating({ dir, withSel });
  }

  /** 不建了（Esc、清空、点别处时名字不行）：那一行收走，下面的行滑回来 */
  const dropCreating = () => {
    startMotion({ kind: 'create', arrivals: new Map(), leaveDelays: new Map() });
    setCreating(null);
  };

  /** 一层里的行（不受搜索影响）；文件夹不在树里时为空 */
  const levelNodes = (dir: string): TopicTreeNode[] => {
    if (dir === topicDir) return treeNodes;
    const folder = nodeByRel.get(dir);
    return folder?.kind === 'folder' ? folder.children : [];
  };

  /** 落点那一层已有的名字（不分大小写）：起名时就地查重 */
  const namesIn = (dir: string) => new Set(levelNodes(dir).map(node => treeBaseName(node.rel).toLowerCase()));

  /** 新东西记进落点那一层：默认放最后，给了 before 就插在它前面 */
  const placeNew = (dir: string, name: string, before: string | null = null) => {
    onOrderChange?.(dir, reorderTreeLevel(levelNodes(dir).filter(node => treeBaseName(node.rel) !== name), [{ rel: `${dir}/${name}`, name }], before));
  };

  // （放在 placeNew 之后：React Compiler 不认「先用后声明」的写法）
  // 导入完的文件记进落点文件夹的最后（和占位行排的位置一样），不按名字排到别处
  const placedImports = useRef(new Set<string>());
  useEffect(() => {
    if (!onOrderChange) return;
    for (const item of importItems) {
      if (item.status !== 'done' || !item.rel || placedImports.current.has(item.id)) continue;
      if (item.dir !== topicDir && !item.dir.startsWith(`${topicDir}/`)) continue;
      placedImports.current.add(item.id);
      if (treeParentOf(item.rel) !== item.dir) continue;
      placeNew(item.dir, treeBaseName(item.rel));
    }
  }, [importItems, topicDir]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 默认名：「新建文件夹」被占了就往后数「新建文件夹 2」，回车就能直接建 */
  const freeFolderName = (dir: string) => {
    const base = t('tree.newFolderName');
    const taken = namesIn(dir);
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base} ${n}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
  };

  /** 「用所选新建」：新文件夹占所选里排在最前的那一行的位置（只看落点这一层） */
  const creatingAnchor = (job: { dir: string; withSel: TopicTreeNode[] | null }): string | null => {
    if (!job.withSel?.length) return null;
    const picked = new Set(job.withSel.map(node => node.rel));
    return levelNodes(job.dir).find(node => picked.has(node.rel))?.rel ?? null;
  };

  /** 回车之后、落盘之前：失焦和卸载也会再报一次，只认第一次 */
  const creatingBusy = useRef(false);
  async function commitNewFolder(raw: string | null, viaBlur: boolean) {
    const job = creating;
    if (!job || creatingBusy.current) return;
    const name = raw?.trim() ?? '';
    if (!name) { dropCreating(); return; }
    const error = /[/\\:]/.test(name) ? t('tree.badFolderName') : namesIn(job.dir).has(name.toLowerCase()) ? t('tree.nameTaken', { name }) : null;
    if (error) {
      // 点别处离开时名字还不行：当没发生；按回车才停下来提示
      if (viaBlur) dropCreating();
      else setCreating({ ...job, error });
      return;
    }
    creatingBusy.current = true;
    // 先改界面：起名那一行换成真文件夹（同一帧），落点跟过去；磁盘在后台建，失败了这一行退掉
    const planned = `${job.dir}/${name}`;
    placeNew(job.dir, name, creatingAnchor(job));
    setCreating(null);
    startMotion({ kind: 'create', arrivals: new Map([[planned, 0]]), leaveDelays: new Map() });
    const settle = addOp({ kind: 'add', node: { kind: 'folder', rel: planned, name, children: [] } });
    setFocusDir(planned);
    expandTo(planned);
    if (!job.withSel?.length) {
      setSelection(selectOne(planned));
      setFreshRel(planned);
    }
    const rel = await onNewFolder(job.dir, name).catch(() => null);
    creatingBusy.current = false;
    settle(!!rel);
    if (!rel) { setFocusDir(job.dir); return; }
    if (job.withSel?.length) place(job.withSel.filter(node => node.rel !== rel), { dir: rel, before: null, into: true });
  }

  /** 新建菜单的前半段（「+」、文件夹行的「+」、右键共用）：一行落点说明 + 新建页面 / 文件夹 + 导入 */
  const newItems = (dir: string, Item: MenuItemLike, Separator: ComponentType, header?: ReactNode) => (
    <>
      <div className="flex items-baseline gap-2 px-2 py-1 text-meta text-muted-foreground">
        <span className="min-w-0 truncate">{dirLabel(dir)}</span>
        {header}
      </div>
      <Item className={MENU_ITEM} onClick={() => newPage(dir)}>
        <FilePlus aria-hidden="true" className="size-3" /><span className="flex-1">{t('tree.newSummary')}</span>
      </Item>
      <Item className={MENU_ITEM} onClick={() => startNewFolder(dir)}>
        <FolderPlus aria-hidden="true" className="size-3" /><span className="flex-1">{t('tree.newFolder')}</span>
      </Item>
      <Separator />
      <Item className={MENU_ITEM} onClick={() => onImport(dir)}>
        <FileUp aria-hidden="true" className="size-3" /><span className="flex-1">{t('tree.import')}</span>
      </Item>
    </>
  );

  /** 行尾「⋯」：只管这一行自己——重命名、删除（多选时只有删除） */
  const moreItems = (node: TopicTreeNode, Item: MenuItemLike, Separator: ComponentType) => {
    if (inMultiSelection(node)) {
      return <Item variant="destructive" className={MENU_ITEM} onClick={requestDeleteSelection}>{t('tree.delete')}</Item>;
    }
    return (
      <>
        {(canRename?.(node) ?? true) && (
          <>
            <Item className={MENU_ITEM} onClick={() => setRenaming(node.rel)}>{t('tree.rename')}</Item>
            <Separator />
          </>
        )}
        <Item variant="destructive" className={MENU_ITEM} onClick={() => onDelete(node)}>
          {/* 只有真删才叫「删除」：替身、或别的主题也在用的，都只是从本主题拿掉 */}
          {node.kind === 'book' && (node.reference || node.shared) ? t('tree.removeFromTopic') : t('tree.delete')}
        </Item>
      </>
    );
  };

  /** 右键：前面是新建（文件夹上 = 里面，文件上 = 旁边），后面是这一行的操作；多选时是「用所选新建文件夹」+ 删除 */
  const contextItems = (node: TopicTreeNode, Item: MenuItemLike, Separator: ComponentType) => {
    if (inMultiSelection(node)) {
      const picked = topLevelNodes(selectedNodes());
      return (
        <>
          <Item className={MENU_ITEM} onClick={() => {
            const ordered = rows.map(row => row.node).filter(item => picked.some(p => p.rel === item.rel));
            if (ordered.length) startNewFolder(treeParentOf(ordered[0].rel), ordered);
          }}>
            <FolderPlus aria-hidden="true" className="size-3" /><span className="flex-1">{t('tree.newWithSelection')}</span>
          </Item>
          <Separator />
          <Item variant="destructive" className={MENU_ITEM} onClick={requestDeleteSelection}>{t('tree.delete')}</Item>
        </>
      );
    }
    return (
      <>
        {newItems(node.kind === 'folder' ? node.rel : treeParentOf(node.rel), Item, Separator)}
        <Separator />
        {(canRename?.(node) ?? true) && (
          <Item className={MENU_ITEM} onClick={() => setRenaming(node.rel)}>{t('tree.rename')}</Item>
        )}
        {node.kind === 'page' && onOpenBeside && (
          <Item className={MENU_ITEM} onClick={() => onOpenBeside(node)}>{t('tree.openBeside')}</Item>
        )}
        {node.kind !== 'folder' && (
          <Item className={MENU_ITEM} onClick={() => onAsk(node)}>{t('tree.ask')}</Item>
        )}
        <Separator />
        <Item variant="destructive" className={MENU_ITEM} onClick={() => onDelete(node)}>
          {node.kind === 'book' && (node.reference || node.shared) ? t('tree.removeFromTopic') : t('tree.delete')}
        </Item>
      </>
    );
  };

  function dropFiles(event: DragEvent, targetDir: string) {
    const entries = [...event.dataTransfer.items].filter(item => item.kind === 'file').map(item => item.webkitGetAsEntry?.() ?? null);
    const dropped = [...event.dataTransfer.files].map((file, i): DroppedFile => ({
      path: pathForFile(file), name: file.name, size: file.size, isDir: !!entries[i]?.isDirectory,
    })).filter(file => file.path);
    setFileDragging(false);
    setFileOver(null);
    if (dropped.length === 0) return;
    expandTo(targetDir);
    // 刚放下的占位行可能排在看不见的地方，进树后滚过去
    reveal.current = { match: row => isPending(row.node) && treeParentOf(row.node.rel) === targetDir, tries: Infinity };
    onDropFiles?.(dropped, targetDir);
  }

  /** 树里全部行的先后（不管展开没展开）：一组一起拖时按它保持原来的相对顺序 */
  const treeSequence = () => new Map(flattenTopicTree(treeNodes, expanded, true).map((row, i) => [row.node.rel, i]));

  /** 一层里 rel 之后（不含）第一个不在 skip 里的行；没有就是 null（最后） */
  const nextSibling = (dir: string, rel: string | null, skip: ReadonlySet<string>): string | null => {
    const level = levelNodes(dir);
    const start = rel === null ? 0 : level.findIndex(node => node.rel === rel) + 1;
    if (rel !== null && start === 0) return null;
    return level.slice(start).find(node => !skip.has(node.rel) && !isPending(node))?.rel ?? null;
  };

  /**
   * 拖到 dir 这一层、插在 before 前面会是什么结果：落进来的行（保持原来的相对顺序）、要真挪盘的、这一层的新顺序；
   * 放不下（文件夹拖进自己里面）或位置没变返回 null
   */
  function planPlacement(picked: readonly TopicTreeNode[], dir: string, before: string | null, into: boolean) {
    if (picked.some(node => node.kind === 'folder' && (dir === node.rel || dir.startsWith(`${node.rel}/`)))) return null;
    const sequence = treeSequence();
    const ordered = [...picked]
      .filter(node => !into || treeParentOf(node.rel) !== dir)
      .sort((a, b) => (sequence.get(a.rel) ?? 0) - (sequence.get(b.rel) ?? 0));
    if (ordered.length === 0) return null;
    const leaving = new Set(ordered.map(node => node.rel));
    const anchor = before !== null && leaving.has(before) ? nextSibling(dir, before, leaving) : before;
    const moving = ordered.filter(node => treeParentOf(node.rel) !== dir);
    const moves = planTreeMoves(topicDir, treeNodes, moving, dir);
    const target = new Map(moves.map(move => [move.from, move.to]));
    const level = levelNodes(dir);
    const names = reorderTreeLevel(level, ordered.map(node => ({ rel: node.rel, name: treeBaseName(target.get(node.rel) ?? node.rel) })), anchor);
    const current = treeLevelNames(level);
    if (moving.length === 0 && names.length === current.length && names.every((name, i) => name === current[i])) return null;
    return { moving, moves, names };
  }

  /** 拖动停在某一行上：按停的高度分出落点（见文件头） */
  function spotOnRow(event: DragEvent<HTMLElement>, row: TopicTreeRow): DropSpot {
    const { node, depth, open } = row;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const h = rect.height;
    const parent = treeParentOf(node.rel);
    const lineAt = (top: number, level: number) => ({ top, left: indentOf(level) });
    // 行的位置按下标算（虚拟列表里行是绝对定位的，offsetTop 量不出它在列表里的位置）
    const top = rowTop(node.rel);
    const beforeIt: DropSpot = { dir: parent, before: node.rel, into: false, line: lineAt(top, depth) };
    const afterIt = (): DropSpot => ({ dir: parent, before: nextSibling(parent, node.rel, new Set()), into: false, line: lineAt(top + ROW_H, depth) });
    if (node.kind === 'folder') {
      // 量不出高度（测试环境）时当落在中间
      if (h > 0 && y < h / 4) return beforeIt;
      if (h > 0 && y > (h * 3) / 4) {
        // 展开着、里面有东西：下沿就是它里面第一行的上沿
        const first = open ? node.children.find(child => !isPending(child)) : undefined;
        return first ? { dir: node.rel, before: first.rel, into: false, line: lineAt(top + ROW_H, depth + 1) } : afterIt();
      }
      return { dir: node.rel, before: null, into: true, line: null };
    }
    return h > 0 && y < h / 2 ? beforeIt : afterIt();
  }

  /** 拖动经过（树里自己的行）：能放才亮落点——文件夹中间垫蓝底，插入处画横线，拖回空白处整片垫浅蓝 */
  function overSpot(event: DragEvent, spot: DropSpot) {
    const picked = dragging.current;
    if (!picked) return;
    if (spot.into && spot.dir !== topicDir && !canDropAllInto(picked, spot.dir)) return;
    if (!planPlacement(picked, spot.dir, spot.before, spot.into)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    // 文件夹中间垫蓝底；拖到空白处（放到根目录最后）整片垫浅蓝
    const highlight = spot.into || !spot.line ? spot.dir : null;
    if (dropTarget !== highlight) setDropTarget(highlight);
    if (insertLine?.top !== spot.line?.top || insertLine?.left !== spot.line?.left) setInsertLine(spot.line);
  }

  function clearDrag() {
    dragging.current = null;
    setDropTarget(null);
    setInsertLine(null);
    setDraggingRels([]);
  }

  /** 放下一组：先把落点那一层的新顺序交给外层记下，再挪盘（同一层里换位置不用挪盘）；from = 跟手卡片收进文件夹的起点 */
  function place(picked: readonly TopicTreeNode[], spot: Pick<DropSpot, 'dir' | 'before' | 'into'>, from?: { x: number; y: number }) {
    if (spot.into && spot.dir !== topicDir && !canDropAllInto(picked, spot.dir)) return;
    const plan = planPlacement(picked, spot.dir, spot.before, spot.into);
    if (!plan) return;
    onOrderChange?.(spot.dir, plan.names);
    if (plan.moving.length === 0) {
      // 只是同一层里换位置：顺序记下就生效，行滑到新位置
      startMotion({ kind: 'move', arrivals: new Map(), leaveDelays: new Map() });
      return;
    }
    moveWithMotion(plan.moving, spot.dir, from, plan.moves);
  }

  function dropAt(event: DragEvent, spot: DropSpot) {
    event.preventDefault();
    event.stopPropagation();
    const picked = dragging.current;
    clearDrag();
    if (picked) place(picked, spot, spot.into ? { x: event.clientX - 14, y: event.clientY - 14 } : undefined);
  }

  function dropOn(event: DragEvent, targetDir: string) {
    event.preventDefault();
    event.stopPropagation();
    if (canImportDrop && hasFiles(event)) { dropFiles(event, targetDir); return; }
    // 拖到空白处 = 放到主题根目录的最后
    dropAt(event, { dir: targetDir, before: null, into: false, line: null });
  }

  /** 挪进文件夹：先让树变成结果的样子再落盘（拖放和「用所选新建文件夹」共用）；from = 松手处，跟手卡片从那里收进文件夹 */
  function moveWithMotion(moving: TopicTreeNode[], targetDir: string, from?: { x: number; y: number }, planned?: TreeMove[]) {
    if (moving.length === 0) return;
    const moves = planned ?? planTreeMoves(topicDir, treeNodes, moving, targetDir);
    const arrivals = new Map(moves.map((move, i) => [move.to, 60 + Math.min(i, 6) * 30]));
    // 文件夹本来是收起的：里面原有的东西和新来的一起展开
    const targetNode = nodeByRel.get(targetDir);
    if (targetNode?.kind === 'folder' && !expanded.has(targetDir)) {
      for (const child of targetNode.children) arrivals.set(child.rel, 30);
    }
    startMotion({ kind: 'move', arrivals, leaveDelays: new Map() });
    const settle = addOp({ kind: 'move', targetDir, moves, nodes: moving });
    expandTo(targetDir);
    const predicted = moves.map(move => move.to);
    setSelection({ rels: new Set(predicted), base: new Set(predicted), anchor: predicted[0] ?? null, cursor: predicted[0] ?? null, multi: predicted.length > 1 });

    if (from) {
      const rect = treeRef.current?.querySelector(`[data-tree-rel="${CSS.escape(targetDir)}"]`)?.getBoundingClientRect();
      setAbsorb({ name: moving[0]?.name ?? '', stack: moving.length > 1, x: from.x, y: from.y, toX: rect ? rect.left + 12 : from.x, toY: rect ? rect.top + 2 : from.y });
    }

    // 等最后一行展开完再真的挪：挪完的刷新、重画都落在动画之后，不和动画抢
    const wait = Math.max(0, ...arrivals.values()) + MOTION_SETTLE_MS;
    setTimeout(() => {
      void Promise.resolve(onMove(moving, targetDir)).then(moved => {
        if (!moved?.length) { settle(false); return; }
        const rels = new Set(moved);
        setSelection({ rels, base: rels, anchor: moved[0], cursor: moved[0], multi: moved.length > 1 });
        settle(true);
      }, () => settle(false));
    }, wait);
  }

  function overTarget(event: DragEvent, targetDir: string) {
    if (canImportDrop && hasFiles(event)) {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      setFileOver(targetDir);
      return;
    }
    overSpot(event, { dir: targetDir, before: null, into: false, line: null });
  }

  /** 行上的拖动：从 Finder 拖进来的文件仍按文件夹落（文件行 = 它所在的文件夹），树里自己的行按位置落 */
  function overRow(event: DragEvent<HTMLElement>, row: TopicTreeRow, targetDir: string) {
    if (canImportDrop && hasFiles(event)) { overTarget(event, targetDir); return; }
    overSpot(event, spotOnRow(event, row));
  }

  function dropOnRow(event: DragEvent<HTMLElement>, row: TopicTreeRow, targetDir: string) {
    if (canImportDrop && hasFiles(event)) { dropOn(event, targetDir); return; }
    dropAt(event, spotOnRow(event, row));
  }

  /** 原地起名那一行插在 rows 的第几行前面、缩进几层：落点文件夹的最后；「用所选新建」时在所选第一项那里 */
  const creatingSlot = (() => {
    if (!creating) return null;
    const anchor = creatingAnchor(creating);
    if (anchor) {
      const at = rows.findIndex(row => row.node.rel === anchor);
      if (at !== -1) return { at, depth: rows[at].depth };
    }
    if (creating.dir === topicDir) return { at: rows.length, depth: 0 };
    const head = rows.findIndex(row => row.node.rel === creating.dir);
    if (head === -1) return { at: rows.length, depth: 0 };
    let at = head + 1;
    while (at < rows.length && rows[at].node.rel.startsWith(`${creating.dir}/`)) at += 1;
    return { at, depth: rows[head].depth + 1 };
  })();

  // ── 虚拟列表的几何：列表 = rows，原地起名那一行插在 creatingSlot.at 前面（见 ROW_STRIDE 那段） ──
  const creatingRef = useRef<HTMLDivElement>(null);
  const [creatingExtra, setCreatingExtra] = useState(0);
  useLayoutEffect(() => {
    const extra = creating && creatingRef.current ? Math.max(0, creatingRef.current.offsetHeight - ROW_H) : 0;
    setCreatingExtra(prev => (prev === extra ? prev : extra));
  });
  const slotAt = creatingSlot ? creatingSlot.at : -1;
  const itemCount = rows.length + (creatingSlot ? 1 : 0);
  /** rows 里第 i 行在列表里是第几项（起名那一行之后的都往后挪一位） */
  const listIndexOf = (rowIndex: number) => (creatingSlot && rowIndex >= slotAt ? rowIndex + 1 : rowIndex);
  const itemTop = (j: number) => j * ROW_STRIDE + (creatingSlot && j > slotAt ? creatingExtra : 0);
  const itemBottom = (j: number) => itemTop(j) + ROW_H + (creatingSlot && j === slotAt ? creatingExtra : 0);
  const listHeight = itemCount === 0 ? 0 : itemBottom(itemCount - 1);
  const rowIndexByRel = useMemo(() => new Map(rows.map((row, i) => [row.node.rel, i])), [rows]);
  function rowTop(rel: string) {
    const i = rowIndexByRel.get(rel);
    return i === undefined ? 0 : itemTop(listIndexOf(i));
  }

  // 要滚到的那一行进了列表：只在它不在视野里时挪 scrollTop（同 scrollIntoView 的 nearest）
  useLayoutEffect(() => {
    const target = reveal.current;
    const el = treeRef.current;
    if (!target || !el) return;
    const i = rows.findIndex(target.match);
    if (i === -1) {
      target.tries -= 1;
      if (target.tries <= 0) reveal.current = null;
      return;
    }
    reveal.current = null;
    const top = itemTop(listIndexOf(i));
    const view = el.clientHeight || fallbackViewHeight();
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + view) el.scrollTop = top + ROW_H - view;
  });

  // 蓝框框住目标文件夹这一行和它展开着的全部内容（含在里面起名的那一行）
  const zone = (() => {
    if (!zoneDir || zoneDir === topicDir) return null;
    const inZone = (rel: string) => rel === zoneDir || rel.startsWith(`${zoneDir}/`);
    let first = -1;
    let last = -1;
    rows.forEach((row, i) => {
      if (!inZone(row.node.rel)) return;
      if (first === -1) first = listIndexOf(i);
      last = listIndexOf(i);
    });
    if (creating && creatingSlot && inZone(`${creating.dir}/${CREATING_KEY}`)) {
      first = first === -1 ? slotAt : Math.min(first, slotAt);
      last = Math.max(last, slotAt);
    }
    if (first === -1) return null;
    return { top: itemTop(first), height: itemBottom(last) - itemTop(first) };
  })();

  /** 这一轮挂哪些项：窗口里的，加上不管在哪都得挂着的起名 / 改名那一行（滚走了输入框不能丢） */
  const mountedItems = (() => {
    const end = Math.min(itemCount, span.end);
    const list: number[] = [];
    for (let j = span.start; j < end; j++) list.push(j);
    const pin = (j: number) => { if (j >= 0 && (j < span.start || j >= end)) list.push(j); };
    if (creatingSlot) pin(slotAt);
    if (renaming) {
      const i = rowIndexByRel.get(renaming);
      if (i !== undefined) pin(listIndexOf(i));
    }
    return list.map(j => (creatingSlot && j === slotAt
      ? { kind: 'creating' as const, top: itemTop(j) }
      : { kind: 'row' as const, row: rows[creatingSlot && j > slotAt ? j - 1 : j], top: itemTop(j) }));
  })();

  /** 原地起名的新文件夹那一行（回车后由先挂上的真文件夹接替） */
  function renderCreating(depth: number, top: number) {
    if (!creating) return null;
    return (
      <motion.div
        key={CREATING_KEY}
        ref={creatingRef}
        style={{ position: 'absolute', top, left: 0, right: 0 }}
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0, transition: { duration: 0.22, ease: MOTION_EASE } }}
        exit={{ opacity: 0, transition: { duration: 0 } }}
      >
        <div data-tree-rel={`${creating.dir}/${CREATING_KEY}`} className="flex h-7 items-center rounded-md" style={{ paddingLeft: indentOf(depth) }}>
          <Folder aria-hidden="true" className="size-3.5 shrink-0 fill-muted text-muted-foreground" />
          <NewFolderInput
            placeholder={t('tree.newFolderName')}
            initial={freeFolderName(creating.dir)}
            invalid={!!creating.error}
            onChange={() => { if (creating.error) setCreating(prev => prev && { ...prev, error: undefined }); }}
            onDone={(name, viaBlur) => void commitNewFolder(name, viaBlur)}
          />
        </div>
        {creating.error && <p role="alert" className="pb-1 text-meta text-destructive" style={{ paddingLeft: indentOf(depth) + 20 }}>{creating.error}</p>}
      </motion.div>
    );
  }

  /** 一行（绝对定位在 top）；虚拟列表只给挂着的行调 */
  const renderRow = (row: TopicTreeRow, top: number) => {
    const { node, depth, open } = row;
    const active = isActive(node);
    const pending = node.kind === 'book' ? node.pending : undefined;
    const selected = selection.multi && selection.rels.has(node.rel);
    const justImported = node.kind === 'book' && importItems.some(item => item.status === 'done' && item.rel === node.fileRel);
    const dropping = node.kind === 'folder' && (dropTarget === node.rel || fileOver === node.rel);
    const arrival = plan ? (plan.arrivals.get(node.rel) ?? [...plan.arrivals].find(([to]) => node.rel.startsWith(`${to}/`))?.[1]) : undefined;
    const isDragging = draggingRels.some(rel => node.rel === rel || node.rel.startsWith(`${rel}/`));
    // 文件夹收起时里面还在导入，行尾转圈提醒
    const folderBusy = node.kind === 'folder' && !open && importItems.some(item => item.status !== 'failed' && item.status !== 'done' && (item.dir === node.rel || item.dir.startsWith(`${node.rel}/`)));
    const targetDir = node.kind === 'folder' ? node.rel : treeParentOf(node.rel);
    const editable = !readOnly && !pending;
    // 落点停在这个文件夹（点过它、或在它里面开着文件）：垫一层浅灰，平时也看得出新建会落在哪
    const focused = node.kind === 'folder' && focusDir === node.rel && !readOnly;
    const row_ = (
      <motion.div
        key={node.rel}
        style={{ position: 'absolute', top, left: 0, right: 0 }}
        layout="position"
        // 编排进行中（新建 / 挪动 / 删除）行数一变就重新量位置：新行真正出现的那一帧，下面的行才滑得开
        layoutDependency={plan ? `${layoutTick}:${rows.length}` : layoutTick}
        initial={arrival === undefined ? false : { opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0, transition: { duration: 0.3, ease: MOTION_EASE, delay: (arrival ?? 0) / 1000 } }}
        exit="leave"
        variants={{ leave: (current: TreeMotionPlan | null) => leaveMotion(current, node.rel) }}
        transition={{ layout: { duration: 0.3, ease: MOTION_EASE, delay: plan?.kind === 'delete' ? 0.09 : 0 } }}
      >
        <div
          role="treeitem"
          aria-selected={active || selected}
          aria-busy={pending && pending.status !== 'failed' ? true : undefined}
          data-tree-rel={node.rel}
          aria-expanded={node.kind === 'folder' ? open : undefined}
          draggable={editable}
          onDragStart={event => {
            if (settlingRels.has(node.rel)) { event.preventDefault(); return; }
            // 拖选中的行 = 整组走；拖没选中的行只拖它，选中也换成它
            const picked = inMultiSelection(node) ? topLevelNodes(selectedNodes()) : [node];
            if (!selection.rels.has(node.rel)) setSelection(selectOne(node.rel));
            dragging.current = picked;
            setDraggingRels(picked.map(item => item.rel));
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', node.rel);
            if (picked.length > 1) setStackDragImage(event, picked[0].name);
          }}
          onDragEnd={clearDrag}
          onDragOver={event => overRow(event, row, targetDir)}
          onDrop={event => dropOnRow(event, row, targetDir)}
          className={cn(
            // 高度定死 28（ROW_H）：虚拟列表按下标算位置，行高变了要同步改 ROW_H
            'group relative flex h-7 items-center rounded-md transition-[background-color,opacity] duration-150',
            // 落点文件夹：链接蓝 10% 浅底 + 蓝字（不描框）；被拖的那一行原地变淡。
            // 键盘焦点用整行浅底表示
            dropping ? 'bg-link/10' : selected ? 'bg-link/10 hover:bg-link/15' : active ? 'bg-background shadow-card' : focused ? 'bg-foreground/[0.055] hover:bg-foreground/[0.07]' : 'hover:bg-foreground/[0.045] has-[>button:focus-visible]:bg-foreground/[0.045]',
            isDragging && 'opacity-40',
            justImported && 'tree-row-fresh',
            freshRel === node.rel && 'tree-row-born',
            node.kind === 'book' && !pending && node.bookId === flashBookId && 'tree-row-flash',
            pending && 'tree-row-enter',
          )}
          style={{ paddingLeft: indentOf(depth) }}
        >
          {renaming === node.rel ? (
            <RenameInput
              initial={node.name}
              onDone={name => {
                setRenaming(null);
                if (!name || name === node.name) return;
                // 先把这一层现在的顺序记下：改名后原地换名字，不按新名字排到别处
                const dir = treeParentOf(node.rel);
                onOrderChange?.(dir, treeLevelNames(levelNodes(dir)));
                onRename(node, name);
              }}
            />
          ) : (
            <button
              type="button"
              {...(pending ? {} : nameTip.bind(node.name, node.kind === 'book' && node.reference ? t('tree.alsoIn', { topic: node.fileRel.split('/')[0] }) : undefined))}
              title={pending ? (pending.status === 'failed' ? pending.error : t(pending.status === 'queued' ? 'tree.importQueued' : 'tree.importing')) : undefined}
              onClick={(event: MouseEvent) => {
                if (pending) return;
                if (!readOnly && (event.metaKey || event.ctrlKey)) { setSelection(prev => toggleOne(prev, node.rel)); return; }
                if (!readOnly && event.shiftKey) { setSelection(prev => selectRange(prev, node.rel, selectableRels)); return; }
                setSelection(selectOne(node.rel));
                if (node.kind === 'folder') { toggle(node.rel); setFocusDir(node.rel); return; }
                setFocusDir(treeParentOf(node.rel));
                onOpen(node, false);
              }}
              onDoubleClick={event => { if (node.kind !== 'folder' && !pending && !event.metaKey && !event.ctrlKey && !event.shiftKey) onOpen(node, true); }}
              className={cn(
                'flex h-full min-w-0 flex-1 items-center gap-1.5 pr-2 text-left text-ui outline-hidden rounded-md',
                // 悬停时行尾浮出按钮（文件夹「+」「⋯」、文件「⋯」、导入中的重试 / 取消），名字截短给它们让位，不压字
                editable && (node.kind === 'folder'
                  ? 'group-hover:pr-[52px] group-has-[[data-popup-open]]:pr-[52px]'
                  : 'group-hover:pr-[30px] group-has-[[data-popup-open]]:pr-[30px]'),
                pending && pending.status !== 'importing' && pending.status !== 'scanning' && (pending.status === 'failed' ? 'group-hover:pr-[52px]' : 'group-hover:pr-[30px]'),
                dropping ? 'text-link' : pending ? 'text-muted-foreground' : active ? 'text-foreground' : 'text-fg-2',
              )}
            >
              {node.kind === 'folder' ? (
                // 停在文件夹上微微放大，松手弹回：一次性的「收到了」
                <motion.span className="flex shrink-0" animate={{ scale: dropping ? 1.15 : 1 }} transition={{ duration: 0.3, ease: STAMP_EASE }}>
                  <NodeIcon node={node} dropping={dropping} wikiRoot={wikiRoot} />
                </motion.span>
              ) : <NodeIcon node={node} dropping={dropping} wikiRoot={wikiRoot} />}
              <span data-tree-name className="min-w-0 flex-1 truncate">
                {node.name}
              </span>
              {/* 行尾标记一律靠右对齐；悬停时让位给「⋯」（同一个位置） */}
              <span className={cn('flex shrink-0 items-center gap-1.5', (editable || (pending && pending.status !== 'importing' && pending.status !== 'scanning')) && 'group-hover:invisible group-has-[[data-popup-open]]:invisible')}>
                {pending && <ImportStatus item={pending} />}
                {justImported && <Check role="img" aria-label={t('tree.imported')} className="size-3 shrink-0 text-success" />}
                {folderBusy && <LoaderCircle aria-hidden="true" className="size-3 shrink-0 animate-spin text-link" />}
                {node.kind === 'book' && node.unseen && (
                  <span role="img" aria-label={t('tree.unseen')} className="size-1.5 shrink-0 rounded-full bg-primary" />
                )}
                {node.kind === 'folder' && (
                  open
                    ? <ChevronDown aria-hidden="true" className="size-2.5 shrink-0 text-fg-4" />
                    : <ChevronRight aria-hidden="true" className="size-2.5 shrink-0 text-fg-4" />
                )}
              </span>
            </button>
          )}
          {editable && renaming !== node.rel && node.kind === 'folder' && (
            <LazyDropdown
              onOpenChange={open => {
                if (open) { setFocusDir(node.rel); setMenuZone(node.rel); } else setMenuZone(null);
              }}
              label={t('tree.newIn', { name: node.name })}
              title={t('tree.newHere')}
              className="absolute top-1/2 right-[25px] flex size-[22px] -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover:opacity-100 group-has-[[data-popup-open]]:opacity-100 hover:bg-foreground/[0.06] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:opacity-100"
              icon={<Plus aria-hidden="true" className="size-3" />}
              content={() => (
                <DropdownMenuContent side="right" align="start" sideOffset={8} finalFocus={menuFinalFocus} className="w-auto min-w-[208px] max-w-[280px]">
                  {newItems(node.rel, DropdownMenuItem, DropdownMenuSeparator)}
                </DropdownMenuContent>
              )}
            />
          )}
          {editable && renaming !== node.rel && (
            <LazyDropdown
              label={t('tree.more', { name: node.name })}
              className="absolute top-1/2 right-1 flex size-[22px] -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover:opacity-100 hover:bg-foreground/[0.06] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:opacity-100"
              icon={<Ellipsis aria-hidden="true" className="size-3" />}
              content={() => (
                <DropdownMenuContent align="end" className="w-auto min-w-[164px]">
                  {moreItems(node, DropdownMenuItem, DropdownMenuSeparator)}
                </DropdownMenuContent>
              )}
            />
          )}
          {/* 排队中可以取消，失败的可以重试 / 移除；正在导入的停不下来，不出按钮 */}
          {pending && pending.status !== 'importing' && pending.status !== 'scanning' && (
            <div className="absolute top-1/2 right-1 flex -translate-y-1/2 gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
              {pending.status === 'failed' && (
                <button type="button" aria-label={t('tree.importRetry')} title={t('tree.importRetry')} onClick={() => retryImport(pending.id)} className={PENDING_ACTION}>
                  <RefreshCw aria-hidden="true" className="size-3" />
                </button>
              )}
              <button type="button" aria-label={t(pending.status === 'failed' ? 'tree.importRemove' : 'tree.importCancel')} title={t(pending.status === 'failed' ? 'tree.importRemove' : 'tree.importCancel')} onClick={() => removeImport(pending.id)} className={PENDING_ACTION}>
                <X aria-hidden="true" className="size-3" />
              </button>
            </div>
          )}
        </div>
      </motion.div>
    );
    return row_;
  };

  return (
    // 顶上那一行贴着托盘上沿：中线与右边标签条的标签对齐
    <aside
      aria-label={t('tree.label')}
      onDragOver={event => { if (canImportDrop && hasFiles(event)) overTarget(event, topicDir); }}
      onDrop={event => { if (canImportDrop && hasFiles(event)) dropOn(event, topicDir); }}
      className={cn(
        'relative flex w-full min-w-0 shrink-0 flex-col gap-2 rounded-xl bg-hover px-1.5 pb-2.5 transition-shadow duration-150',
        fileDragging && fileOver === null && 'ring-1 ring-link/35 ring-inset',
      )}
    >
      <div className="flex h-8 items-center gap-0.5">
        <button
          type="button"
          onClick={onGoHome}
          title={t('tree.backHome')}
          aria-current={homeActive ? 'page' : undefined}
          className={cn(
            'flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
            homeActive ? 'bg-background shadow-card' : 'hover:bg-foreground/[0.05]',
          )}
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
          <DropdownMenu onOpenChange={open => setMenuZone(open ? focusDir : null)}>
            <DropdownMenuTrigger
              aria-label={t('tree.new')}
              title={t('tree.new')}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-2 outline-hidden hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-foreground/[0.07]"
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </DropdownMenuTrigger>
            {/* 往目录右边弹，不压住圈出落点的蓝框 */}
            <DropdownMenuContent side="right" align="start" sideOffset={8} finalFocus={menuFinalFocus} className="w-auto min-w-[208px] max-w-[280px]">
              {newItems(focusDir, DropdownMenuItem, DropdownMenuSeparator, focusDir !== topicDir && (
                <button
                  type="button"
                  onClick={() => { setFocusDir(topicDir); setMenuZone(topicDir); }}
                  className="ml-auto shrink-0 rounded-sm text-muted-foreground underline underline-offset-2 outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t('tree.toRoot')}
                </button>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <ContextMenu onOpenChange={open => { if (!open) { setMenuNode(null); setMenuBlank(false); setMenuZone(null); } }}>
      <ContextMenuTrigger
        className="relative flex min-h-0 flex-1 flex-col"
        onContextMenuCapture={event => {
          const rel = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-rel]')?.dataset.treeRel;
          const node = rel ? nodeByRel.get(rel) : undefined;
          // 占位行、只读树、改名框里：这个菜单不出
          if (readOnly || (node && isPending(node)) || (event.target as HTMLElement).closest('input')) {
            event.stopPropagation();
            return;
          }
          // 空白处：只有新建，落在根目录
          if (!node) {
            setSelection(NO_SELECTION);
            setFocusDir(topicDir);
            setMenuNode(null);
            setMenuBlank(true);
            setMenuZone(topicDir);
            return;
          }
          setMenuBlank(false);
          if (!selection.rels.has(node.rel)) setSelection(selectOne(node.rel));
          setMenuNode(node);
          // 右键也算点中它（照 Finder）：之后「+」按它定落点
          if (!inMultiSelection(node)) {
            const dir = node.kind === 'folder' ? node.rel : treeParentOf(node.rel);
            setFocusDir(dir);
            setMenuZone(dir);
          }
        }}
      >
      <motion.div
        ref={treeRef}
        layoutScroll
        role="tree"
        aria-label={t('tree.label')}
        aria-multiselectable={readOnly ? undefined : true}
        onKeyDown={onTreeKey}
        onClick={event => {
          if (event.target !== event.currentTarget) return;
          // 点空白处 = 落点回到根目录，整片蓝一闪告诉用户
          setSelection(NO_SELECTION);
          setFocusDir(topicDir);
          if (!readOnly) {
            setMenuZone(topicDir);
            setTimeout(() => setMenuZone(zone => (zone === topicDir ? null : zone)), 450);
          }
        }}
        onScroll={() => { nameTip.hide(); syncSpan(); }}
        onDragOver={event => overTarget(event, topicDir)}
        onDragLeave={event => { if (event.currentTarget === event.target) { setDropTarget(null); setInsertLine(null); } }}
        onDrop={event => dropOn(event, topicDir)}
        className={cn(
          'relative flex min-h-0 flex-1 flex-col overflow-y-auto rounded-lg pb-6',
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
        {/* 虚拟列表：这一层撑出整张列表的高度，挂着的行按 top 绝对定位在里面；蓝框和插入横线也画在这一层 */}
        <div className="relative shrink-0" style={{ height: listHeight }}>
        <MotionConfig reducedMotion="user">
        {/* 不用 popLayout：行本来就是绝对定位，退场的行不占位；popLayout 每退一行往 head 插一张样式表，滚动时整页重算样式 */}
        <AnimatePresence initial={false} presenceAffectsLayout={false} custom={plan}>
        {mountedItems.map(item => (item.kind === 'creating' ? renderCreating(creatingSlot?.depth ?? 0, item.top) : renderRow(item.row, item.top)))}
        </AnimatePresence>
        </MotionConfig>
        {zone && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 rounded-md border-[1.5px] border-link bg-link/5" style={{ top: zone.top, height: zone.height }} />}
        {insertLine && (
          <div data-testid="tree-insert-line" aria-hidden="true" className="pointer-events-none absolute right-1 h-0.5 -translate-y-1/2 rounded-full bg-link" style={{ top: insertLine.top, left: insertLine.left }} />
        )}
        </div>
      </motion.div>
      {zoneDir === topicDir && <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-lg border-[1.5px] border-link bg-link/5" />}
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={menuFinalFocus} className="w-auto min-w-[164px]">
        {menuNode ? contextItems(menuNode, ContextMenuItem, ContextMenuSeparator) : menuBlank && newItems(topicDir, ContextMenuItem, ContextMenuSeparator)}
      </ContextMenuContent>
      </ContextMenu>
      {fileDragging && (
        <div role="status" className="pointer-events-none absolute bottom-3.5 left-1/2 flex h-6 max-w-[220px] -translate-x-1/2 items-center rounded-full border border-border bg-background px-2.5 text-xs text-link shadow-raise">
          <span className="truncate">{fileOver ? t('tree.dropInto', { name: fileOver === topicDir ? title : treeBaseName(fileOver) }) : t('tree.dropHint')}</span>
        </div>
      )}
      {absorb && createPortal(
        <motion.div
          aria-hidden="true"
          className="pointer-events-none fixed top-0 left-0 z-50 h-10 w-[216px] origin-top-left"
          initial={{ x: absorb.x, y: absorb.y, scale: 1, opacity: 1 }}
          animate={{ x: absorb.toX, y: absorb.toY, scale: 0.7, opacity: 0 }}
          transition={{ duration: 0.15, ease: MOTION_EASE }}
          onAnimationComplete={() => setAbsorb(null)}
        >
          {absorb.stack && <div className="absolute top-2 left-2 h-7 w-[200px] rounded-md border border-border bg-background" />}
          {absorb.stack && <div className="absolute top-1 left-1 h-7 w-[200px] rounded-md border border-border bg-background" />}
          <div className="absolute top-0 left-0 h-7 w-[200px] truncate rounded-md border border-border bg-background px-2.5 text-ui leading-7 text-foreground shadow-raise">{absorb.name}</div>
        </motion.div>,
        document.body,
      )}
      <AlertDialog open={confirmDelete !== null} onOpenChange={open => { if (!open) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-sm font-semibold">{t('tree.deleteManyTitle', { n: confirmDelete?.length ?? 0 })}</AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-prose text-fg-2">
              {t(confirmDelete?.some(node => node.kind === 'folder') ? 'tree.deleteManyFolderBody' : 'tree.deleteManyBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('tree.deleteManyCancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const picked = confirmDelete ?? [];
                setConfirmDelete(null);
                deleteWithMotion(picked);
              }}
            >
              {t('tree.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {nameTip.element}
    </aside>
  );
}

/**
 * 行尾菜单（「+」「⋯」）按需挂：平时只是一个长得一样的空按钮，指针移上去、键盘聚焦或点它时才换成真的 Base UI 菜单。
 * 虚拟列表滚动时行一直在挂载 / 卸载，每行两个真菜单占了挂载成本的一半（2026-12 实测）。
 */
function LazyDropdown({ label, title, className, icon, content, onOpenChange }: {
  label: string;
  title?: string;
  className: string;
  icon: ReactNode;
  /** 菜单内容（DropdownMenuContent）：挂上真菜单时才建 */
  content: () => ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  /** pointer = 指针移上来先挂好；focus = 键盘聚焦，挂好后把焦点还给真按钮；open = 直接点的，挂上就打开 */
  const [armed, setArmed] = useState<false | 'pointer' | 'focus' | 'open'>(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (armed === 'focus') trigger.current?.focus();
    if (armed === 'open') onOpenChange?.(true);
  }, [armed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!armed) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        title={title}
        className={className}
        onPointerEnter={() => setArmed('pointer')}
        onFocus={() => setArmed('focus')}
        onClick={() => setArmed('open')}
      >
        {icon}
      </button>
    );
  }
  return (
    <DropdownMenu defaultOpen={armed === 'open'} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger ref={trigger} aria-label={label} title={title} className={className}>
        {icon}
      </DropdownMenuTrigger>
      {content()}
    </DropdownMenu>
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

/** 新建文件夹原地起名：名字先全选好直接打字；回车 / 失焦交给调用方查重，查重不过不收起；Esc 当没发生 */
function NewFolderInput({ initial, placeholder, invalid, onChange, onDone }: {
  initial: string;
  placeholder: string;
  invalid: boolean;
  onChange: () => void;
  onDone: (name: string | null, viaBlur: boolean) => void;
}) {
  const [value, setValue] = useState(initial);
  const cancelled = useRef(false);
  return (
    <input
      autoFocus
      aria-label={placeholder}
      aria-invalid={invalid || undefined}
      placeholder={placeholder}
      value={value}
      spellCheck={false}
      onChange={event => { setValue(event.target.value); onChange(); }}
      onFocus={event => event.currentTarget.select()}
      onBlur={() => { if (!cancelled.current) onDone(value, true); }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') { event.preventDefault(); onDone(value, false); }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelled.current = true; onDone(null, false); }
      }}
      className={cn(
        'mr-1.5 ml-1.5 h-[22px] min-w-0 flex-1 rounded-sm bg-background px-1.5 text-ui text-foreground outline-none placeholder:text-fg-4',
        invalid ? 'shadow-[0_0_0_1.5px_var(--color-destructive)]' : 'shadow-[0_0_0_1.5px_var(--color-link)]',
      )}
    />
  );
}
