import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Maximize2, X } from 'lucide-react';
import { describeMapEdge } from '@/services/wiki/relationMap';
import { layoutLocalRelationMap, LOCAL_GRAPH_HEIGHT } from '@/services/wiki/localRelationMapLayout';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { GraphNodeGlyph, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from './GraphNodeGlyph';
import { useRelationMap } from './useRelationMap';

/** A bounded local window onto the shared graph; the owning rail opens the full map. */
export function RelationGraph({ page, index, openRels, onOpenPage, onOpenBook, onClose, onOpenMap }: {
  page: WikiPage;
  index: WikiIndex;
  openRels?: Set<string>;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
  onClose?: () => void;
  onOpenMap?: () => void;
}) {
  const { graph, loading, error } = useRelationMap(index);
  const centerId = `page:${page.rel}`;
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(342);
  const [hovered, setHovered] = useState<string | null>(null);
  const maskId = useId();
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => {
      const measured = element.getBoundingClientRect().width;
      if (measured > 0) setWidth(Math.max(GRAPH_NODE_WIDTH, measured));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { setHovered(null); }, [page.rel]);
  const local = useMemo(() => layoutLocalRelationMap(graph, centerId, width), [graph, centerId, width]);
  const connected = useMemo(() => {
    if (!hovered) return null;
    const ids = new Set([hovered]);
    for (const edge of local.edges) {
      if (edge.source === hovered) ids.add(edge.target);
      if (edge.target === hovered) ids.add(edge.source);
    }
    return ids;
  }, [hovered, local]);
  const hasNeighbors = local.nodes.some(node => node.id !== centerId) || local.hiddenCount > 0;

  return (
    <div className="w-full">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold">局部关系图</span>
        <div className="flex items-center gap-1.5">
          <button onClick={onOpenMap} disabled={!onOpenMap} title="打开知识库地图" aria-label="打开知识库地图" className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-40">
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          {onClose && <button onClick={onClose} title="关闭" aria-label="关闭" className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted"><X className="h-3.5 w-3.5" /></button>}
        </div>
      </div>
      <div className="mt-2 rounded-xl border border-border bg-card p-3">
        <div ref={container}>
          {loading ? (
            <div role="status" className="flex items-center justify-center text-xs text-muted-foreground" style={{ height: LOCAL_GRAPH_HEIGHT }}>正在读取关系…</div>
          ) : !hasNeighbors ? (
            <div className="flex flex-col items-center justify-center gap-3 text-xs text-muted-foreground" style={{ height: LOCAL_GRAPH_HEIGHT }}>
              <span>这一页还没接上任何页面</span>
              <button onClick={onOpenMap} disabled={!onOpenMap} className="text-primary disabled:opacity-40">到地图里看</button>
            </div>
          ) : (
            <svg width="100%" height={LOCAL_GRAPH_HEIGHT} viewBox={`0 0 ${width} ${LOCAL_GRAPH_HEIGHT}`} aria-label="当前页局部关系图" className="block overflow-visible">
              <defs>
                <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={LOCAL_GRAPH_HEIGHT}>
                  <rect width={width} height={LOCAL_GRAPH_HEIGHT} fill="white" />
                  {local.nodes.map(node => {
                    const point = local.positions[node.id];
                    return <rect key={node.id} x={point.x - GRAPH_NODE_WIDTH / 2} y={point.y - GRAPH_NODE_HEIGHT / 2} width={GRAPH_NODE_WIDTH} height={GRAPH_NODE_HEIGHT} fill="black" rx={3} />;
                  })}
                </mask>
              </defs>
              <g data-testid="relation-graph-edges" mask={`url(#${maskId})`}>
                {local.edges.map(edge => {
                  const source = local.positions[edge.source];
                  const target = local.positions[edge.target];
                  const active = !hovered || edge.source === hovered || edge.target === hovered;
                  return (
                    <g key={edge.id} data-edge={edge.id} opacity={active ? 1 : 0.18}>
                      <title>{describeMapEdge(edge, graph)}</title>
                      <line x1={source.x} y1={source.y - 8} x2={target.x} y2={target.y - 8} stroke={edge.conflict ? 'var(--danger)' : 'var(--canvas-edge)'} strokeWidth={hovered && active ? 2 : edge.conflict ? 1.5 : 1} />
                      <line x1={source.x} y1={source.y - 8} x2={target.x} y2={target.y - 8} stroke="transparent" strokeWidth={10} />
                    </g>
                  );
                })}
              </g>
              {local.nodes.map(node => {
                const point = local.positions[node.id];
                const isCenter = node.id === centerId;
                const open = isCenter || !node.available ? undefined : () => {
                  if (node.type === 'book' && node.bookId) onOpenBook(node.bookId);
                  else if (node.page) onOpenPage(node.page.rel);
                };
                return <GraphNodeGlyph key={node.id} node={node} x={point.x} y={point.y} focused={isCenter} previewed={!!node.page && openRels?.has(node.page.rel)} dimmed={!!connected && !connected.has(node.id)} onClick={open} onPointerEnter={() => setHovered(node.id)} onPointerLeave={() => setHovered(null)} />;
              })}
            </svg>
          )}
          {!loading && local.hiddenCount > 0 && <button onClick={onOpenMap} disabled={!onOpenMap} className="mt-1 text-xs text-primary disabled:opacity-40">还有 {local.hiddenCount} 个 · 到地图里看</button>}
          {error && <p role="status" className="mt-2 text-xs text-muted-foreground">{error}</p>}
        </div>
      </div>
    </div>
  );
}
