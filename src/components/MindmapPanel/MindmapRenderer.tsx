import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Loader2, Quote } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import { flatToHierarchy, computeLayout } from './mindmapLayout';
import { useZoomPan } from './useZoomPan';
import { NodeContextMenu } from './NodeContextMenu';
import type { NewMindmapNode } from '@/types/mindmap';
import type { LayoutNode } from './mindmapLayout';

// ── Constants ──────────────────────────────────────────────────────────────

const NODE_WIDTH   = 150;
const NODE_HEIGHT  = 34;
// Width of the clickable source-icon strip at the right edge of a node
const SOURCE_ICON_W = 18;
const LEVEL_HEIGHT = 60;
const SIBLING_GAP  = 10;

// ── Props ──────────────────────────────────────────────────────────────────

interface MindmapRendererProps {
  onJumpToSource: (node: NewMindmapNode) => void;
  direction?: 'top-down' | 'left-right';
  initialTargetNodeId?: string | null;
}

// ── Node style helper ──────────────────────────────────────────────────────

function getNodeClasses(
  depth: number,
  isSelected: boolean,
  isLocked: boolean,
): string {
  const base = cn(
    'w-full h-full flex items-center justify-center gap-1 px-2',
    'rounded text-center leading-tight select-none overflow-hidden',
    isSelected  ? 'ring-2 ring-primary ring-offset-1 ring-offset-background' : '',
    isLocked    ? 'ring-1 ring-primary/50' : '',
  );
  if (depth === 0)
    return cn(base, 'bg-primary text-primary-foreground text-xs font-semibold rounded-lg');
  if (depth === 1)
    return cn(base, 'bg-muted text-foreground border border-border text-xs font-medium rounded-md');
  return cn(base, 'text-muted-foreground text-[11px] rounded');
}

// ── Bezier path between parent and child ──────────────────────────────────

function buildBezierPath(
  sx: number, sy: number,
  tx: number, ty: number,
  direction: 'top-down' | 'left-right',
): string {
  if (direction === 'left-right') {
    // Parent right-center → child left-center, horizontal S-curve
    const psx  = sx + NODE_WIDTH  / 2;
    const ptx  = tx - NODE_WIDTH  / 2;
    const midX = (psx + ptx) / 2;
    return `M ${psx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${ptx} ${ty}`;
  }
  // top-down: parent bottom-center → child top-center
  const psy  = sy + NODE_HEIGHT / 2;
  const pty  = ty - NODE_HEIGHT / 2;
  const midY = (psy + pty) / 2;
  return `M ${sx} ${psy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${pty}`;
}

// ── TreeNode ───────────────────────────────────────────────────────────────

interface TreeNodeProps {
  layoutNode: LayoutNode;
  isSelected: boolean;
  hasSentences: boolean;
}

function TreeNode({ layoutNode, isSelected, hasSentences }: TreeNodeProps) {
  const node = layoutNode.data.raw;
  const x    = layoutNode.x - NODE_WIDTH / 2;
  const y    = layoutNode.y - NODE_HEIGHT / 2;

  return (
    <g>
      {/* Node content via foreignObject — CSS variables work in HTML context */}
      <foreignObject
        x={x} y={y}
        width={NODE_WIDTH} height={NODE_HEIGHT}
        style={{ pointerEvents: 'none', overflow: 'visible' }}
      >
        {/* @ts-expect-error xmlns is needed for foreignObject children */}
        <div xmlns="http://www.w3.org/1999/xhtml"
          className={cn(
            getNodeClasses(layoutNode.depth, isSelected, node.isLocked),
            'relative',
          )}
        >
          <span className="truncate min-w-0">{node.label}</span>
          {node.isLocked && (
            <Lock className="shrink-0 h-2.5 w-2.5 opacity-50" />
          )}
          {/* Source icon — visual only, click handled by rect below */}
          {hasSentences && (
            <span className="absolute right-1 top-1/2 -translate-y-1/2 pointer-events-none">
              <Quote className="h-2.5 w-2.5 opacity-40" />
            </span>
          )}
        </div>
      </foreignObject>

      {/* Transparent interaction rect for reliable SVG event handling in WKWebView */}
      <rect
        x={x} y={y}
        width={NODE_WIDTH} height={NODE_HEIGHT}
        rx="6" ry="6"
        fill="transparent"
        data-nodeid={node.id}
        style={{ cursor: 'pointer' }}
      />

      {/* Source-icon hit area — overlaid on right edge, takes priority in handleClick */}
      {hasSentences && (
        <rect
          x={x + NODE_WIDTH - SOURCE_ICON_W} y={y}
          width={SOURCE_ICON_W} height={NODE_HEIGHT}
          fill="transparent"
          data-source-nodeid={node.id}
          style={{ cursor: 'pointer' }}
        />
      )}
    </g>
  );
}

