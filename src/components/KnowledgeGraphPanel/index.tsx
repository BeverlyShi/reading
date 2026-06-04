import { useCallback, useEffect, useRef, useState } from 'react';
import type { Node, Edge } from '@xyflow/react';
import { Network } from 'lucide-react';

import { buildGraphData, type GraphData } from '@/services/kgRender/graphBuilder';
import { planLayout, type LayoutPlan } from '@/services/kgRender/layoutPlanner';
import { computeLayout } from '@/services/kgRender/elkLayout';
import { toRFNodes, toRFEdges, type KGNodeData, type KGEdgeData } from '@/services/kgRender/rfAdapter';
import { KGCanvas } from './KGCanvas';

type LayoutType = 'tree' | 'flow' | 'bubble';

interface KnowledgeGraphPanelProps {
  bookId: string;
}

export function KnowledgeGraphPanel({ bookId }: KnowledgeGraphPanelProps) {
  const [rfNodes, setRfNodes]             = useState<Node<KGNodeData>[]>([]);
  const [rfEdges, setRfEdges]             = useState<Edge<KGEdgeData>[]>([]);
  const [currentLayout, setCurrentLayout] = useState<LayoutType>('bubble');
  const [loading, setLoading]             = useState(true);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [error, setError]                 = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  // 缓存 graphData 和 plan，布局切换时直接复用
  const graphDataRef = useRef<GraphData | null>(null);
  const planRef      = useRef<LayoutPlan | null>(null);

  // 初次加载：全链路
  useEffect(() => {
    if (!bookId) return;
    let cancelled = false;

    (async () => {
      setLoading(true);
      setError(null);
      try {
        const graphData = await buildGraphData(bookId);
        if (cancelled) return;

        if (graphData.nodes.length === 0) {
          setLoading(false);
          return;
        }

        graphDataRef.current = graphData;

        const plan = await planLayout(bookId, graphData);
        if (cancelled) return;

        planRef.current = plan;
        setCurrentLayout(plan.layout_type);

        const layout = await computeLayout(graphData, plan);
        if (cancelled) return;

        setRfNodes(toRFNodes(graphData, layout));
        setRfEdges(toRFEdges(graphData, layout, null));
      } catch (err) {
        if (!cancelled) setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [bookId]);

  // 布局切换：跳过 LLM，直接重算 ELK
  const handleLayoutChange = useCallback(async (newType: LayoutType) => {
    const graphData = graphDataRef.current;
    const plan      = planRef.current;
    if (!graphData || !plan) return;

    setLayoutLoading(true);
    try {
      const overridePlan: LayoutPlan = {
        ...plan,
        layout_type: newType,
        tree_structure: newType === 'bubble' ? [] : plan.tree_structure,
      };
      const layout = await computeLayout(graphData, overridePlan);
      setCurrentLayout(newType);
      setRfNodes(toRFNodes(graphData, layout));
      setRfEdges(toRFEdges(graphData, layout, hoveredNodeId));
    } catch {
      // 切换失败时保持当前布局
    } finally {
      setLayoutLoading(false);
    }
  }, [hoveredNodeId]);

  // hover 变化时重新计算边的 opacity
  const handleHoverChange = useCallback((nodeId: string | null) => {
    setHoveredNodeId(nodeId);
    const graphData = graphDataRef.current;
    if (!graphData) return;
    // 仅更新 edges 的 style，不重新布局
    setRfEdges(prev =>
      prev.map(edge => {
        const isLateral = edge.data?.isLateral ?? false;
        if (!isLateral) return edge;
        const isVisible =
          nodeId !== null && (edge.source === nodeId || edge.target === nodeId);
        return {
          ...edge,
          style: { ...edge.style, opacity: isVisible ? 1 : 0 },
        };
      }),
    );
  }, []);

  // ── 渲染 ──────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground/50">
        <div className="w-6 h-6 rounded-full border-2 border-muted-foreground/15 border-t-primary/50 animate-spin" />
        <span className="text-[12px]">正在生成知识图谱…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 px-6 text-center">
        <span className="text-[12px] text-destructive/70">图谱加载失败</span>
        <span className="text-[11px] text-muted-foreground/50">{error}</span>
      </div>
    );
  }

  if (rfNodes.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 select-none pointer-events-none">
        <Network className="w-8 h-8 text-muted-foreground/20" />
        <span className="text-[12px] text-muted-foreground/40">
          知识图谱尚未生成，继续阅读后将自动出现
        </span>
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      <KGCanvas
        nodes={rfNodes}
        edges={rfEdges}
        currentLayout={currentLayout}
        layoutLoading={layoutLoading}
        onLayoutChange={handleLayoutChange}
        onHoverChange={handleHoverChange}
      />
    </div>
  );
}
