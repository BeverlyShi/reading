import { useCallback, useMemo, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  type Node,
  type Edge,
  type NodeMouseHandler,
  type NodeTypes,
  type EdgeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { EntityNode }       from './nodes/EntityNode';
import { ConceptNode }      from './nodes/ConceptNode';
import { EventNode }        from './nodes/EventNode';
import { ClaimNode }        from './nodes/ClaimNode';
import { CentripetalEdge }  from './edges/CentripetalEdge';
import { LateralEdge }      from './edges/LateralEdge';
import { LayoutSwitcher }   from './controls/LayoutSwitcher';
import type { KGNodeData, KGEdgeData } from '@/services/kgRender/rfAdapter';

const NODE_TYPES: NodeTypes = {
  entity:  EntityNode as NodeTypes[string],
  concept: ConceptNode as NodeTypes[string],
  event:   EventNode as NodeTypes[string],
  claim:   ClaimNode as NodeTypes[string],
};

const EDGE_TYPES: EdgeTypes = {
  centripetalEdge: CentripetalEdge as EdgeTypes[string],
  lateralEdge:     LateralEdge as EdgeTypes[string],
};

type LayoutType = 'tree' | 'flow' | 'bubble';

interface KGCanvasProps {
  nodes: Node<KGNodeData>[];
  edges: Edge<KGEdgeData>[];
  currentLayout: LayoutType;
  layoutLoading: boolean;
  onLayoutChange: (type: LayoutType) => void;
  onHoverChange: (nodeId: string | null) => void;
}

export function KGCanvas({
  nodes,
  edges,
  currentLayout,
  layoutLoading,
  onLayoutChange,
  onHoverChange,
}: KGCanvasProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const handleNodeMouseEnter: NodeMouseHandler = useCallback((_e, node) => {
    setHoveredNodeId(node.id);
    onHoverChange(node.id);
  }, [onHoverChange]);

  const handleNodeMouseLeave: NodeMouseHandler = useCallback(() => {
    setHoveredNodeId(null);
    onHoverChange(null);
  }, [onHoverChange]);

  // hoveredNodeId 仅用于调试；实际 opacity 已由 rfAdapter.toRFEdges 计算在 edge.style 中
  void hoveredNodeId;

  const proOptions = useMemo(() => ({ hideAttribution: true }), []);

  return (
    <div className="relative w-full h-full">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodeMouseEnter={handleNodeMouseEnter}
        onNodeMouseLeave={handleNodeMouseLeave}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        minZoom={0.2}
        maxZoom={3}
        proOptions={proOptions}
      >
        <Background gap={20} color="#e5e7eb" />
        <Controls showInteractive={false} />
      </ReactFlow>

      {/* 布局切换控件 */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10">
        <LayoutSwitcher
          current={currentLayout}
          loading={layoutLoading}
          onChange={onLayoutChange}
        />
      </div>

      {/* 布局计算中遮罩 */}
      {layoutLoading && (
        <div className="absolute inset-0 bg-white/60 flex items-center justify-center z-20">
          <div className="flex flex-col items-center gap-2">
            <div className="w-5 h-5 rounded-full border-2 border-muted-foreground/20 border-t-primary animate-spin" />
            <span className="text-[11px] text-muted-foreground">布局计算中…</span>
          </div>
        </div>
      )}
    </div>
  );
}
