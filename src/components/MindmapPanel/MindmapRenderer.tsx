import { useEffect, useRef, useState } from 'react';
import MindElixir from 'mind-elixir';
import 'mind-elixir/style.css';
import type { MindElixirInstance, MindElixirData, NodeObj } from 'mind-elixir';
import { toast } from 'sonner';
import { useMindmapStore } from '@/stores/mindmapStore';
import { NodeContextMenu } from './NodeContextMenu';
import type { MindmapNode } from '@/types/mindmap';

// Narrowed subset of the mind-elixir bus Operation we handle
type BusOperation = { name: string; obj?: NodeObj; origin?: unknown; objs?: NodeObj[] };

function isBusOperation(v: unknown): v is BusOperation {
  return typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>).name === 'string';
}

interface MindmapRendererProps {
  onJumpToSource: (node: MindmapNode) => void;
}

// ── Data conversion ────────────────────────────────────────────────────────

function flatToMindElixirData(nodes: MindmapNode[]): MindElixirData | null {
  if (nodes.length === 0) return null;

  const root = nodes.find(n => n.nodeType === 'core_claim' && !n.parentId);
  if (!root) {
    const fallback = nodes[0];
    if (!fallback) return null;
    return buildTree(nodes, fallback.id);
  }
  return buildTree(nodes, root.id);
}

function buildTree(nodes: MindmapNode[], rootId: string): MindElixirData {
  const byId = new Map(nodes.map(n => [n.id, n]));

  function toNodeObj(id: string): NodeObj {
    const n = byId.get(id)!;
    const children = nodes
      .filter(c => c.parentId === id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(c => toNodeObj(c.id));
    return {
      id: n.id,
      topic: n.label,
      children: children.length > 0 ? children : undefined,
    };
  }

  return { nodeData: toNodeObj(rootId) };
}

// ── Component ──────────────────────────────────────────────────────────────

export function MindmapRenderer({ onJumpToSource }: MindmapRendererProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mindRef      = useRef<MindElixirInstance | null>(null);

  // Suppress the store→mind-elixir refresh triggered by our own finishEdit
  const suppressNextRefreshRef = useRef(false);
  const prevNodesRef = useRef<MindmapNode[]>([]);

  const nodes        = useMindmapStore(s => s.nodes);
  const userEditNode = useMindmapStore(s => s.userEditNode);

  // ── Context menu state ─────────────────────────────────────────────────
  const [ctxMenu, setCtxMenu] = useState<{ node: MindmapNode; x: number; y: number } | null>(null);

  // ── Init mind-elixir once ──────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    const mind = new MindElixir({
      el: containerRef.current,
      direction: MindElixir.SIDE,
      editable: true,
      contextMenu: false,
      toolBar: false,
      keypress: false,
      before: {
        // Route structural operations through our store; prevent built-in shortcuts
        addChild: () => false,
        insertSibling: () => false,
        copyNode: () => false,
        removeNodes: () => false,
      },
    }) as unknown as MindElixirInstance;

    const initialData = flatToMindElixirData(nodes);
    if (initialData) {
      mind.init(initialData);
    } else {
      mind.init({ nodeData: { id: 'root', topic: '加载中…' } });
    }

    // ── finishEdit: user edited a node label inline ────────────────────
    mind.bus.addListener('operation', (op: unknown) => {
      if (!isBusOperation(op)) return;
      if (op.name !== 'finishEdit' || !op.obj) return;
      if (op.obj.topic === op.origin) return; // no change
      suppressNextRefreshRef.current = true;
      userEditNode(op.obj.id, op.obj.topic).catch(err => {
        suppressNextRefreshRef.current = false;
        toast.error(`节点保存失败：${String(err)}`);
      });
    });

    // ── showContextMenu: right-click → our custom menu ─────────────────
    mind.bus.addListener('showContextMenu', (e: MouseEvent) => {
      const currentNode = mind.currentNode;
      if (!currentNode) return;
      const nodeId = currentNode.getAttribute('data-nodeid') ?? currentNode.id;
      const storeNode = useMindmapStore.getState().nodes.find(n => n.id === nodeId);
      if (!storeNode) return;
      e.preventDefault();
      setCtxMenu({ node: storeNode, x: e.clientX, y: e.clientY });
    });

    // ── beginEdit: triggered by NodeContextMenu via custom DOM event ───
    function onBeginEdit(e: Event) {
      const id = (e as CustomEvent<string>).detail;
      const el = mind.findEle(id);
      if (el) mind.beginEdit(el);
    }
    document.addEventListener('mindmap:beginEdit', onBeginEdit);

    mindRef.current = mind;

    return () => {
      document.removeEventListener('mindmap:beginEdit', onBeginEdit);
      mind.destroy();
      mindRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentional: init once; node changes handled by diff effect below

  // ── Sync store nodes → mind-elixir ────────────────────────────────────
  useEffect(() => {
    const mind = mindRef.current;
    if (!mind) return;

    if (suppressNextRefreshRef.current) {
      suppressNextRefreshRef.current = false;
      prevNodesRef.current = nodes;
      return;
    }

    const prev = prevNodesRef.current;
    prevNodesRef.current = nodes;

    const prevMap = new Map(prev.map(n => [n.id, n]));
    const curIds  = new Set(nodes.map(n => n.id));

    const hasAdded   = nodes.some(n => !prevMap.has(n.id));
    const hasRemoved = prev.some(n => !curIds.has(n.id));
    const hasEdited  = nodes.some(n => {
      const p = prevMap.get(n.id);
      return p !== undefined && p.label !== n.label;
    });

    if (!hasAdded && !hasRemoved && !hasEdited) return;

    const data = flatToMindElixirData(nodes);
    if (data) mind.refresh(data);
  }, [nodes]);

  return (
    <div className="relative flex-1 min-h-0 overflow-hidden">
      <div ref={containerRef} className="w-full h-full" />
      {ctxMenu && (
        <NodeContextMenu
          node={ctxMenu.node}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          onJumpToSource={onJumpToSource}
        />
      )}
    </div>
  );
}
