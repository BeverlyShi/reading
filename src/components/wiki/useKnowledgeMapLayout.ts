import { useCallback, useEffect, useRef, useState } from 'react';
import { readKnowledgeLayout, saveKnowledgeLayout } from '@/services/wiki/knowledgeMapStorage';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
import { orphanNodes, regionAssignment } from '@/services/wiki/topicRegions';
import { satelliteBookOf } from '@/services/wiki/satellites';
import { GRAPH_MINOR_NODE_SIZE, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';
import i18n from '@/i18n';
import { nodeTier } from './GraphNodeGlyph';

/**
 * 喂给布局 worker 的图（不含坐标）：主题成了簇，节点带归属与孤立标记，三级节点的格子更小。
 * 卫星（摘录）不进布局、坐标由原文派生，但归属与孤立按**完整图**判断——
 * 只被别的原文的总结引用的书不算孤立，画出来才和连线一致
 */
export function layoutInputOf(graph: RelationMap) {
  const assigned = regionAssignment(graph);
  const orphans = orphanNodes(graph);
  const satellites = satelliteBookOf(graph);
  const layoutNodes = graph.nodes.filter(n => n.type !== 'question' && !satellites.has(n.id));
  return {
    /** 参与布局的全部 id（节点 + 主题）：判断「都有坐标」与清理失效坐标都按它 */
    ids: [...layoutNodes.map(n => n.id), ...graph.nodes.filter(n => n.type === 'question').map(n => n.id)],
    nodes: layoutNodes.map(n => ({
      id: n.id,
      width: nodeTier(n.type) === 3 ? GRAPH_MINOR_NODE_SIZE : GRAPH_NODE_WIDTH,
      height: nodeTier(n.type) === 3 ? GRAPH_MINOR_NODE_SIZE : GRAPH_NODE_HEIGHT,
      ...(assigned.has(n.id) ? { cluster: assigned.get(n.id) } : {}),
      ...(orphans.has(n.id) ? { orphan: true } : {}),
    })),
    clusters: graph.nodes.filter(n => n.type === 'question').map(n => ({ id: n.id })),
    // 卫星画在原文身上：碰到卫星的边折算成原文的边（只剩原文自己的去掉），布局才知道谁和谁挨着
    edges: graph.edges
      .map(e => ({ source: satellites.get(e.source) ?? e.source, target: satellites.get(e.target) ?? e.target }))
      .filter(e => e.source !== e.target),
  };
}

export function useKnowledgeMapLayout(root: string, graph: RelationMap, canPrune: boolean, loading: boolean) {
  const memory = useRef<{ root: string; positions: GraphPositions }>({ root, positions: {} });
  const generation = useRef(0);
  const [positions, setPositions] = useState<GraphPositions>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [writable, setWritable] = useState(false);

  useEffect(() => {
    const task = ++generation.current;
    let worker: Worker | undefined;
    const active = () => task === generation.current;
    if (memory.current.root !== root) memory.current = { root, positions: {} };
    setPositions(memory.current.positions);
    setBusy(true);
    setError(null);
    setWritable(false);
    if (!loading) void (async () => {
      let stored: GraphPositions;
      try {
        stored = await readKnowledgeLayout(root);
      } catch {
        if (active()) { setBusy(false); setError(i18n.t('map:layout.readFailed')); }
        return;
      }
      if (!active()) return;
      const previous = { ...stored, ...memory.current.positions };
      const input = layoutInputOf(graph);
      setWritable(true);
      const finish = (next: GraphPositions) => {
        if (!active()) return;
        // 增量布局期间可能仍有已开始的拖动；worker 只补新点，不能复位用户的新位置。
        const merged = { ...previous, ...next, ...memory.current.positions };
        memory.current = { root, positions: canPrune
          ? Object.fromEntries(input.ids.filter(id => merged[id]).map(id => [id, merged[id]]))
          : merged };
        setPositions(memory.current.positions);
        setBusy(false);
        void saveKnowledgeLayout(root, memory.current.positions, input.ids, canPrune)
          .catch(() => { if (active()) setError(i18n.t('map:layout.saveFailed')); });
      };
      if (input.ids.every(id => previous[id])) { finish(previous); return; }
      setPositions(previous);
      try {
        worker = new Worker(new URL('../../workers/forceWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<GraphPositions>) => { worker?.terminate(); finish(event.data); };
        worker.onerror = () => {
          worker?.terminate();
          if (active()) { setBusy(false); setError(i18n.t('map:layout.computeFailed')); }
        };
        const { ids: _ids, ...message } = input;
        worker.postMessage({ ...message, positions: previous });
      } catch {
        if (active()) { setBusy(false); setError(i18n.t('map:layout.computeFailed')); }
      }
    })();
    return () => { generation.current++; worker?.terminate(); };
  }, [root, graph, canPrune, loading, retry]);

  const move = useCallback((id: string, x: number, y: number) => {
    const next = { ...memory.current.positions, [id]: { x, y } };
    memory.current = { root, positions: next };
    setPositions(next);
  }, [root]);

  /** 一次挪多个节点（拖整块主题框）：只产生一次状态更新 */
  const moveMany = useCallback((updates: GraphPositions) => {
    const next = { ...memory.current.positions, ...updates };
    memory.current = { root, positions: next };
    setPositions(next);
  }, [root]);

  const save = useCallback(() => {
    if (!writable || memory.current.root !== root) return;
    const task = generation.current;
    void saveKnowledgeLayout(root, memory.current.positions, layoutInputOf(graph).ids, canPrune)
      .then(() => { if (task === generation.current) setError(null); })
      .catch(() => { if (task === generation.current) setError(i18n.t('map:layout.saveFailed')); });
  }, [root, graph, canPrune, writable]);

  const currentRoot = memory.current.root === root;
  return { positions: currentRoot ? positions : {}, busy: busy || !currentRoot, error, move, moveMany, save, retry: () => setRetry(n => n + 1) };
}