// ── MindmapRenderer ────────────────────────────────────────────────────────

export function MindmapRenderer({
  onJumpToSource,
  direction = 'top-down',
  initialTargetNodeId,
}: MindmapRendererProps) {
  const nodes                = useMindmapStore(s => s.nodes);
  const isAnalysisRunning    = useMindmapStore(s => s.isAnalysisRunning);
  const userEditNode         = useMindmapStore(s => s.userEditNode);
  const nodeIdsWithSentences = useMindmapStore(s => s.nodeIdsWithSentences);

  const isEmpty   = nodes.filter(n => !n.isDeleted).length === 0;
  const isRunning = isAnalysisRunning;

  // ── Local state ──────────────────────────────────────────────────────────
  const [editingNodeId, setEditingNodeId]     = useState<string | null>(null);
  const [editingText,   setEditingText]       = useState('');
  const [selectedNodeId, setSelectedNodeId]  = useState<string | null>(null);
  const [ctxMenu, setCtxMenu]                 = useState<{ node: NewMindmapNode; x: number; y: number } | null>(null);
  const [containerWidth,  setContainerWidth]  = useState(340);
  const [containerHeight, setContainerHeight] = useState(600);

  const outerRef        = useRef<HTMLDivElement>(null);
  const svgRef          = useRef<SVGSVGElement>(null);
  const editingInputRef = useRef<HTMLInputElement>(null);

  // ── ResizeObserver: track container dimensions with 80ms debounce ────────
  useEffect(() => {
    if (!outerRef.current) return;
    let timer: ReturnType<typeof setTimeout>;
    const ro = new ResizeObserver(entries => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const rect = entries[0]?.contentRect;
        if (rect) {
          setContainerWidth(rect.width   || 340);
          setContainerHeight(rect.height || 600);
        }
      }, 80);
    });
    ro.observe(outerRef.current);
    return () => { ro.disconnect(); clearTimeout(timer); };
  }, []);

  // ── d3 layout (memoized) ─────────────────────────────────────────────────
  const layout = useMemo(() => {
    const root = flatToHierarchy(nodes as unknown as import('./mindmapLayout').BaseNode[], new Set());
    if (!root) return null;
    return computeLayout(root, {
      containerWidth,
      containerHeight,
      nodeWidth:   NODE_WIDTH,
      nodeHeight:  NODE_HEIGHT,
      levelHeight: LEVEL_HEIGHT,
      siblingGap:  SIBLING_GAP,
      direction,
    });
  }, [nodes, containerWidth, containerHeight, direction]);

  // ── Zoom / pan ────────────────────────────────────────────────────────────
  const zp = useZoomPan({
    containerWidth,
    treeWidth:        layout?.treeWidth ?? containerWidth,
    centerX:          direction === 'left-right',
    initialTranslateY: direction === 'left-right' ? 0 : 24,
  });

  // ── Auto-focus on initialTargetNodeId (once per mount) ───────────────────
  const hasAutoFocused = useRef(false);
  useEffect(() => {
    if (hasAutoFocused.current || !initialTargetNodeId || !layout) return;
    const target = layout.nodes.find(n => n.data.raw.id === initialTargetNodeId);
    if (!target) return;
    requestAnimationFrame(() => {
      zp.goToNode(target.x, target.y);
      hasAutoFocused.current = true;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  // ── Editing: auto-focus input when editingNodeId is set ──────────────────
  useEffect(() => {
    if (editingNodeId) {
      requestAnimationFrame(() => editingInputRef.current?.focus());
    }
  }, [editingNodeId]);

  const beginEdit = useCallback((nodeId: string, label: string) => {
    setEditingNodeId(nodeId);
    setEditingText(label);
  }, []);

  const commitEdit = useCallback(async () => {
    if (!editingNodeId) return;
    const node  = nodes.find(n => n.id === editingNodeId);
    const newLabel = editingText.trim();
    setEditingNodeId(null);
    setEditingText('');
    if (!node || newLabel === '' || newLabel === node.label) return;
    try {
      await userEditNode(editingNodeId, newLabel);
    } catch (err) {
      toast.error(`节点保存失败：${String(err)}`);
    }
  }, [editingNodeId, editingText, nodes, userEditNode]);

  // Get bounding rect of the node rect element (for floating input positioning)
  const getEditInputRect = useCallback(() => {
    if (!editingNodeId || !svgRef.current) return null;
    const el = svgRef.current.querySelector<SVGRectElement>(`rect[data-nodeid="${editingNodeId}"]`);
    if (!el) return null;
    return el.getBoundingClientRect();
  }, [editingNodeId]);

  const editRect = editingNodeId ? getEditInputRect() : null;

  // ── Event delegation on the SVG container ────────────────────────────────
  const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (zp.wasDrag()) return;

    // Source-icon click: open source quote bubble (check before data-nodeid)
    const iconEl = (e.target as Element).closest('[data-source-nodeid]');
    if (iconEl) {
      const id   = iconEl.getAttribute('data-source-nodeid')!;
      const node = nodes.find(n => n.id === id);
      if (node) onJumpToSource(node);
      return;
    }

    const nodeEl = (e.target as Element).closest('[data-nodeid]');
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-nodeid')!;
      setSelectedNodeId(prev => prev === id ? null : id);
      setCtxMenu(null);
      return;
    }

    // Click on empty space → deselect
    setSelectedNodeId(null);
    setCtxMenu(null);
  }, [zp, nodes, onJumpToSource]);

  const handleDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const nodeEl = (e.target as Element).closest('[data-nodeid]');
    if (!nodeEl) return;
    const id   = nodeEl.getAttribute('data-nodeid')!;
    const node = nodes.find(n => n.id === id);
    if (!node || node.isLocked) return;
    beginEdit(id, node.label);
  }, [nodes, beginEdit]);

  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const nodeEl = (e.target as Element).closest('[data-nodeid]');
    if (!nodeEl) return;
    e.preventDefault();
    const id   = nodeEl.getAttribute('data-nodeid')!;
    const node = nodes.find(n => n.id === id);
    if (!node) return;
    setCtxMenu({ node, x: e.clientX, y: e.clientY });
  }, [nodes]);

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="relative flex-1 min-h-0 overflow-hidden bg-background" ref={outerRef}>

      {/* Zoom/pan container */}
      <div
        ref={zp.containerRef}
        className="w-full h-full overflow-hidden"
        style={{ cursor: zp.wasDrag() ? 'grabbing' : 'grab' }}
        onPointerDown={zp.onPointerDown}
        onPointerMove={zp.onPointerMove}
        onPointerUp={zp.onPointerUp}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
      >
        <svg
          ref={svgRef}
          width="100%"
          height="100%"
          style={{ overflow: 'visible' }}
        >
          <g transform={`translate(${zp.translateX}, ${zp.translateY}) scale(${zp.scale})`}>

            {/* Edges layer (below nodes) */}
            {layout?.links.map(({ source, target }) => (
              <path
                key={`${source.data.raw.id}-${target.data.raw.id}`}
                d={buildBezierPath(source.x, source.y, target.x, target.y, direction)}
                fill="none"
                className="stroke-border/60"
                strokeWidth={source.depth === 0 ? 1.5 : 1}
              />
            ))}

            {/* Nodes layer */}
            {layout?.nodes.map(n => (
              <TreeNode
                key={n.data.raw.id}
                layoutNode={n}
                isSelected={selectedNodeId === n.data.raw.id}
                hasSentences={nodeIdsWithSentences.has(n.data.raw.id)}
              />
            ))}

          </g>
        </svg>
      </div>

      {/* Editing floating input (position: fixed, overlays the node rect) */}
      {editingNodeId && editRect && (
        <input
          ref={editingInputRef}
          value={editingText}
          onChange={e => setEditingText(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={e => {
            if (e.key === 'Enter')  { e.preventDefault(); commitEdit(); }
            if (e.key === 'Escape') { setEditingNodeId(null); setEditingText(''); }
          }}
          style={{
            position: 'fixed',
            left:     editRect.left,
            top:      editRect.top,
            width:    editRect.width,
            height:   editRect.height,
            zIndex:   50,
          }}
          className={cn(
            'px-2 text-xs bg-background border border-primary rounded',
            'outline-none focus:ring-1 focus:ring-primary',
            'text-center leading-none',
          )}
        />
      )}

      {/* Empty / loading overlay */}
      {isEmpty && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background">
          {isRunning ? (
            <>
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">正在生成脑图…</p>
            </>
          ) : (
            <div className="flex flex-col items-center gap-4 px-6 text-center">
              <p className="text-sm text-muted-foreground leading-relaxed">
                继续阅读约 30 秒，<br />本章脑图将自动解锁
              </p>
            </div>
          )}
        </div>
      )}

      {/* Right-click context menu */}
      {ctxMenu && (
        <NodeContextMenu
          node={ctxMenu.node}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          onJumpToSource={onJumpToSource}
          onBeginEdit={nodeId => {
            setCtxMenu(null);
            const node = nodes.find(n => n.id === nodeId);
            if (node) beginEdit(nodeId, node.label);
          }}
        />
      )}
    </div>
  );
}
