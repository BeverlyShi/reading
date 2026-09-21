import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Search, X } from 'lucide-react';
import { describeMapEdge, unconnectedPageIds } from '@/services/wiki/relationMap';
import type { GraphPoint, GraphPositions, RelationMap, RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { readFile } from '@/services/wiki/wikiService';
import { findBlockText } from '@/services/wiki/blockIds';
import { GraphNodeGlyph, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from './GraphNodeGlyph';
import { TYPE_META } from './wikiVisuals';
import { useKnowledgeMapLayout } from './useKnowledgeMapLayout';

const TYPES: RelationMapNodeType[] = ['question', 'source', 'excerpt', 'concept', 'entity', 'output', 'book'];
const typeLabel = (type: RelationMapNodeType) => type === 'book' ? '书' : TYPE_META[type].label;
type View = { x: number; y: number; scale: number };

function knowledgeNeighborhood(graph: RelationMap, centerId: string): Set<string> {
  const result = new Set([centerId]);
  for (const edge of graph.edges) {
    if (edge.source === centerId) result.add(edge.target);
    if (edge.target === centerId) result.add(edge.source);
  }
  for (const edge of graph.edges) {
    for (const relation of edge.relations) {
      if (relation.kind === 'book' && result.has(relation.source)) result.add(relation.target);
    }
  }
  return result;
}

export function fitKnowledgeView(positions: GraphPositions, visible: Set<string>, width: number, height: number, center?: GraphPoint): View | null {
  const points = [...visible].map(id => positions[id]).filter(Boolean);
  if (!points.length || width <= 48 || height <= 48) return null;
  const left = Math.min(...points.map(p => p.x)) - GRAPH_NODE_WIDTH / 2;
  const right = Math.max(...points.map(p => p.x)) + GRAPH_NODE_WIDTH / 2;
  const top = Math.min(...points.map(p => p.y)) - GRAPH_NODE_HEIGHT / 2;
  const bottom = Math.max(...points.map(p => p.y)) + GRAPH_NODE_HEIGHT / 2;
  const x = center?.x ?? (left + right) / 2, y = center?.y ?? (top + bottom) / 2;
  const scale = Math.min(1, (width - 48) / (2 * Math.max(x - left, right - x)), (height - 48) / (2 * Math.max(y - top, bottom - y)));
  return { scale, x: width / 2 - x * scale, y: height / 2 - y * scale };
}

export function visibleKnowledgeNodes(graph: RelationMap, types: Set<RelationMapNodeType>, onlyUnconnected: boolean): Set<string> {
  const allowed = onlyUnconnected ? unconnectedPageIds(graph) : new Set(graph.nodes.map(n => n.id));
  if (onlyUnconnected) {
    for (const edge of graph.edges) {
      for (const relation of edge.relations) {
        if (relation.kind === 'book' && allowed.has(relation.source)) allowed.add(relation.target);
      }
    }
  }
  return new Set(graph.nodes.filter(n => types.has(n.type) && allowed.has(n.id)).map(n => n.id));
}

export type OutputMapContext = {
  citedRels: Set<string>;
  citedBlocks: Map<string, string[]>;
  onCite: (page: WikiPage) => void;
  onBrowse: () => void;
};

function useOutputQuote(root: string, page: WikiPage | undefined, blockId: string | undefined): string | null {
  const rel = page?.rel;
  const stamp = page?.mtimeMs ?? 0;
  const key = JSON.stringify([root, rel, blockId, stamp]);
  const [quote, setQuote] = useState<{ key: string; text: string | null } | null>(null);
  useEffect(() => {
    if (!rel || !blockId) return;
    let alive = true;
    void readFile(root, rel)
      .then(markdown => { if (alive) setQuote({ key, text: findBlockText(markdown, blockId) }); })
      .catch(() => {});
    return () => { alive = false; };
  }, [root, rel, blockId, stamp, key]);
  return quote?.key === key ? quote.text : null;
}

export interface KnowledgeMapProps {
  root: string;
  graph: RelationMap;
  /**
   * 以哪个节点为中心（初始聚焦、「回到本页」）。不传 = 整库地图：不聚焦任何节点、铺开显示全部；
   * 与 embedded 同用时就地填满容器，并带上搜索与类型筛选（主题首页的「地图」视图）。
   */
  centerId?: string;
  openRels?: Set<string>;
  canPrune: boolean;
  loading?: boolean;
  error?: string | null;
  embedded?: boolean;
  container?: HTMLElement | null;
  onExpand?: () => void;
  homeRequest?: number;
  output?: OutputMapContext;
  onClose: () => void;
  onOpenPage: (rel: string) => void;
  onOpenBook: (id: string) => void;
  /** 展示层范围；布局和坐标仍由完整 graph 计算，避免范围切换破坏全局位置。 */
  scope?: Set<string>;
}

export function KnowledgeMap({ root, graph, centerId, openRels, canPrune, loading = false, error, embedded = false, container, onExpand, homeRequest, output, onClose, onOpenPage, onOpenBook, scope }: KnowledgeMapProps) {
  const outputEmpty = !!output && output.citedRels.size === 0;
  /** 挂在某一页边上的局部小图；整库嵌入（无中心）虽然也不开浮层，但按完整地图的版式排 */
  const compact = embedded && !!centerId;
  const layout = useKnowledgeMapLayout(root, graph, canPrune, loading || outputEmpty);
  const maskId = `knowledge-map-${useId().replace(/:/g, '')}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const restoreEmbeddedFocus = useRef(false);
  const [size, setSize] = useState({ width: 800, height: 480 });
  const sizeRef = useRef(size);
  const [focusId, setFocusId] = useState<string | null>(centerId ?? null);
  const focusContext = useRef({ root, centerId });
  const [locateId, setLocateId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [types, setTypes] = useState(() => new Set(TYPES));
  const [onlyUnconnected, setOnlyUnconnected] = useState(false);
  const [fitRequested, setFitRequested] = useState(!centerId);
  /** 整库嵌入：用户动手（拖动、缩放、聚焦、定位、搜索）之前，画布尺寸变了就重新铺开全部 */
  const autoFit = useRef(!centerId);
  const fittedSize = useRef<{ width: number; height: number } | null>(null);
  const [relationId, setRelationId] = useState<string | null>(centerId ?? null);
  const [query, setQuery] = useState('');
  const [candidatesOpen, setCandidatesOpen] = useState(false);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const viewRef = useRef(view);
  const pointers = useRef(new Map<number, GraphPoint>());
  const drag = useRef<{ nodeId?: string; moved: boolean; start: GraphPoint; nodeStart?: GraphPoint } | null>(null);
  const suppressClickUntil = useRef(0);
  const nodes = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph]);
  const unconnected = useMemo(() => unconnectedPageIds(graph), [graph]);
  const visible = useMemo(() => {
    const all = visibleKnowledgeNodes(graph, types, onlyUnconnected);
    return scope ? new Set([...all].filter(id => scope.has(id))) : all;
  }, [graph, scope, types, onlyUnconnected]);
  const focused = focusId && visible.has(focusId) ? nodes.get(focusId) : undefined;
  const citablePage = focusContext.current.root === root && focusContext.current.centerId === centerId && focused?.id !== centerId && focused?.type !== 'book' ? focused?.page : undefined;
  const cited = !!citablePage && !!output?.citedRels.has(citablePage.rel);
  const quote = useOutputQuote(root, cited ? citablePage : undefined, cited ? output?.citedBlocks.get(citablePage!.rel)?.[0] : undefined);
  const hovered = hoverId && visible.has(hoverId) ? nodes.get(hoverId) : undefined;
  const candidates = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? graph.nodes.filter(n => scope?.has(n.id) !== false && n.title.toLocaleLowerCase().includes(term)) : [];
  }, [graph, query, scope]);
  const highlights = useMemo(() => {
    const id = hoverId ?? focused?.id;
    if (!id) return null;
    const result = new Set([id]);
    for (const edge of graph.edges) {
      if (edge.source === id) result.add(edge.target);
      if (edge.target === id) result.add(edge.source);
    }
    return result;
  }, [graph, hoverId, focused?.id]);
  const visiblePages = graph.nodes.filter(n => n.type !== 'book' && visible.has(n.id)).length;

  const updateView = (next: View) => { viewRef.current = next; setView(next); };
  const markInteracted = () => { autoFit.current = false; };
  const measureViewport = useCallback(() => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect?.width && rect.height && (rect.width !== sizeRef.current.width || rect.height !== sizeRef.current.height)) {
      const next = { width: rect.width, height: rect.height };
      const current = viewRef.current;
      const shifted = { ...current, x: current.x + (next.width - sizeRef.current.width) / 2, y: current.y + (next.height - sizeRef.current.height) / 2 };
      sizeRef.current = next;
      viewRef.current = shifted;
      setView(shifted);
      setSize(next);
    }
    return sizeRef.current;
  }, []);
  const locate = (node: RelationMapNode) => {
    markInteracted();
    setTypes(current => new Set([...current, node.type]));
    setOnlyUnconnected(false);
    setFocusId(node.id);
    setLocateId(node.id);
    setCandidatesOpen(false);
  };
  const open = (node: RelationMapNode) => {
    if (!node.available || performance.now() < suppressClickUntil.current) return;
    restoreEmbeddedFocus.current = false;
    if (node.type === 'book' && node.bookId) onOpenBook(node.bookId);
    else if (node.page) onOpenPage(node.page.rel);
  };
  const clearFilters = () => { setTypes(new Set(TYPES)); setOnlyUnconnected(false); };
  const viewRelations = (id: string) => {
    clearFilters();
    setQuery('');
    setCandidatesOpen(false);
    setHoverId(null);
    setLocateId(null);
    setFitRequested(false);
    markInteracted();
    setFocusId(id);
    setRelationId(id);
  };
  const returnHome = () => {
    if (centerId) { viewRelations(centerId); return; }
    clearFilters();
    setFocusId(null);
    setFitRequested(true);
  };

  useEffect(() => {
    focusContext.current = { root, centerId };
    setFocusId(centerId ?? null);
    setTypes(new Set(TYPES));
    setOnlyUnconnected(false);
    setQuery('');
    setCandidatesOpen(false);
    setLocateId(null);
    setFitRequested(!centerId);
    autoFit.current = !centerId;
    fittedSize.current = null;
    setRelationId(centerId ?? null);
    setHoverId(null);
    pointers.current.clear();
    drag.current = null;
  }, [root, centerId, homeRequest, outputEmpty]);

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    measureViewport();
    const observer = new ResizeObserver(measureViewport);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [embedded, container, measureViewport]);

  useEffect(() => {
    if (embedded) return;
    const previous = restoreEmbeddedFocus.current ? null : document.activeElement;
    (searchRef.current ?? dialogRef.current?.querySelector<HTMLButtonElement>('button'))?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [embedded]);

  useLayoutEffect(() => {
    if (embedded && restoreEmbeddedFocus.current && expandRef.current) {
      expandRef.current.focus();
      restoreEmbeddedFocus.current = false;
    }
  }, [embedded, container]);

  // 定位可能同时重新打开详情栏；提交 DOM 后量画布，避免用展开前宽度算中心。
  useLayoutEffect(() => {
    const point = locateId ? layout.positions[locateId] : undefined;
    if (!point || !svgRef.current || outputEmpty) return;
    const viewport = measureViewport();
    const current = viewRef.current;
    const next = { ...current, x: viewport.width / 2 - point.x * current.scale, y: viewport.height / 2 - point.y * current.scale };
    viewRef.current = next;
    setView(next);
    setLocateId(null);
  }, [locateId, layout.positions, size, embedded, container, measureViewport, outputEmpty]);

  useLayoutEffect(() => {
    if (!fitRequested || layout.busy || !svgRef.current || outputEmpty) return;
    const viewport = measureViewport();
    const next = fitKnowledgeView(layout.positions, visible, viewport.width, viewport.height);
    if (next) { viewRef.current = next; setView(next); fittedSize.current = viewport; }
    setFitRequested(false);
  }, [fitRequested, layout.busy, layout.positions, visible, size, embedded, container, measureViewport, outputEmpty]);

  useLayoutEffect(() => {
    const fitted = fittedSize.current;
    if (!embedded || centerId || !autoFit.current) return;
    if (!fitted || Math.abs(size.width - fitted.width) >= 8 || Math.abs(size.height - fitted.height) >= 8) setFitRequested(true);
  }, [size, embedded, centerId]);

  useLayoutEffect(() => {
    const point = relationId ? layout.positions[relationId] : undefined;
    if (!relationId || layout.busy || !point || !svgRef.current || outputEmpty) return;
    const viewport = measureViewport();
    const next = fitKnowledgeView(layout.positions, knowledgeNeighborhood(graph, relationId), viewport.width, viewport.height, point);
    if (next) { viewRef.current = next; setView(next); }
    setRelationId(null);
  }, [relationId, layout.busy, layout.positions, graph, size, embedded, container, measureViewport, outputEmpty]);

  useEffect(() => {
    if (focusId && nodes.has(focusId) && !visible.has(focusId)) setFocusId(null);
    if (hoverId && !visible.has(hoverId)) setHoverId(null);
  }, [focusId, hoverId, visible, nodes]);

  useEffect(() => {
    if (candidatesOpen) dialogRef.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [candidateIndex, candidatesOpen, query]);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement | SVGElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]') ?? [])
          .filter(element => !element.closest('[aria-hidden="true"]'));
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        const active = document.activeElement;
        if (!dialogRef.current?.contains(active) || (event.shiftKey ? active === first : active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (candidatesOpen) setCandidatesOpen(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [candidatesOpen, onClose, embedded]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let gesture: { view: View; point: GraphPoint } | null = null;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      autoFit.current = false;
      const rect = svg.getBoundingClientRect();
      const p = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const previous = viewRef.current;
      const scale = Math.max(0.15, Math.min(3, previous.scale * Math.exp(-event.deltaY * 0.002)));
      const ratio = scale / previous.scale;
      const next = { scale, x: p.x - (p.x - previous.x) * ratio, y: p.y - (p.y - previous.y) * ratio };
      viewRef.current = next;
      setView(next);
    };
    // WKWebView 的触控板捏合使用 GestureEvent，触屏则由下面的双指 pointer 处理。
    const gestureStart = (event: Event) => {
      event.preventDefault();
      const e = event as Event & { clientX?: number; clientY?: number };
      const rect = svg.getBoundingClientRect();
      gesture = { view: viewRef.current, point: { x: (e.clientX ?? rect.left + rect.width / 2) - rect.left, y: (e.clientY ?? rect.top + rect.height / 2) - rect.top } };
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      if (!gesture) return;
      autoFit.current = false;
      const scale = Math.max(0.15, Math.min(3, gesture.view.scale * (event as Event & { scale: number }).scale));
      const ratio = scale / gesture.view.scale;
      const next = { scale, x: gesture.point.x - (gesture.point.x - gesture.view.x) * ratio, y: gesture.point.y - (gesture.point.y - gesture.view.y) * ratio };
      viewRef.current = next;
      setView(next);
    };
    const gestureEnd = () => { gesture = null; };
    svg.addEventListener('wheel', wheel, { passive: false });
    svg.addEventListener('gesturestart', gestureStart, { passive: false });
    svg.addEventListener('gesturechange', gestureChange, { passive: false });
    svg.addEventListener('gestureend', gestureEnd);
    return () => {
      svg.removeEventListener('wheel', wheel);
      svg.removeEventListener('gesturestart', gestureStart);
      svg.removeEventListener('gesturechange', gestureChange);
      svg.removeEventListener('gestureend', gestureEnd);
    };
  }, [embedded, container]);

  const pointerDown = (event: ReactPointerEvent, nodeId?: string) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (nodeId && layout.busy) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    if (pointers.current.size > 1) {
      if (drag.current?.nodeId && drag.current.moved) layout.save();
      drag.current = { moved: true, start: point };
    } else drag.current = { nodeId, moved: false, start: point, nodeStart: nodeId ? layout.positions[nodeId] : undefined };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const before = pointers.current.get(event.pointerId);
    const currentDrag = drag.current;
    if (!before || !currentDrag) return;
    const after = { x: event.clientX, y: event.clientY };
    const pointsBefore = [...pointers.current.values()];
    pointers.current.set(event.pointerId, after);
    if (pointers.current.size > 1) {
      const pointsAfter = [...pointers.current.values()];
      const midpoint = (points: GraphPoint[]) => ({ x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 });
      const distance = (points: GraphPoint[]) => Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const rect = event.currentTarget.getBoundingClientRect();
      const a = midpoint(pointsBefore), b = midpoint(pointsAfter), previous = viewRef.current;
      const scale = Math.max(0.15, Math.min(3, previous.scale * distance(pointsAfter) / Math.max(1, distance(pointsBefore))));
      updateView({ scale, x: b.x - rect.left - (a.x - rect.left - previous.x) * scale / previous.scale, y: b.y - rect.top - (a.y - rect.top - previous.y) * scale / previous.scale });
      currentDrag.moved = true;
      markInteracted();
    } else {
      if (!currentDrag.moved && Math.hypot(after.x - currentDrag.start.x, after.y - currentDrag.start.y) < 4) return;
      currentDrag.moved = true;
      markInteracted();
      if (currentDrag.nodeId) {
        const point = currentDrag.nodeStart;
        if (point) layout.move(currentDrag.nodeId, point.x + (after.x - currentDrag.start.x) / viewRef.current.scale, point.y + (after.y - currentDrag.start.y) / viewRef.current.scale);
      } else updateView({ ...viewRef.current, x: viewRef.current.x + after.x - before.x, y: viewRef.current.y + after.y - before.y });
    }
  };
  const pointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (drag.current?.moved) {
      suppressClickUntil.current = performance.now() + 300;
      if (drag.current.nodeId) layout.save();
    }
    if (!pointers.current.size) drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const portalTarget = embedded ? container : document.body;
  if (!portalTarget) return null;
  return createPortal(
    <div data-knowledge-map={embedded ? 'embedded' : 'true'} className={compact ? 'w-full' : embedded ? 'h-full w-full' : 'fixed inset-0 z-[70] flex items-center justify-center bg-black/35 p-4'} onClick={embedded ? undefined : onClose}>
      <div ref={dialogRef} role={embedded ? 'region' : 'dialog'} aria-modal={embedded ? undefined : true} aria-label="知识库地图" className={compact ? `flex ${output ? 'h-[520px]' : 'h-[460px]'} w-full flex-col bg-background` : embedded ? 'flex h-full w-full flex-col bg-background' : 'flex h-[min(720px,82vh)] w-[min(1200px,92%)] flex-col rounded-xl bg-background p-5 shadow-2xl'} onClick={e => e.stopPropagation()}>
        {embedded && !centerId ? (
          <header><p className="text-xs text-muted-foreground">{graph.nodes.filter(n => n.type !== 'book').length} 个页面 · {graph.nodes.filter(n => n.type === 'book').length} 本书 · {unconnected.size} 个页面未接入</p></header>
        ) : (
          <header className="flex items-start gap-4">
            <div className="min-w-0 flex-1"><h2 className={embedded ? 'text-xs font-semibold' : 'text-base font-bold'}>{embedded ? '局部关系图' : '知识库地图'}</h2>{!embedded && <p className="mt-1 text-xs text-muted-foreground">{graph.nodes.filter(n => n.type !== 'book').length} 个页面 · {graph.nodes.filter(n => n.type === 'book').length} 本书 · {unconnected.size} 个页面未接入</p>}</div>
            {embedded ? <button ref={expandRef} type="button" aria-label="放大知识库地图" className="rounded-md p-1 hover:bg-muted" onClick={() => { restoreEmbeddedFocus.current = true; onExpand?.(); }}><Maximize2 className="size-3.5" /></button> : <button type="button" aria-label="关闭知识库地图" className="rounded-md p-1.5 hover:bg-muted" onClick={onClose}><X className="size-4" /></button>}
          </header>
        )}
        {!compact && !outputEmpty && <><div className="relative mt-3">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <input ref={searchRef} aria-label="搜索地图页面或书" aria-controls={`${maskId}-results`} aria-expanded={candidatesOpen} role="combobox" value={query} placeholder="搜索标题，定位页面或书…" className="h-9 w-full rounded-md border border-border bg-background pr-3 pl-9 text-sm" onFocus={() => { if (query.trim()) setCandidatesOpen(true); }} onChange={e => { markInteracted(); setQuery(e.target.value); setCandidateIndex(0); setCandidatesOpen(!!e.target.value.trim()); }} onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setCandidatesOpen(!!query.trim()); setCandidateIndex(i => Math.max(0, Math.min(candidates.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))); }
            if (e.key === 'Enter' && candidatesOpen && candidates.length) { e.preventDefault(); locate(candidates[Math.min(candidateIndex, candidates.length - 1)]); }
          }} />
          {candidatesOpen && query.trim() && <div id={`${maskId}-results`} role="listbox" className="absolute top-10 right-0 left-0 z-20 max-h-56 overflow-auto rounded-md border border-border bg-background p-1 shadow-lg">
            {!candidates.length && <p className="p-3 text-sm text-muted-foreground">没有匹配的页面或书</p>}
            {candidates.map((node, i) => <button type="button" role="option" aria-selected={i === candidateIndex} key={node.id} className={`block w-full rounded p-2 text-left text-sm hover:bg-muted ${i === candidateIndex ? 'bg-muted' : ''}`} onClick={() => locate(node)}><span>{typeLabel(node.type)} · {node.title}</span><span className="block truncate text-xs text-muted-foreground">{node.page?.rel ?? node.bookId}</span></button>)}
          </div>}
        </div>
        <div className="my-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          {TYPES.map(type => <label key={type} className="flex items-center gap-1.5"><input type="checkbox" checked={types.has(type)} onChange={e => setTypes(current => { const next = new Set(current); if (e.target.checked) next.add(type); else next.delete(type); return next; })} />{typeLabel(type)}</label>)}
          <label className="flex items-center gap-1.5 border-l border-border pl-4"><input type="checkbox" checked={onlyUnconnected} onChange={e => { setOnlyUnconnected(e.target.checked); setFitRequested(e.target.checked); }} />只看未接入</label>
          {onlyUnconnected && <span className="text-muted-foreground">{visiblePages} 个页面</span>}
        </div></>}
        {(error || layout.error) && <div role="alert" className="mb-2 flex items-center gap-2 text-xs text-destructive"><span>{error || layout.error}</span>{layout.error && <button type="button" className="underline" onClick={layout.retry}>重试</button>}</div>}
        {outputEmpty && <div data-testid="output-map-empty" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-border px-5 text-center text-xs text-muted-foreground"><p>引用第一个知识页后，这里会显示它与本篇的关系图。</p><p className="text-[11px]">可以链接页面，或把带出处的原文片段粘贴进正文。</p><button type="button" className="rounded-md border border-border px-3 py-1.5 text-foreground hover:bg-muted" onMouseDown={event => event.preventDefault()} onClick={() => { restoreEmbeddedFocus.current = false; output.onBrowse(); }}>浏览知识库</button></div>}
        <div style={outputEmpty ? { display: 'none' } : undefined} aria-hidden={outputEmpty || undefined} className={`relative flex min-h-0 flex-1 overflow-hidden rounded-lg border border-border ${compact ? 'flex-col' : ''}`}>
          <div className="relative min-w-0 flex-1">
            <svg ref={svgRef} data-testid="knowledge-map-svg" className="h-full w-full touch-none select-none" aria-label="知识库关系地图画布" onPointerDown={e => pointerDown(e)} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}>
              <g transform={`translate(${view.x},${view.y}) scale(${view.scale})`}>
                <defs><mask id={maskId} maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000">
                  <rect x="-100000" y="-100000" width="200000" height="200000" fill="white" />
                  {graph.nodes.filter(n => visible.has(n.id) && layout.positions[n.id]).map(node => {
                    const p = layout.positions[node.id];
                    return view.scale < 0.55
                      ? <circle key={node.id} cx={p.x} cy={p.y - 8} r={15} fill="black" />
                      : <rect key={node.id} x={p.x - GRAPH_NODE_WIDTH / 2 - 3} y={p.y - GRAPH_NODE_HEIGHT / 2 - 3} width={GRAPH_NODE_WIDTH + 6} height={GRAPH_NODE_HEIGHT + 6} fill="black" rx="4" />;
                  })}
                </mask></defs>
                <g mask={`url(#${maskId})`}>
                  {graph.edges.filter(e => visible.has(e.source) && visible.has(e.target)).map(edge => {
                    const a = layout.positions[edge.source], b = layout.positions[edge.target];
                    if (!a || !b) return null;
                    const bright = !highlights || (edge.source === (hoverId ?? focused?.id) || edge.target === (hoverId ?? focused?.id));
                    return <line key={edge.id} x1={a.x} y1={a.y - 8} x2={b.x} y2={b.y - 8} stroke={edge.conflict ? 'var(--destructive)' : 'var(--muted-foreground)'} strokeWidth={bright ? 1.5 : 1} opacity={bright ? 0.6 : 0.12}><title>{describeMapEdge(edge, graph)}</title></line>;
                  })}
                </g>
                {graph.nodes.filter(n => visible.has(n.id) && layout.positions[n.id]).map(node => <GraphNodeGlyph key={node.id} node={node} {...layout.positions[node.id]} focused={focused?.id === node.id} previewed={node.page ? openRels?.has(node.page.rel) : false} cited={output && node.page && node.id !== centerId ? output.citedRels.has(node.page.rel) : undefined} labelVisible={view.scale >= 0.55} unconnected={unconnected.has(node.id)} dimmed={!!highlights && !highlights.has(node.id)} onClick={() => { if (performance.now() >= suppressClickUntil.current) { markInteracted(); setFocusId(node.id); } }} onDoubleClick={() => open(node)} onPointerDown={e => pointerDown(e, node.id)} onPointerEnter={() => setHoverId(node.id)} onPointerLeave={() => setHoverId(null)} />)}
              </g>
            </svg>
            {hovered && <div data-testid="knowledge-map-hover" className="pointer-events-none absolute top-2 right-2 left-2 max-w-72 rounded-md border border-border bg-background/95 p-2 text-xs shadow-sm"><p className="break-words font-medium">{typeLabel(hovered.type)} · {hovered.title}</p>{hovered.summary && <p className="mt-1 line-clamp-2 text-muted-foreground">{hovered.summary}</p>}</div>}
            {(loading || layout.busy) && <div role="status" className="pointer-events-none absolute top-3 left-3 rounded bg-background/90 px-3 py-2 text-xs text-muted-foreground">{loading ? '正在读取知识库…' : '正在计算地图位置…'}</div>}
            {!loading && !layout.busy && !error && !layout.error && !visible.size && <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><p>{!graph.nodes.length ? '知识库中还没有页面' : onlyUnconnected && !unconnected.size ? '所有页面都已有关联' : '当前类型筛选下没有结果'}</p>{!!graph.nodes.length && <button type="button" className="text-primary underline" onClick={clearFilters}>清除筛选</button>}</div>}
            {!compact && <div className="absolute bottom-12 left-3 rounded bg-background/80 px-2 py-1 text-[11px] text-muted-foreground">拖空白平移 · 滚轮或双指缩放 · 双击打开 · {Math.round(view.scale * 100)}%</div>}
            <button type="button" disabled={!!centerId && !nodes.has(centerId)} onClick={returnHome} className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-background/95 px-4 py-1.5 text-xs shadow-sm hover:bg-muted disabled:cursor-default disabled:opacity-40">{centerId ? '回到本页' : '显示全部'}</button>
          </div>
          {focused && <aside className={compact ? `order-first ${output ? 'flex max-h-40 flex-col overflow-hidden' : 'max-h-24 overflow-y-auto'} shrink-0 border-b border-border p-2` : 'w-60 shrink-0 overflow-y-auto border-l border-border p-4'} aria-label="节点详情">
            <div className={compact && output ? 'min-h-0 overflow-y-auto' : undefined}>
            <div className="flex items-center gap-2"><p className={`min-w-0 flex-1 text-xs text-muted-foreground ${compact ? 'truncate' : ''}`} title={compact ? focused.title : undefined}>{typeLabel(focused.type)}{compact && <span className="ml-2 font-semibold text-foreground">{focused.title}</span>}</p>{output && citablePage && <span className="shrink-0 text-[10px] text-muted-foreground">{cited ? '本篇已引用' : '本篇未引用'}</span>}</div>{!compact && <h3 className="mt-1 break-words text-sm font-semibold">{focused.title}</h3>}
            {focused.summary && !quote && <p className={compact ? 'mt-1 line-clamp-1 text-xs text-muted-foreground' : 'mt-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground'}>{focused.summary}</p>}
            {quote && <blockquote aria-label="已引用原文片段" className={`mt-2 border-l-2 border-primary/30 pl-2 text-xs leading-relaxed text-muted-foreground ${compact ? 'line-clamp-3' : 'whitespace-pre-wrap'}`}>{quote}</blockquote>}
            {!compact && !output && focused.type !== 'book' && <p className="mt-3 text-xs text-muted-foreground">被 {focused.outputCitations} 篇主题页直接引用</p>}
            {!compact && !focused.available && <p className="mt-1 text-xs text-muted-foreground">原书不可用，已不在全部资料中</p>}
            </div>
            <div className={`flex shrink-0 flex-wrap gap-2 ${compact ? 'mt-1.5' : 'mt-3'}`}><button type="button" disabled={!focused.available} className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-40" onClick={() => open(focused)}>{focused.type === 'book' ? '阅读原书' : '打开文章'}</button><button type="button" className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted" onClick={() => viewRelations(focused.id)}>查看关系</button>{output && citablePage && <button type="button" className="rounded-md border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs text-primary hover:bg-primary/20" onMouseDown={event => event.preventDefault()} onClick={() => { restoreEmbeddedFocus.current = false; output.onCite(citablePage); }}>引用进正文</button>}</div>
            {!compact && <><h4 className="mt-5 text-xs font-semibold">全部关联</h4>
            <ul className="mt-2 space-y-3">{graph.edges.filter(e => e.source === focused.id || e.target === focused.id).map(edge => {
              const other = nodes.get(edge.source === focused.id ? edge.target : edge.source);
              return other ? <li key={edge.id} className="text-xs"><button type="button" className="text-left text-primary hover:underline" onClick={() => locate(other)}>{other.title}</button><p className="mt-1 break-words text-muted-foreground">{describeMapEdge(edge, graph)}</p></li> : null;
            })}</ul></>}
          </aside>}
        </div>
      </div>
    </div>, portalTarget,
  );
}
