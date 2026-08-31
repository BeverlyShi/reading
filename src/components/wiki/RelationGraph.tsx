/**
 * RelationGraph — 局部关系图（问题导向知识库 · 批 3）
 *
 * 以当前页为中心的一跳邻域，图本身就是导航：点节点即跳转。
 * 不引图布局库——分区是固定的（紧凑版上中下三层、放大版左中右三列），
 * 节点交给 flex 排，只有连线需要坐标：布局落地后量一遍节点位置，画到 SVG overlay 上，
 * 容器尺寸变了（窗口拉伸、列表展开）由 ResizeObserver 重量一次。
 *
 * 边不画箭头——方向由分区表达（入链在上/左，出链在下/右）。
 *
 * 图不分视角：四类页面同一口径画完整一跳邻域，链条（原文 — 来源 — 问题 — 概念/实体）
 * 要一眼看全。链条最上游那截「书库里的真实原文」不是 wiki 页面，所以不当节点画，
 * 而是作为随行 chip 贴在所属来源节点下方（点它开整屏阅读页）。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Book, Maximize2, X } from 'lucide-react';
import {
  buildLocalGraph,
  RELATION_KIND_LABEL,
  RELATION_KINDS,
  type LocalGraph,
  type LocalGraphNode,
  type RelationKind,
} from '@/services/wiki/localGraph';
import type { WikiIndex, WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { useBookTitles, type BookTitles } from './useBookTitles';
import { BOOK_CHIP, TYPE_META } from './wikiVisuals';

/** 五种线型：色值取画布同一套中性灰蓝，冲突用功能色 danger */
const EDGE_STYLE: Record<RelationKind, { stroke: string; width: number; dash?: string }> = {
  parent: { stroke: 'var(--canvas-sum)', width: 2 },
  related: { stroke: 'var(--canvas-edge)', width: 1 },
  depends: { stroke: 'var(--canvas-edge)', width: 1, dash: '5 4' },
  conflict: { stroke: 'var(--danger)', width: 1.5 },
  link: { stroke: 'var(--canvas-handle)', width: 1 },
};

const CENTER_KEY = '__center__';
const TYPE_ORDER: WikiPageType[] = ['question', 'source', 'concept', 'entity'];

const nodeKey = (side: 'in' | 'out', rel: string) => `${side}:${rel}`;

