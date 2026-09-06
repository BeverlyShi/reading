/**
 * RelationGraph — 局部关系图（问题导向知识库 · 批 3）
 *
 * 以当前页为中心的一跳邻域，图本身就是导航：点节点即跳转。
 * 不引图布局库——中心节点居中、邻居分上下两排环绕，节点交给 flex 排，只有连线需要坐标：
 * 布局落地后量一遍节点位置，画到 SVG overlay 上，容器尺寸变了（窗口拉伸、列表展开）
 * 由 ResizeObserver 重量一次。
 *
 * 方向不上图：数据层分入链/出链，画的时候合成一份邻居（同页两侧都有就留更强的关系）。
 * 关系类型分三层表达——平时看线的颜色与虚实，悬停节点浮出关系文字（正文链接不浮），点节点跳转。
 * 节点自己的完整标题走自绘 tooltip（原生 title 出得慢、样式不受控、还只出路径）。
 *
 * 问题页分两个视图（问题 / 素材），其余页面单视图不过滤；输出文档两个视图都出。
 * 输出页在图上另有身份：主色虚线边——「谁引用了我写的东西」得一眼看出来。
 *
 * 节点三档同尺寸：中心不再比邻居大一号，层级只由填充色承担（普通 / 已在右栏打开 / 当前页），
 * 类型由标题行首的文字 chip 说清楚，不再出小色点。
 *
 * 图不分视角：四类页面同一口径画完整一跳邻域，链条（原文 — 来源 — 问题 — 概念/实体）
 * 要一眼看全。链条最上游那截「书库里的真实原文」不是 wiki 页面，所以不当节点画，
 * 而是作为书名副行落在所属来源节点里（点它开整屏阅读页）。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Book, Maximize2, X } from 'lucide-react';
import {
  buildLocalGraph,
  RELATION_KIND_LABEL,
  type LocalGraph,
  type LocalGraphNode,
  type RelationKind,
} from '@/services/wiki/localGraph';
import type { WikiIndex, WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { useBookTitles, type BookTitles } from './useBookTitles';
import { BOOK_CHIP, EDGE_STYLE, GRAPH_TYPE_LABEL, OUTPUT_EDGE_STYLE, TYPE_CHIP } from './wikiVisuals';

/** 合并两侧邻居时取最强的一种关系：与 localGraph 里的强弱口径同一套 */
const KIND_RANK: Record<RelationKind, number> = {
  conflict: 0,
  parent: 1,
  depends: 2,
  related: 3,
  link: 4,
};

const CENTER_KEY = '__center__';

/** 问题页的两个视图：问题↔问题，或问题牵出的素材（来源/概念/实体）；输出两边都在 */
type GraphView = 'question' | 'material';

const VIEW_LABEL: Record<GraphView, string> = { question: '问题', material: '素材' };
const VIEW_TYPES: Record<GraphView, WikiPageType[]> = {
  // 输出两个视图都出：它不是素材、是这个问题的下游产物，「我把它写进哪几篇了」不该藏在
  // 某一个视图后面——问题页默认停在「问题」视图，只归素材侧的话用户永远看不到它。
  question: ['question', 'output'],
  material: ['source', 'concept', 'entity', 'output'],
};

interface Neighbors {
  /** 上图的邻居 */
  nodes: LocalGraphNode[];
  /** 超上限被折起来的，出「还有 N 个」 */
  hidden: LocalGraphNode[];
}

