import { useRef, useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { KgNode, KgRelation } from '@/services/knowledgeGraphService';
import { GraphLegend } from './GraphLegend';

const NODE_STYLE: Record<string, { fill: string; activeFill: string }> = {
  concept:  { fill: '#4f46e5', activeFill: '#3730a3' },
  claim:    { fill: '#d97706', activeFill: '#b45309' },
  evidence: { fill: '#059669', activeFill: '#047857' },
  action:   { fill: '#db2777', activeFill: '#be185d' },
  theme:    { fill: '#7c3aed', activeFill: '#6d28d9' },
};

const PILL_H = 34;
const PILL_RX = 17;
const PILL_PX = 20; // horizontal padding each side

function getPillWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 127 ? 13 : 7.5;
  return Math.max(64, Math.ceil(w) + PILL_PX * 2);
}

function pillEdgePoint(cx: number, cy: number, pw: number, ang: number): [number, number] {
  const hw = pw / 2 + 2;
  const hh = PILL_H / 2 + 2;
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  if (Math.abs(dx) < 1e-9) return [cx, cy + (dy > 0 ? hh : -hh)];
  if (Math.abs(dy) < 1e-9) return [cx + (dx > 0 ? hw : -hw), cy];
  const t = Math.min(hw / Math.abs(dx), hh / Math.abs(dy));
  return [cx + t * dx, cy + t * dy];
}

const EDGE_STYLE: Record<string, { stroke: string; dash?: string }> = {
  contains:   { stroke: '#e2e8f0' },
  supports:   { stroke: '#c7d2fe' },
  similar:    { stroke: '#a7f3d0', dash: '5,3' },
  tension:    { stroke: '#fca5a5', dash: '5,3' },
  applies_to: { stroke: '#fbcfe8', dash: '3,2' },
};

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

interface NodePos {
  id: string;
  x: number;
  y: number;
  r: number;
}

function calcLayout(nodes: KgNode[], relations: KgRelation[], w: number, h: number): NodePos[] {
  if (nodes.length === 0) return [];
  if (nodes.length === 1) return [{ id: nodes[0].id, x: w / 2, y: h / 2, r: 30 }];

  const nodeIds = new Set(nodes.map((n) => n.id));

  // Build children map from 'contains' edges only
  const childrenMap = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const rel of relations) {
    if (rel.type !== 'contains') continue;
    if (!nodeIds.has(rel.from_node_id) || !nodeIds.has(rel.to_node_id)) continue;
    if (!childrenMap.has(rel.from_node_id)) childrenMap.set(rel.from_node_id, []);
    childrenMap.get(rel.from_node_id)!.push(rel.to_node_id);
    hasParent.add(rel.to_node_id);
  }

  // BFS to assign levels
  const levelMap = new Map<string, number>();
  const queue: Array<{ id: string; level: number }> = nodes
    .filter((n) => !hasParent.has(n.id))
    .map((n) => ({ id: n.id, level: 0 }));
  const visited = new Set<string>();

  while (queue.length > 0) {
    const { id, level } = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    levelMap.set(id, level);
    for (const child of childrenMap.get(id) ?? []) {
      if (!visited.has(child)) queue.push({ id: child, level: level + 1 });
    }
  }
  // Nodes disconnected from contains graph → level 0
  for (const n of nodes) if (!levelMap.has(n.id)) levelMap.set(n.id, 0);

  // Group by level
  const byLevel = new Map<number, string[]>();
  for (const [id, lvl] of levelMap) {
    if (!byLevel.has(lvl)) byLevel.set(lvl, []);
    byLevel.get(lvl)!.push(id);
  }

  const maxLevel = Math.max(...levelMap.values());
  const LEVEL_H = 110;
  const NODE_W = 160;
  const totalH = maxLevel * LEVEL_H;
  const startY = Math.max(60, (h - totalH) / 2);

  const result: NodePos[] = [];
  for (const [lvl, ids] of byLevel) {
    const totalW = (ids.length - 1) * NODE_W;
    ids.forEach((id, i) => {
      result.push({
        id,
        x: w / 2 - totalW / 2 + i * NODE_W,
        y: startY + lvl * LEVEL_H,
        r: 24,
      });
    });
  }
  return result;
}

type DragState =
  | { kind: 'none' }
  | { kind: 'pan'; startMouseX: number; startMouseY: number; startPanX: number; startPanY: number; moved: boolean }
  | { kind: 'node'; nodeId: string; startMouseX: number; startMouseY: number; startNodeX: number; startNodeY: number; moved: boolean };

interface GraphCanvasProps {
  selectedTopicId: string | null;
  nodes: KgNode[];
  relations: KgRelation[];
  selectedNodeId: string | null;
  isLoading: boolean;
  onSelectNode: (id: string | null) => void;
}