export function RelationGraph({ page, index, onOpenPage, onOpenBook }: {
  page: WikiPage;
  index: WikiIndex;
  onOpenPage: (rel: string) => void;
  /** 点来源节点下的原文 chip：开整屏阅读页 */
  onOpenBook: (bookId: string) => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const graph = useMemo(() => buildLocalGraph(index, page.rel), [index, page.rel]);
  const books = useBookTitles(graphBookIds(graph, page));
  const empty = graph.incoming.length === 0 && graph.outgoing.length === 0;

  return (
    <>
      <div className="w-full max-w-[400px] rounded-xl border border-border bg-card p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold">局部关系图</span>
          <button
            onClick={() => setZoomed(true)}
            title="放大关系图"
            aria-label="放大关系图"
            className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
        {empty ? (
          <div className="h-[120px] flex items-center justify-center text-[12px] text-muted-foreground/70">
            暂无关联页面
          </div>
        ) : (
          <CompactCanvas graph={graph} center={page} books={books} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
        )}
      </div>
      {zoomed && (
        <ZoomLayer
          graph={graph}
          center={page}
          books={books}
          onClose={() => setZoomed(false)}
          onOpenPage={rel => { setZoomed(false); onOpenPage(rel); }}
          onOpenBook={bookId => { setZoomed(false); onOpenBook(bookId); }}
        />
      )}
    </>
  );
}

/** 这一屏图里出现过的书：中心页自己 + 两侧的来源邻居 */
function graphBookIds(graph: LocalGraph, center: WikiPage): string[] {
  const ids: string[] = [];
  const take = (page: WikiPage) => { if (page.type === 'source' && page.bookId) ids.push(page.bookId); };
  take(center);
  for (const n of [...graph.incoming, ...graph.outgoing]) take(n.page);
  return ids;
}

// ── 紧凑版：上中下三层 ────────────────────────────────────────────────────

function CompactCanvas({ graph, center, books, onOpenPage, onOpenBook }: {
  graph: LocalGraph;
  center: WikiPage;
  books: BookTitles;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const [openSide, setOpenSide] = useState<'in' | 'out' | null>(null);
  const specs = useMemo(() => edgeSpecs(graph), [graph]);
  const { containerRef, setNodeRef, size, paths } = useEdgeLayout(specs, 'vertical');
  const centerType = TYPE_META[center.type];

  return (
    <div ref={containerRef} className="relative mt-2.5 min-h-[300px] flex flex-col justify-center gap-3">
      <EdgeLayer size={size} paths={paths} />
      {graph.incoming.length > 0 && (
        <div className="relative">
          <div className="text-[10px] text-muted-foreground/70 mb-1">入链</div>
          <div className="flex flex-wrap justify-center gap-1.5">
            {graph.incoming.map(n => (
              <GraphNode
                key={n.page.rel}
                node={n}
                refFor={setNodeRef(nodeKey('in', n.page.rel))}
                books={books}
                onOpenPage={onOpenPage}
                onOpenBook={onOpenBook}
              />
            ))}
          </div>
          <MoreRow
            nodes={graph.hiddenIn}
            open={openSide === 'in'}
            onToggle={() => setOpenSide(s => (s === 'in' ? null : 'in'))}
            onOpenPage={onOpenPage}
          />
        </div>
      )}
      <div className="relative flex justify-center">
        <div className="flex flex-col items-center gap-1">
          <div
            ref={setNodeRef(CENTER_KEY)}
            title={center.rel}
            className="w-[180px] h-9 px-2.5 flex items-center gap-1.5 rounded-lg border-[1.5px] border-border bg-card text-[11px] font-semibold shadow-sm"
          >
            <span className={`w-1.5 h-1.5 rounded-[2px] shrink-0 ${centerType.dot}`} />
            <span className="flex-1 min-w-0 truncate text-left">{center.title}</span>
          </div>
          <BookChip page={center} books={books} onOpenBook={onOpenBook} />
        </div>
      </div>
      {graph.outgoing.length > 0 && (
        <div className="relative">
          <div className="text-[10px] text-muted-foreground/70 mb-1">出链</div>
          <div className="flex flex-wrap justify-center gap-1.5">
            {graph.outgoing.map(n => (
              <GraphNode
                key={n.page.rel}
                node={n}
                refFor={setNodeRef(nodeKey('out', n.page.rel))}
                books={books}
                onOpenPage={onOpenPage}
                onOpenBook={onOpenBook}
              />
            ))}
          </div>
          <MoreRow
            nodes={graph.hiddenOut}
            open={openSide === 'out'}
            onToggle={() => setOpenSide(s => (s === 'out' ? null : 'out'))}
            onOpenPage={onOpenPage}
          />
        </div>
      )}
    </div>
  );
}

function GraphNode({ node, refFor, books, onOpenPage, onOpenBook }: {
  node: LocalGraphNode;
  refFor: (el: HTMLElement | null) => void;
  books: BookTitles;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const type = TYPE_META[node.page.type];
  return (
    // chip 是节点的兄弟不是子元素：button 里不能再套 button（HTML 非法，点 chip 也会点到节点）
    <div className="flex flex-col items-center gap-1">
      <button
        ref={refFor}
        onClick={() => onOpenPage(node.page.rel)}
        title={`${node.page.title} · ${RELATION_KIND_LABEL[node.kind]}`}
        className="relative w-[110px] h-7 px-2 flex items-center gap-1.5 rounded-lg border border-border bg-card text-[11px] text-foreground/80 hover:border-primary/40 hover:bg-muted/40 transition-colors"
      >
        <span className={`w-1.5 h-1.5 rounded-[2px] shrink-0 ${type.dot}`} />
        <span className="flex-1 min-w-0 truncate text-left">{node.page.title}</span>
      </button>
      <BookChip page={node.page} books={books} onOpenBook={onOpenBook} />
    </div>
  );
}

/**
 * 来源节点的随行标注：书库里那本真实原文。不接 SVG 连线系统——它贴着所属节点，
 * 视觉成组就够了。书名没查回来先出「原文」占位；书已被删掉出灰态，不给点。
 */
function BookChip({ page, books, onOpenBook, size = 'sm' }: {
  page: WikiPage;
  books: BookTitles;
  onOpenBook: (bookId: string) => void;
  size?: 'sm' | 'md';
}) {
  if (page.type !== 'source' || !page.bookId) return null;
  const bookId = page.bookId;
  const title = books.titles.get(bookId);
  const missing = books.loaded && !title;
  const box = cn(BOOK_CHIP.base, size === 'sm' ? 'h-4 max-w-[110px] text-[9.5px]' : 'h-5 max-w-[300px] text-[11px]');
  const icon = size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3';

  if (missing) {
    return (
      <span className={cn(box, BOOK_CHIP.missing)}>
        <Book className={`shrink-0 ${icon}`} />
        <span className="truncate">{BOOK_CHIP.missingLabel}</span>
      </span>
    );
  }
  return (
    <button
      onClick={() => onOpenBook(bookId)}
      title={`打开原文：${title ?? BOOK_CHIP.label}`}
      className={cn(box, BOOK_CHIP.interactive)}
    >
      <Book className={`shrink-0 ${icon}`} />
      <span className="truncate">{title ?? BOOK_CHIP.label}</span>
    </button>
  );
}

/** 超上限那部分：区末一行，点开是纯列表（在卡内滚动，不往图里塞节点） */
function MoreRow({ nodes, open, onToggle, onOpenPage }: {
  nodes: LocalGraphNode[];
  open: boolean;
  onToggle: () => void;
  onOpenPage: (rel: string) => void;
}) {
  if (nodes.length === 0) return null;
  return (
    <div className="relative mt-1.5">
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

// ── 放大版：全屏遮罩 + 左中右三列 ─────────────────────────────────────────

function ZoomLayer({ graph, center, books, onClose, onOpenPage, onOpenBook }: {
  graph: LocalGraph;
  center: WikiPage;
  books: BookTitles;
  onClose: () => void;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const specs = useMemo(() => edgeSpecs(graph), [graph]);
  const { containerRef, setNodeRef, size, paths } = useEdgeLayout(specs, 'horizontal');
  const centerType = TYPE_META[center.type];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 bg-black/35 flex items-start justify-center p-8 overflow-y-auto" onClick={onClose}>
      <div
        className="w-full max-w-[1200px] rounded-xl bg-background p-6 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start gap-6">
          <div className="flex-1 min-w-0">
            <div className="text-[16px] font-bold leading-snug">局部关系图</div>
            <div className="mt-1 text-[12px] text-muted-foreground">
              以「{center.title}」为中心的一跳邻域 · {graph.incoming.length} 个入链 · {graph.outgoing.length} 个出链。不画箭头——入链在左、出链在右。
            </div>
          </div>
          <button
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          ref={containerRef}
          className="relative mt-3.5 rounded-xl border border-border bg-card px-5 py-5 grid grid-cols-[300px_minmax(0,1fr)_300px] gap-x-8"
        >
          <EdgeLayer size={size} paths={paths} />
          <div className="relative text-[11px] font-semibold text-muted-foreground/70">入链</div>
          <div />
          <div className="relative text-right text-[11px] font-semibold text-muted-foreground/70">出链</div>

          <div className="flex flex-col justify-center gap-2.5 pt-2">
            {graph.incoming.map(n => (
              <ZoomNode
                key={n.page.rel}
                node={n}
                refFor={setNodeRef(nodeKey('in', n.page.rel))}
                books={books}
                onOpenPage={onOpenPage}
                onOpenBook={onOpenBook}
              />
            ))}
            <HiddenHint count={graph.hiddenIn.length} />
          </div>
          <div className="relative flex items-center justify-center">
            <div className="flex flex-col items-center gap-1.5">
              <div
                ref={setNodeRef(CENTER_KEY)}
                title={center.rel}
                className="w-[300px] min-h-[60px] px-4 py-2 flex items-center gap-2.5 rounded-[10px] border-[1.5px] border-border bg-card text-[14px] font-semibold shadow-sm"
              >
                <span className={`w-2 h-2 rounded-[2px] shrink-0 ${centerType.dot}`} />
                <span className="flex-1 min-w-0 break-words text-left">{center.title}</span>
              </div>
              <BookChip page={center} books={books} onOpenBook={onOpenBook} size="md" />
            </div>
          </div>
          <div className="flex flex-col justify-center gap-2.5 pt-2">
            {graph.outgoing.map(n => (
              <ZoomNode
                key={n.page.rel}
                node={n}
                refFor={setNodeRef(nodeKey('out', n.page.rel))}
                books={books}
                onOpenPage={onOpenPage}
                onOpenBook={onOpenBook}
              />
            ))}
            <HiddenHint count={graph.hiddenOut.length} />
          </div>
        </div>

        <Legend />
      </div>
    </div>
  );
}

function ZoomNode({ node, refFor, books, onOpenPage, onOpenBook }: {
  node: LocalGraphNode;
  refFor: (el: HTMLElement | null) => void;
  books: BookTitles;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const type = TYPE_META[node.page.type];
  return (
    <div className="flex flex-col items-start gap-1.5">
      <button
        ref={refFor}
        onClick={() => onOpenPage(node.page.rel)}
        title={`${node.page.rel} · ${RELATION_KIND_LABEL[node.kind]}`}
        className="relative w-[300px] h-11 px-3 flex items-center gap-2.5 rounded-[9px] border border-border bg-card text-[12.5px] text-foreground/80 hover:border-primary/40 hover:bg-muted/40 transition-colors"
      >
        <span className={`w-2 h-2 rounded-[2px] shrink-0 ${type.dot}`} />
        <span className="flex-1 min-w-0 truncate text-left">{node.page.title}</span>
      </button>
      <BookChip page={node.page} books={books} onOpenBook={onOpenBook} size="md" />
    </div>
  );
}

function HiddenHint({ count }: { count: number }) {
  if (count === 0) return null;
  return <div className="relative text-center text-[11px] text-muted-foreground/70">还有 {count} 个未显示</div>;
}

function Legend() {
  return (
    <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-muted-foreground">
      <span className="text-[11px] font-semibold text-muted-foreground/70">节点</span>
      {TYPE_ORDER.map(type => (
        <span key={type} className="inline-flex items-center gap-1.5">
          <span className={`w-2 h-2 rounded-[2px] ${TYPE_META[type].dot}`} />
          {TYPE_META[type].label}
        </span>
      ))}
      {/* 书不是 wiki 页面，图上以来源节点的随行 chip 出现 */}
      <span className="inline-flex items-center gap-1.5">
        <Book className="h-3 w-3" />
        {BOOK_CHIP.label}
      </span>
      <span className="w-px h-4 bg-border" />
      <span className="text-[11px] font-semibold text-muted-foreground/70">关系</span>
      {RELATION_KINDS.map(kind => {
        const style = EDGE_STYLE[kind];
        return (
          <span key={kind} className="inline-flex items-center gap-1.5">
            <svg width="22" height="6" aria-hidden="true">
              <line
                x1="0" y1="3" x2="22" y2="3"
                style={{ stroke: style.stroke, strokeWidth: style.width, strokeDasharray: style.dash }}
              />
            </svg>
            {RELATION_KIND_LABEL[kind]}
          </span>
        );
      })}
    </div>
  );
}

// ── 连线：测量节点位置 → SVG overlay ──────────────────────────────────────

interface EdgeSpec {
  key: string;
  kind: RelationKind;
  side: 'in' | 'out';
}

interface EdgePath {
  key: string;
  kind: RelationKind;
  d: string;
}

function edgeSpecs(graph: LocalGraph): EdgeSpec[] {
  return [
    ...graph.incoming.map(n => ({ key: nodeKey('in', n.page.rel), kind: n.kind, side: 'in' as const })),
    ...graph.outgoing.map(n => ({ key: nodeKey('out', n.page.rel), kind: n.kind, side: 'out' as const })),
  ];
}

function EdgeLayer({ size, paths }: { size: { w: number; h: number }; paths: EdgePath[] }) {
  return (
    <svg
      width={size.w}
      height={size.h}
      className="absolute inset-0 pointer-events-none"
      aria-hidden="true"
      data-testid="relation-graph-edges"
    >
      {paths.map(p => {
        const style = EDGE_STYLE[p.kind];
        return (
          <path
            key={p.key}
            d={p.d}
            fill="none"
            style={{ stroke: style.stroke, strokeWidth: style.width, strokeDasharray: style.dash }}
          />
        );
      })}
    </svg>
  );
}

/**
 * 量出每条边的两个端点。节点由 flex 排版，位置只有布局落地后才知道，所以在 layout effect 里
 * 量一遍；容器尺寸变化（窗口拉伸、列表展开顶高）由 ResizeObserver 触发重量。
 */
function useEdgeLayout(specs: EdgeSpec[], orientation: 'vertical' | 'horizontal') {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [paths, setPaths] = useState<EdgePath[]>([]);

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
      const rect = el.getBoundingClientRect();
      next.push({
        key: spec.key,
        kind: spec.kind,
        d: orientation === 'vertical'
          ? verticalPath(rect, center, box, spec.side)
          : horizontalPath(rect, center, box, spec.side),
      });
    }
    setPaths(next);
  }, [specs, orientation]);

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

/** 紧凑版：入链从节点底边接到中心顶边，出链反过来 */
function verticalPath(rect: DOMRect, center: DOMRect, box: DOMRect, side: 'in' | 'out'): string {
  const nx = round(rect.left + rect.width / 2 - box.left);
  const cx = round(center.left + center.width / 2 - box.left);
  const ny = round((side === 'in' ? rect.bottom : rect.top) - box.top);
  const cy = round((side === 'in' ? center.top : center.bottom) - box.top);
  const [x0, y0, x1, y1] = side === 'in' ? [nx, ny, cx, cy] : [cx, cy, nx, ny];
  return `M${x0},${y0} C${x0},${y0 + 18} ${x1},${y1 - 18} ${x1},${y1}`;
}

/** 放大版：入链从左列节点右边接到中心左边，出链从中心右边接到右列节点左边 */
function horizontalPath(rect: DOMRect, center: DOMRect, box: DOMRect, side: 'in' | 'out'): string {
  const nx = round((side === 'in' ? rect.right : rect.left) - box.left);
  const ny = round(rect.top + rect.height / 2 - box.top);
  const cx = round((side === 'in' ? center.left : center.right) - box.left);
  const cy = round(center.top + center.height / 2 - box.top);
  const [x0, y0, x1, y1] = side === 'in' ? [nx, ny, cx, cy] : [cx, cy, nx, ny];
  return `M${x0},${y0} C${x0 + 88},${y0} ${x1 - 88},${y1} ${x1},${y1}`;
}