export function RelationGraph({ page, index, openRels, onOpenPage, onOpenBook, onClose }: {
  page: WikiPage;
  index: WikiIndex;
  /** 已在右侧开着预览栏的页面：这些节点与连到它们的边在图上高亮。不传＝没有多栏 */
  openRels?: Set<string>;
  onOpenPage: (rel: string) => void;
  /** 点来源节点下的原文 chip：开整屏阅读页 */
  onOpenBook: (bookId: string) => void;
  /** 图画在悬浮层里时，层的关闭入口就挂在这条标题行上；不传＝没得关 */
  onClose?: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [view, setView] = useState<GraphView>('question');
  const graph = useMemo(() => buildLocalGraph(index, page.rel), [index, page.rel]);
  const books = useBookTitles(graphBookIds(graph, page));
  const merged = useMemo(() => mergeNeighbors(graph), [graph]);
  // 问题页两个视图，其余三类页面不过滤
  const switchable = page.type === 'question';
  const shown = useMemo(
    () => (switchable ? filterByView(merged, view) : merged),
    [merged, switchable, view],
  );

  return (
    <>
      <div className="w-full">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold">局部关系图</span>
          <div className="flex items-center gap-1.5">
            {switchable && <ViewSwitch view={view} onChange={setView} />}
            <button
              onClick={() => setZoomed(true)}
              title="放大关系图"
              aria-label="放大关系图"
              className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            {onClose && (
              <button
                onClick={onClose}
                title="关闭"
                aria-label="关闭"
                className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        {isEmpty(shown) ? (
          <EmptyHint className="h-[120px]" />
        ) : (
          <GraphCanvas
            variant="compact"
            neighbors={shown}
            center={page}
            books={books}
            openRels={openRels}
            onOpenPage={onOpenPage}
            onOpenBook={onOpenBook}
          />
        )}
      </div>
      {zoomed && (
        <ZoomLayer
          neighbors={shown}
          center={page}
          books={books}
          openRels={openRels}
          view={view}
          onChangeView={setView}
          switchable={switchable}
          onClose={() => setZoomed(false)}
          onOpenPage={rel => { setZoomed(false); onOpenPage(rel); }}
          onOpenBook={bookId => { setZoomed(false); onOpenBook(bookId); }}
        />
      )}
    </>
  );
}

/** 这一屏图里出现过的书：中心页自己 + 邻居里的来源页 */
function graphBookIds(graph: LocalGraph, center: WikiPage): string[] {
  const ids: string[] = [];
  const take = (page: WikiPage) => { if (page.type === 'source' && page.bookId) ids.push(page.bookId); };
  take(center);
  for (const n of [...graph.incoming, ...graph.outgoing]) take(n.page);
  return ids;
}

/** 数据层分两侧，图上不分方向：按 rel 合成一份，同页两侧都占的留更强的那种关系 */
function mergeNeighbors(graph: LocalGraph): Neighbors {
  const dedupe = (list: LocalGraphNode[], skip?: Map<string, LocalGraphNode>) => {
    const picked = new Map<string, LocalGraphNode>();
    for (const n of list) {
      if (skip?.has(n.page.rel)) continue;
      const prev = picked.get(n.page.rel);
      if (!prev || KIND_RANK[n.kind] < KIND_RANK[prev.kind]) picked.set(n.page.rel, n);
    }
    return picked;
  };
  const visible = dedupe([...graph.incoming, ...graph.outgoing]);
  const hidden = dedupe([...graph.hiddenIn, ...graph.hiddenOut], visible);
  return {
    nodes: [...visible.values()].sort(compareNodes),
    hidden: [...hidden.values()].sort(compareNodes),
  };
}

function compareNodes(a: LocalGraphNode, b: LocalGraphNode): number {
  const ra = KIND_RANK[a.kind];
  const rb = KIND_RANK[b.kind];
  return ra !== rb ? ra - rb : a.page.title.localeCompare(b.page.title, 'zh');
}

function filterByView(neighbors: Neighbors, view: GraphView): Neighbors {
  const keep = (n: LocalGraphNode) => VIEW_TYPES[view].includes(n.page.type);
  return { nodes: neighbors.nodes.filter(keep), hidden: neighbors.hidden.filter(keep) };
}

const isEmpty = (n: Neighbors) => n.nodes.length === 0 && n.hidden.length === 0;

function EmptyHint({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center justify-center text-[12px] text-muted-foreground/70', className)}>
      暂无关联页面
    </div>
  );
}

/** 问题页头上的小分段控件：两个视图共用一份状态，放大浮层跟着切 */
function ViewSwitch({ view, onChange }: { view: GraphView; onChange: (v: GraphView) => void }) {
  return (
    <div className="inline-flex items-center rounded-lg bg-muted p-0.5">
      {(Object.keys(VIEW_LABEL) as GraphView[]).map(v => (
        <button
          key={v}
          onClick={() => onChange(v)}
          aria-pressed={view === v}
          className={cn(
            'h-5 px-2 rounded-md text-[11px] transition-colors',
            view === v ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {VIEW_LABEL[v]}
        </button>
      ))}
    </div>
  );
}

// ── 画布：中心居中 + 邻居上下环绕 ─────────────────────────────────────────

type Variant = 'compact' | 'zoom';

/** 两种尺寸只差在字号盒子，结构与交互完全同一套；中心与邻居共用同一档节点盒子 */
const VARIANT: Record<Variant, {
  wrap: string;
  row: string;
  node: string;
  /** 顶排上方留白：tooltip 往上浮，放大版外面是 overflow-auto，不留白会被裁 */
  topPad: string;
}> = {
  compact: {
    wrap: 'min-h-[300px] mt-2.5 gap-3',
    row: 'gap-1.5',
    node: 'w-[165px] h-11 px-[9px] text-[11px] rounded-lg',
    topPad: '',
  },
  zoom: {
    wrap: 'min-h-full gap-8',
    row: 'gap-3',
    node: 'w-[240px] h-14 px-3 text-[13px] rounded-lg',
    topPad: 'pt-10',
  },
};

/** 节点三档：尺寸一样，层级全靠填充色——普通 / 已在右侧开着预览栏 / 当前页 */
type NodeTone = 'normal' | 'opened' | 'center';

const TONE: Record<NodeTone, { box: string; title: string; chip: string; sub: string }> = {
  normal: {
    box: 'border border-border bg-card hover:border-primary/40 hover:bg-muted/40',
    title: 'text-foreground/80',
    chip: TYPE_CHIP.normal,
    sub: 'text-muted-foreground',
  },
  opened: {
    box: 'border border-primary bg-primary/[0.04]',
    title: 'text-[color:var(--canvas-accent-title)]',
    chip: TYPE_CHIP.opened,
    sub: 'text-muted-foreground',
  },
  center: {
    box: 'bg-primary',
    title: 'text-primary-foreground',
    chip: TYPE_CHIP.center,
    sub: 'text-primary-foreground/80',
  },
};

function GraphCanvas({ variant, neighbors, center, books, openRels, onOpenPage, onOpenBook }: {
  variant: Variant;
  neighbors: Neighbors;
  center: WikiPage;
  books: BookTitles;
  openRels?: Set<string>;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [openMore, setOpenMore] = useState(false);
  // 中心节点走同一份 hover 状态（只出标题卡），但它不参与淡化与连线高亮
  const focused = hovered === CENTER_KEY ? null : hovered;
  const { containerRef, setNodeRef, size, paths } = useEdgeLayout(neighbors.nodes, center.type === 'output');
  const style = VARIANT[variant];
  // 上下两排环绕中心：交替分配，两排数量与关系强弱都均衡
  const top = neighbors.nodes.filter((_, i) => i % 2 === 0);
  const bottom = neighbors.nodes.filter((_, i) => i % 2 === 1);

  const row = (nodes: LocalGraphNode[], side: 'top' | 'bottom') => (
    nodes.length > 0 && (
      <div className={cn(
        'relative flex flex-wrap justify-center',
        side === 'top' ? cn('items-end', style.topPad) : 'items-start',
        style.row,
      )}>
        {nodes.map(n => (
          <GraphNode
            key={n.page.rel}
            node={n}
            style={style}
            refFor={setNodeRef(n.page.rel)}
            dimmed={focused !== null && focused !== n.page.rel}
            hovered={hovered === n.page.rel}
            opened={openRels?.has(n.page.rel) ?? false}
            onHover={setHovered}
            books={books}
            onOpenPage={onOpenPage}
            onOpenBook={onOpenBook}
          />
        ))}
      </div>
    )
  );

  return (
    <div ref={containerRef} className={cn('relative flex flex-col justify-center', style.wrap)}>
      <EdgeLayer size={size} paths={paths} hovered={focused} openRels={openRels} />
      {row(top, 'top')}
      <div className="relative flex justify-center">
        {/* 当前页没有去处，标题不可点；hover 挂在盒子上（外面没有再包一层） */}
        <NodeBox
          page={center}
          style={style}
          tone="center"
          refFor={setNodeRef(CENTER_KEY)}
          books={books}
          onHover={on => setHovered(on ? CENTER_KEY : null)}
          onOpenBook={onOpenBook}
        >
          <NodeTooltip text={center.title} show={hovered === CENTER_KEY} />
        </NodeBox>
      </div>
      {row(bottom, 'bottom')}
      <MoreRow
        nodes={neighbors.hidden}
        open={openMore}
        onToggle={() => setOpenMore(v => !v)}
        onOpenPage={onOpenPage}
      />
    </div>
  );
}

function GraphNode({ node, style, refFor, dimmed, hovered, opened, onHover, books, onOpenPage, onOpenBook }: {
  node: LocalGraphNode;
  style: (typeof VARIANT)[Variant];
  refFor: (el: HTMLElement | null) => void;
  dimmed: boolean;
  hovered: boolean;
  /** 右侧开着这一页的预览栏：节点高亮，图上一眼看出手里摊着哪几页 */
  opened: boolean;
  onHover: (rel: string | null) => void;
  books: BookTitles;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  return (
    <div
      data-node={node.page.rel}
      onMouseEnter={() => onHover(node.page.rel)}
      onMouseLeave={() => onHover(null)}
      className={cn('relative transition-opacity', dimmed && 'opacity-25')}
    >
      <NodeTooltip text={node.page.title} show={hovered} />
      <NodeBox
        page={node.page}
        style={style}
        tone={opened ? 'opened' : 'normal'}
        refFor={refFor}
        books={books}
        onOpenPage={() => onOpenPage(node.page.rel)}
        onOpenBook={onOpenBook}
      />
    </div>
  );
}

/**
 * 一个节点盒子：三档同尺寸，类型写在标题行首的 chip 里，标题最多两行（短标题垂直居中）。
 * 有书的来源页在标题下带一行书名——书不是 wiki 页面，点它开整屏阅读页，所以它是盒子里
 * 另一个 button，盒子本身只能是 div（button 里不能再套 button）。
 * 连线量的是这个盒子：ref 必须落在有边框的这层，挪进内层 button 会画歪。
 */
function NodeBox({ page, style, tone, refFor, books, onHover, onOpenPage, onOpenBook, children }: {
  page: WikiPage;
  style: (typeof VARIANT)[Variant];
  tone: NodeTone;
  refFor: (el: HTMLElement | null) => void;
  books: BookTitles;
  /** 中心节点自己吃 hover：外面没有再包一层挂事件 */
  onHover?: (on: boolean) => void;
  /** 不给就是不可点（中心节点＝当前页，点了没去处） */
  onOpenPage?: () => void;
  onOpenBook: (bookId: string) => void;
  children?: ReactNode;
}) {
  const tint = TONE[tone];
  const hasBook = page.type === 'source' && !!page.bookId;
  const title = (
    <>
      <span className={cn(TYPE_CHIP.base, tint.chip, 'mr-1')}>{GRAPH_TYPE_LABEL[page.type]}</span>
      {page.title}
    </>
  );
  // 副行占掉一行的高度，标题就只剩一行；没有副行才铺开到两行
  const titleClass = cn('w-full text-left leading-[1.45]', hasBook ? 'truncate' : 'line-clamp-2');

  return (
    <div
      ref={refFor}
      onMouseEnter={onHover && (() => onHover(true))}
      onMouseLeave={onHover && (() => onHover(false))}
      className={cn(
        'relative flex flex-col justify-center overflow-hidden transition-colors',
        style.node,
        tint.box,
        tint.title,
      )}
    >
      {onOpenPage ? (
        <button onClick={onOpenPage} className={cn(titleClass, 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary')}>
          {title}
        </button>
      ) : (
        <div className={titleClass}>{title}</div>
      )}
      {hasBook && <BookChip page={page} books={books} onOpenBook={onOpenBook} className={tint.sub} />}
      {children}
    </div>
  );
}

/**
 * 悬停浮出的标题卡：节点框里的标题是截断的，完整标题在这儿给全（换行，不再截）。
 * 跟着节点的 hover 状态出没，纯展示不吃鼠标；父级须是 relative。
 */
function NodeTooltip({ text, show, side = 'top' }: {
  text: string;
  show: boolean;
  side?: 'top' | 'bottom';
}) {
  if (!show) return null;
  return (
    <span
      role="tooltip"
      data-testid="graph-tooltip"
      className={cn(
        'absolute left-1/2 z-30 -translate-x-1/2 w-max max-w-[280px] rounded-md bg-foreground px-2 py-1',
        'text-xs leading-snug text-background shadow-md pointer-events-none animate-in fade-in-0 duration-100',
        side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
      )}
    >
      {text}
    </span>
  );
}

/**
 * 来源节点里的书名副行：书库里那本真实原文。不接 SVG 连线系统——它就在所属节点盒子里。
 * 书名没查回来先出「原文」占位；书已被删掉出灰态，不给点。名字截断了，完整的走 tooltip。
 */
function BookChip({ page, books, onOpenBook, className }: {
  page: WikiPage;
  books: BookTitles;
  onOpenBook: (bookId: string) => void;
  className?: string;
}) {
  const [hovered, setHovered] = useState(false);
  if (page.type !== 'source' || !page.bookId) return null;
  const bookId = page.bookId;
  const title = books.titles.get(bookId);
  const missing = books.loaded && !title;
  const box = cn(BOOK_CHIP.base, className);

  return (
    <span
      className="relative flex min-w-0"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {missing ? (
        <span className={cn(box, BOOK_CHIP.missing)}>
          <Book className="h-3 w-3 shrink-0" />
          <span className="truncate">{BOOK_CHIP.missingLabel}</span>
        </span>
      ) : (
        <button onClick={() => onOpenBook(bookId)} className={cn(box, BOOK_CHIP.interactive)}>
          <Book className="h-3 w-3 shrink-0" />
          <span className="truncate">{title ?? BOOK_CHIP.label}</span>
        </button>
      )}
      <NodeTooltip
        text={missing ? BOOK_CHIP.missingLabel : (title ?? BOOK_CHIP.label)}
        show={hovered}
        side="bottom"
      />
    </span>
  );
}

/** 超上限那部分：图末一行，点开是纯列表（在卡内滚动，不往图里塞节点） */
function MoreRow({ nodes, open, onToggle, onOpenPage }: {
  nodes: LocalGraphNode[];
  open: boolean;
  onToggle: () => void;
  onOpenPage: (rel: string) => void;
}) {
  if (nodes.length === 0) return null;
  return (
    <div className="relative mt-1.5 mx-auto w-full max-w-[400px]">
      <button
        onClick={onToggle}
        className="w-full h-6 rounded-lg border border-dashed border-border text-[11px] text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors"
      >
        {open ? '收起' : `还有 ${nodes.length} 个 · 展开为列表`}
      </button>
      {open && (
        <div className="mt-1.5 max-h-[120px] overflow-y-auto flex flex-col items-start gap-1 rounded-lg bg-muted/40 px-2 py-1.5">
          {nodes.map(n => (
            <button
              key={n.page.rel}
              onClick={() => onOpenPage(n.page.rel)}
              title={n.page.rel}
              className="max-w-full truncate text-[11px] text-primary hover:underline"
            >
              {n.page.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── 放大版：遮罩 + 固定尺寸浮层 ───────────────────────────────────────────
// 遮罩从左导航栏的右边缘起（--nav-rail-w，停靠 Agent 再让 --agent-dock-l）：NavRail 层级在
// 上，铺满窗口只会被它压住半边标题，不如让它一直亮着、能直接点着换 tab。

function ZoomLayer({ neighbors, center, books, openRels, view, onChangeView, switchable, onClose, onOpenPage, onOpenBook }: {
  neighbors: Neighbors;
  center: WikiPage;
  books: BookTitles;
  openRels?: Set<string>;
  view: GraphView;
  onChangeView: (v: GraphView) => void;
  switchable: boolean;
  onClose: () => void;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed top-0 right-0 bottom-0 left-[calc(var(--agent-dock-l,0px)+var(--nav-rail-w,0px))] z-50 bg-black/35 flex items-center justify-center p-8"
      onClick={onClose}
    >
      {/* 尺寸固定，不随邻居多少变高：图区域自适应，撑不下就在里面滚。
          宽按百分比吃遮罩区（不是 92vw）：遮罩已让开左导航栏，按视口算会顶出去 */}
      <div
        className="w-[min(1200px,92%)] h-[min(720px,82vh)] flex flex-col rounded-xl bg-background p-6 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start gap-6">
          <div className="flex-1 min-w-0">
            <div className="text-[16px] font-bold leading-snug">局部关系图</div>
            <div className="mt-1 text-[12px] text-muted-foreground">
              以「{center.title}」为中心的一跳邻域 · {neighbors.nodes.length} 个关联页面。
              悬停节点看关系类型，点节点跳过去。
            </div>
          </div>
          {switchable && <ViewSwitch view={view} onChange={onChangeView} />}
          <button
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3.5 flex-1 min-h-0 overflow-auto px-2 py-2">
          {isEmpty(neighbors) ? (
            <EmptyHint className="h-full" />
          ) : (
            <GraphCanvas
              variant="zoom"
              neighbors={neighbors}
              center={center}
              books={books}
              openRels={openRels}
              onOpenPage={onOpenPage}
              onOpenBook={onOpenBook}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ── 连线：测量节点位置 → SVG overlay ──────────────────────────────────────

interface EdgeSpec {
  key: string;
  kind: RelationKind;
  /** 这条边的某一端是输出页：线型不看关系类型，走 OUTPUT_EDGE_STYLE */
  output: boolean;
}

interface EdgePath extends EdgeSpec {
  d: string;
  /** 弧的中点，悬停时那块关系文字贴这儿 */
  mid: { x: number; y: number };
}

function EdgeLayer({ size, paths, hovered, openRels }: {
  size: { w: number; h: number };
  paths: EdgePath[];
  hovered: string | null;
  openRels?: Set<string>;
}) {
  return (
    <>
      <svg
        width={size.w}
        height={size.h}
        className="absolute inset-0 pointer-events-none"
        aria-hidden="true"
        data-testid="relation-graph-edges"
      >
        {paths.map(p => {
          const style = p.output ? OUTPUT_EDGE_STYLE : EDGE_STYLE[p.kind];
          // 开着预览栏的那几条边改主色加粗：线型（虚实）仍按关系类型留着
          const opened = openRels?.has(p.key) ?? false;
          return (
            <path
              key={p.key}
              d={p.d}
              fill="none"
              opacity={hovered !== null && hovered !== p.key ? 0.25 : 1}
              style={{
                stroke: opened ? 'var(--primary)' : style.stroke,
                strokeWidth: opened ? 1.5 : style.width,
                strokeDasharray: style.dash,
              }}
            />
          );
        })}
      </svg>
      {/* 正文链接是默认引用关系，灰线已经说清楚了，浮字同义反复；只给语义关系浮 */}
      {paths.map(p => (hovered === p.key && p.kind !== 'link' ? (
        <span
          key={p.key}
          style={{ left: p.mid.x, top: p.mid.y }}
          className="absolute z-10 -translate-x-1/2 -translate-y-1/2 pointer-events-none rounded-md border border-border bg-card px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground shadow-sm"
        >
          {RELATION_KIND_LABEL[p.kind]}
        </span>
      ) : null))}
    </>
  );
}

/**
 * 量出每条边的两个端点。节点由 flex 排版，位置只有布局落地后才知道，所以在 layout effect 里
 * 量一遍；容器尺寸变化（窗口拉伸、列表展开顶高）由 ResizeObserver 触发重量。
 */
function useEdgeLayout(nodes: LocalGraphNode[], centerIsOutput: boolean) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [paths, setPaths] = useState<EdgePath[]>([]);
  const specs = useMemo<EdgeSpec[]>(
    () => nodes.map(n => ({
      key: n.page.rel,
      kind: n.kind,
      output: centerIsOutput || n.page.type === 'output',
    })),
    [nodes, centerIsOutput],
  );

  const setNodeRef = useCallback((key: string) => (el: HTMLElement | null) => {
    if (el) nodesRef.current.set(key, el);
    else nodesRef.current.delete(key);
  }, []);

  const measure = useCallback(() => {
    const container = containerRef.current;
    const centerEl = nodesRef.current.get(CENTER_KEY);
    if (!container || !centerEl) return;
    const box = container.getBoundingClientRect();
    const center = centerEl.getBoundingClientRect();
    setSize({ w: box.width, h: box.height });

    const next: EdgePath[] = [];
    for (const spec of specs) {
      const el = nodesRef.current.get(spec.key);
      if (!el) continue;
      next.push({ ...spec, ...radialArc(el.getBoundingClientRect(), center, box) });
    }
    setPaths(next);
  }, [specs]);

  useLayoutEffect(() => { measure(); }, [measure]);

  useEffect(() => {
    const container = containerRef.current;
    // jsdom 没有 ResizeObserver；测试环境只吃 layout effect 那一次测量
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(container);
    return () => ro.disconnect();
  }, [measure]);

  useEffect(() => {
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [measure]);

  return { containerRef, setNodeRef, size, paths };
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * 中心到邻居的单段二次贝塞尔弧：从中心朝向该节点那条边出发，接到节点朝向中心的那条边，
 * 控制点自中点向外侧偏一点——弧朝外弯，一圈线才不会在中心挤成一团。
 */
function radialArc(rect: DOMRect, center: DOMRect, box: DOMRect): { d: string; mid: { x: number; y: number } } {
  const above = rect.top + rect.height / 2 < center.top + center.height / 2;
  const x0 = center.left + center.width / 2 - box.left;
  const y0 = (above ? center.top : center.bottom) - box.top;
  const x1 = rect.left + rect.width / 2 - box.left;
  const y1 = (above ? rect.bottom : rect.top) - box.top;

  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const bow = Math.min(len * 0.18, 44) * (dx >= 0 ? 1 : -1);
  const qx = (x0 + x1) / 2 + (-dy / len) * bow;
  const qy = (y0 + y1) / 2 + (dx / len) * bow;
  // 二次贝塞尔 t=0.5 的点
  const mid = { x: round((x0 + 2 * qx + x1) / 4), y: round((y0 + 2 * qy + y1) / 4) };

  return {
    d: `M${round(x0)},${round(y0)} Q${round(qx)},${round(qy)} ${round(x1)},${round(y1)}`,
    mid,
  };
}
