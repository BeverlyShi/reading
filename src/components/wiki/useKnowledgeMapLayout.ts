import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readKnowledgeGroups, readKnowledgeLayout, saveKnowledgeGroups, saveKnowledgeLayout, type KnowledgeGroups,
} from '@/services/wiki/knowledgeMapStorage';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
import { mapPlacement, type Placement } from '@/services/wiki/topicRegions';
import { satelliteBookOf } from '@/services/wiki/satellites';
import { GRAPH_MINOR_NODE_SIZE, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';
import { nodeTier } from './GraphNodeGlyph';

/** 归属组：记住上次布局时节点在哪一组，组变了就重新摆 */
const groupOf = (placement: Placement | undefined) =>
  !placement ? 'between' : placement.kind === 'member' || placement.kind === 'near' ? `${placement.kind}:${placement.topic}` : placement.kind;

/**
 * 喂给布局 worker 的图（不含坐标）：主题成了簇，节点带归属 / 贴靠 / 未归类标记，三级节点的格子更小。
 * 卫星（内容总结 / 摘录）不进布局、坐标由原文派生，但归属按**完整图**判断（mapPlacement）——
 * 只被别的原文的总结引用的书也算连着，画出来才和连线一致
 */
export function layoutInputOf(graph: RelationMap) {
  const placements = mapPlacement(graph);
  const satellites = satelliteBookOf(graph);
  const layoutNodes = graph.nodes.filter(n => n.type !== 'question' && !satellites.has(n.id));
  return {
    /** 参与布局的全部 id（节点 + 主题）：判断「都有坐标」与清理失效坐标都按它 */
    ids: [...layoutNodes.map(n => n.id), ...graph.nodes.filter(n => n.type === 'question').map(n => n.id)],
    nodes: layoutNodes.map(n => ({
      id: n.id,
      width: nodeTier(n.type) === 3 ? GRAPH_MINOR_NODE_SIZE : GRAPH_NODE_WIDTH,
      height: nodeTier(n.type) === 3 ? GRAPH_MINOR_NODE_SIZE : GRAPH_NODE_HEIGHT,
      ...placementFields(placements.get(n.id)),
    })),
    /** 参与布局的节点（不含主题）各自的归属组 */
    groups: Object.fromEntries(layoutNodes.map(n => [n.id, groupOf(placements.get(n.id))])) as KnowledgeGroups,
    clusters: graph.nodes.filter(n => n.type === 'question').map(n => ({ id: n.id })),
    // 卫星画在原文身上：碰到卫星的边折算成原文的边（只剩原文自己的去掉），布局才知道谁和谁挨着
    edges: graph.edges
      .map(e => ({ source: satellites.get(e.source) ?? e.source, target: satellites.get(e.target) ?? e.target }))
      .filter(e => e.source !== e.target),
  };
}

function placementFields(placement: Placement | undefined) {
  if (placement?.kind === 'member') return { cluster: placement.topic };
  if (placement?.kind === 'near') return { near: placement.topic };
  if (placement?.kind === 'unclassified') return { unclassified: true };
  return {};
}

const UNCLASSIFIED = 'unclassified';

/**
 * 归属变了的节点要丢掉旧坐标、当新节点重排：组变了的；没有旧组（升级后第一次）且不是主题成员的（散在沟槽里的一次性归位，
 * 成员保留坐标不打乱已有框）；只要有节点进出「未归类」，整个未归类网格重排
 */
function staleIds(previous: KnowledgeGroups, current: KnowledgeGroups): string[] {
  const stale = new Set<string>();
  let regrid = false;
  for (const [id, group] of Object.entries(current)) {
    const old = previous[id];
    if (old === undefined ? !group.startsWith('member:') : old !== group) stale.add(id);
    if ((old === UNCLASSIFIED) !== (group === UNCLASSIFIED)) regrid = true;
  }
  if (regrid) for (const [id, group] of Object.entries(current)) if (group === UNCLASSIFIED) stale.add(id);
  return [...stale];
}

const without = (positions: GraphPositions, ids: string[]) => {
  if (!ids.some(id => positions[id])) return positions;
  const next = { ...positions };
  for (const id of ids) delete next[id];
  return next;
};

export function useKnowledgeMapLayout(root: string, graph: RelationMap, canPrune: boolean, loading: boolean) {
  const memory = useRef<{ root: string; positions: GraphPositions; groups: KnowledgeGroups }>({ root, positions: {}, groups: {} });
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
    if (memory.current.root !== root) memory.current = { root, positions: {}, groups: {} };
    setPositions(memory.current.positions);
    setBusy(true);
    setError(null);
    setWritable(false);
    if (!loading) void (async () => {
      let stored: GraphPositions;
      let storedGroups: KnowledgeGroups;
      try {
        [stored, storedGroups] = await Promise.all([readKnowledgeLayout(root), readKnowledgeGroups(root)]);
      } catch {
        if (active()) { setBusy(false); setError('地图位置读取失败，请重试；原位置不会被覆盖。'); }
        return;
      }
      if (!active()) return;
      const input = layoutInputOf(graph);
      const stale = staleIds({ ...storedGroups, ...memory.current.groups }, input.groups);
      memory.current = { ...memory.current, positions: without(memory.current.positions, stale) };
      const previous = without({ ...stored, ...memory.current.positions }, stale);
      setWritable(true);
      const finish = (next: GraphPositions) => {
        if (!active()) return;
        // 增量布局期间可能仍有已开始的拖动；worker 只补新点，不能复位用户的新位置。
        const merged = { ...previous, ...next, ...memory.current.positions };
        memory.current = {
          root,
          positions: canPrune ? Object.fromEntries(input.ids.filter(id => merged[id]).map(id => [id, merged[id]])) : merged,
          groups: canPrune ? input.groups : { ...memory.current.groups, ...input.groups },
        };
        setPositions(memory.current.positions);
        setBusy(false);
        void Promise.all([
          saveKnowledgeLayout(root, memory.current.positions, input.ids, canPrune),
          saveKnowledgeGroups(root, memory.current.groups, input.ids, canPrune),
        ]).catch(() => { if (active()) setError('位置未保存，请重试。'); });
      };
      if (input.ids.every(id => previous[id])) { finish(previous); return; }
      setPositions(previous);
      try {
        worker = new Worker(new URL('../../workers/forceWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<GraphPositions>) => { worker?.terminate(); finish(event.data); };
        worker.onerror = () => {
          worker?.terminate();
          if (active()) { setBusy(false); setError('地图布局计算失败，请重试。'); }
        };
        const { ids: _ids, groups: _groups, ...message } = input;
        worker.postMessage({ ...message, positions: previous });
      } catch {
        if (active()) { setBusy(false); setError('地图布局计算失败，请重试。'); }
      }
    })();
    return () => { generation.current++; worker?.terminate(); };
  }, [root, graph, canPrune, loading, retry]);

  const move = useCallback((id: string, x: number, y: number) => {
    const next = { ...memory.current.positions, [id]: { x, y } };
    memory.current = { root, positions: next, groups: memory.current.root === root ? memory.current.groups : {} };
    setPositions(next);
  }, [root]);

  /** 一次挪多个节点（拖整块主题框）：只产生一次状态更新 */
  const moveMany = useCallback((updates: GraphPositions) => {
    const next = { ...memory.current.positions, ...updates };
    memory.current = { root, positions: next, groups: memory.current.root === root ? memory.current.groups : {} };
    setPositions(next);
  }, [root]);

  const save = useCallback(() => {
    if (!writable || memory.current.root !== root) return;
    const task = generation.current;
    const { ids } = layoutInputOf(graph);
    void Promise.all([
      saveKnowledgeLayout(root, memory.current.positions, ids, canPrune),
      saveKnowledgeGroups(root, memory.current.groups, ids, canPrune),
    ]).then(() => { if (task === generation.current) setError(null); })
      .catch(() => { if (task === generation.current) setError('位置未保存，请重试。'); });
  }, [root, graph, canPrune, writable]);

  const currentRoot = memory.current.root === root;
  return { positions: currentRoot ? positions : {}, busy: busy || !currentRoot, error, move, moveMany, save, retry: () => setRetry(n => n + 1) };
}