export function GraphCanvas({
  selectedTopicId,
  nodes,
  relations,
  selectedNodeId,
  isLoading,
  onSelectNode,
}: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [scale, setScale] = useState(1);
  const [nodePosOverrides, setNodePosOverrides] = useState<Map<string, { x: number; y: number }>>(new Map());
  const [isPanning, setIsPanning] = useState(false);

  // Refs for use inside event listeners (avoid stale closures)
  const panRef = useRef({ x: 0, y: 0 });
  const scaleRef = useRef(1);
  const posOverridesRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const hasGraphRef = useRef(false);
  const basePositionsRef = useRef<NodePos[]>([]);
  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  const activeDrag = useRef<DragState>({ kind: 'none' });

  // ResizeObserver
  useEffect(() => {
    if (!containerRef.current) return;
    const ro = new ResizeObserver(([e]) => {
      setSize({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, []);

  // Reset viewport and node positions when topic changes
  useEffect(() => {
    panRef.current = { x: 0, y: 0 };
    scaleRef.current = 1;
    posOverridesRef.current = new Map();
    setPan({ x: 0, y: 0 });
    setScale(1);
    setNodePosOverrides(new Map());
    activeDrag.current = { kind: 'none' };
  }, [selectedTopicId]);

  // Non-passive wheel listener (so we can preventDefault and stop page scroll)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => {
      if (!hasGraphRef.current) return;
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scaleRef.current * factor));
      const ratio = newScale / scaleRef.current;
      const newPan = {
        x: cx - ratio * (cx - panRef.current.x),
        y: cy - ratio * (cy - panRef.current.y),
      };
      scaleRef.current = newScale;
      panRef.current = newPan;
      setScale(newScale);
      setPan(newPan);
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, []);

  // Global mousemove / mouseup for drag tracking
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const drag = activeDrag.current;
      if (drag.kind === 'pan') {
        const dx = e.clientX - drag.startMouseX;
        const dy = e.clientY - drag.startMouseY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
        const next = { x: drag.startPanX + dx, y: drag.startPanY + dy };
        panRef.current = next;
        setPan(next);
      } else if (drag.kind === 'node') {
        const dx = (e.clientX - drag.startMouseX) / scaleRef.current;
        const dy = (e.clientY - drag.startMouseY) / scaleRef.current;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
        const next = new Map(posOverridesRef.current);
        next.set(drag.nodeId, { x: drag.startNodeX + dx, y: drag.startNodeY + dy });
        posOverridesRef.current = next;
        setNodePosOverrides(new Map(next));
      }
    };

    const onMouseUp = () => {
      const drag = activeDrag.current;
      if (drag.kind === 'pan' && !drag.moved) {
        onSelectNodeRef.current(null);
      } else if (drag.kind === 'node' && !drag.moved) {
        onSelectNodeRef.current(drag.nodeId);
      }
      activeDrag.current = { kind: 'none' };
      setIsPanning(false);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const hasGraph = !isLoading && nodes.length > 0;
  hasGraphRef.current = hasGraph;

  const basePositions = calcLayout(nodes, relations, size.w, size.h);
  basePositionsRef.current = basePositions;

  const positions = basePositions.map((p) => {
    const override = nodePosOverrides.get(p.id);
    return override ? { ...p, ...override } : p;
  });
  const posMap = new Map(positions.map((p) => [p.id, p]));

  const handleContainerMouseDown = (e: React.MouseEvent) => {
    if (!hasGraph || e.button !== 0) return;
    activeDrag.current = {
      kind: 'pan',
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startPanX: panRef.current.x,
      startPanY: panRef.current.y,
      moved: false,
    };
    setIsPanning(true);
  };

  const handleNodeMouseDown = (e: React.MouseEvent, nodeId: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const base = basePositionsRef.current.find((p) => p.id === nodeId);
    const override = posOverridesRef.current.get(nodeId);
    const x = override?.x ?? base?.x ?? 0;
    const y = override?.y ?? base?.y ?? 0;
    activeDrag.current = {
      kind: 'node',
      nodeId,
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startNodeX: x,
      startNodeY: y,
      moved: false,
    };
  };

  const handleReset = () => {
    panRef.current = { x: 0, y: 0 };
    scaleRef.current = 1;
    posOverridesRef.current = new Map();
    setPan({ x: 0, y: 0 });
    setScale(1);
    setNodePosOverrides(new Map());
  };

  return (
    <div
      ref={containerRef}
      className="flex-1 relative overflow-hidden bg-white dark:bg-background select-none"
      style={{
        backgroundImage: 'radial-gradient(circle, #e8e8eb 1px, transparent 1px)',
        backgroundSize: '24px 24px',
        cursor: hasGraph ? (isPanning ? 'grabbing' : 'grab') : 'default',
      }}
      onMouseDown={handleContainerMouseDown}
    >
      {/* SVG graph */}
      {hasGraph && (
        <svg
          width={size.w}
          height={size.h}
          className="absolute inset-0"
          style={{ pointerEvents: 'none', overflow: 'visible' }}
        >
          <g transform={`translate(${pan.x},${pan.y}) scale(${scale})`}>
            {/* Edges */}
            {relations.map((rel) => {
              const from = posMap.get(rel.from_node_id);
              const to = posMap.get(rel.to_node_id);
              if (!from || !to) return null;
              const fromNode = nodes.find((n) => n.id === rel.from_node_id);
              const toNode = nodes.find((n) => n.id === rel.to_node_id);
              const ang = Math.atan2(to.y - from.y, to.x - from.x);
              const [x1, y1] = pillEdgePoint(from.x, from.y, getPillWidth(fromNode?.name ?? ''), ang);
              const [x2, y2] = pillEdgePoint(to.x, to.y, getPillWidth(toNode?.name ?? ''), ang + Math.PI);
              const style = EDGE_STYLE[rel.type] ?? EDGE_STYLE.contains;
              return (
                <line
                  key={rel.id}
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={style.stroke}
                  strokeWidth={1.5}
                  strokeDasharray={style.dash}
                />
              );
            })}

            {/* Nodes */}
            {positions.map((pos) => {
              const node = nodes.find((n) => n.id === pos.id);
              if (!node) return null;
              const s = NODE_STYLE[node.type] ?? NODE_STYLE.concept;
              const sel = node.id === selectedNodeId;
              const label = node.name;
              const pw = getPillWidth(label);
              const px = pos.x - pw / 2;
              const py = pos.y - PILL_H / 2;

              return (
                <g
                  key={pos.id}
                  style={{ pointerEvents: 'all', cursor: 'grab' }}
                  onMouseDown={(e) => handleNodeMouseDown(e, node.id)}
                >
                  {/* Hit area */}
                  <rect
                    x={px - 6} y={py - 6}
                    width={pw + 12} height={PILL_H + 12}
                    rx={PILL_RX + 6} fill="transparent"
                  />
                  {/* Pill */}
                  <rect
                    x={px} y={py}
                    width={pw} height={PILL_H}
                    rx={PILL_RX}
                    fill={sel ? s.activeFill : s.fill}
                    filter={sel ? 'drop-shadow(0 4px 14px rgba(0,0,0,0.22))' : 'drop-shadow(0 2px 6px rgba(0,0,0,0.10))'}
                  />
                  {/* Label */}
                  <text
                    x={pos.x}
                    y={pos.y + 4}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={600}
                    fill="white"
                    fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif"
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      )}

      {/* Legend */}
      {hasGraph && <GraphLegend />}

      {/* Reset view button */}
      {hasGraph && (
        <button
          className="absolute bottom-12 right-4 w-7 h-7 flex items-center justify-center rounded-md bg-white/80 border border-border/40 text-muted-foreground/50 hover:text-foreground hover:bg-white shadow-sm transition-colors"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={handleReset}
          title="重置视图"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      )}

      {/* Empty / loading states */}
      {!hasGraph && (
        <div className="absolute inset-0 flex items-center justify-center">
          <EmptyState topicId={selectedTopicId} isLoading={isLoading} />
        </div>
      )}
    </div>
  );
}

function EmptyState({
  topicId,
  isLoading,
}: {
  topicId: string | null;
  isLoading: boolean;
}) {
  if (isLoading) {
    return (
      <div className="flex flex-col items-center gap-3 select-none">
        <div className="w-7 h-7 rounded-full border-2 border-muted-foreground/15 border-t-indigo-300 animate-spin" />
        <span className="text-[12.5px] text-muted-foreground/50">加载中</span>
      </div>
    );
  }

  if (!topicId) {
    return (
      <div className="flex flex-col items-center gap-3 select-none pointer-events-none text-center px-12">
        <svg width="44" height="44" viewBox="0 0 44 44" fill="none" className="opacity-[0.18]">
          <circle cx="10" cy="22" r="6" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="34" cy="11" r="6" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="34" cy="33" r="6" stroke="currentColor" strokeWidth="1.8" />
          <line x1="16" y1="19.5" x2="28" y2="13.5" stroke="currentColor" strokeWidth="1.4" />
          <line x1="16" y1="24.5" x2="28" y2="30.5" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        <p className="text-[12.5px] text-muted-foreground/40 leading-relaxed">
          从左侧选择一个主题
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 select-none pointer-events-none text-center px-12">
      <div className="relative w-11 h-11">
        <span className="absolute inset-0 rounded-full bg-indigo-200/50 dark:bg-indigo-800/20 animate-ping" />
        <span className="relative flex w-11 h-11 rounded-full bg-indigo-50 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-800/20 items-center justify-center">
          <span className="w-2 h-2 rounded-full bg-indigo-300 dark:bg-indigo-500" />
        </span>
      </div>
      <div className="space-y-1">
        <p className="text-[13px] font-medium text-foreground/60">正在等待 AI 分析</p>
        <p className="text-[11.5px] text-muted-foreground/40">完成后知识节点将自动出现</p>
      </div>
    </div>
  );
}
