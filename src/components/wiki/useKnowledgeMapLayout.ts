import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  readKnowledgeGroups, readKnowledgeLayout, saveKnowledgeGroups, saveKnowledgeLayout, type KnowledgeGroups,
} from '@/services/wiki/knowledgeMapStorage';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
import { mapPlacement, strayMembers, type Placement } from '@/services/wiki/topicRegions';
import { satelliteBookOf } from '@/services/wiki/satellites';
import { GRAPH_MINOR_NODE_SIZE, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';
import i18n from '@/i18n';
import { nodeTier } from './GraphNodeGlyph';

/** 归属组：记住上次布局时节点在哪一组，组变了就重新摆 */
const groupOf = (placement: Placement | undefined) =>
  !placement ? 'between' : placement.kind === 'member' || placement.kind === 'near' ? `${placement.kind}:${placement.topic}` : placement.kind;

/**
 * 喂给布局 worker 的图（不含坐标）：主题成了簇，节点带归属 / 贴靠 / 未归类标记，三级节点的格子更小。
 * 卫星（摘录）不进布局、坐标由原文派生，但归属按**完整图**判断（mapPlacement）——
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
  // 有组记录时，有坐标却没有组的也重排：不知道这个坐标是按什么归属算的，留着可能把主题框撑大
  const upgrading = Object.keys(previous).length === 0;
  for (const [id, group] of Object.entries(current)) {
    const old = previous[id];
    if (old === undefined ? !upgrading || !group.startsWith('member:') : old !== group) stale.add(id);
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
  // 布局只看这份输入：改状态、改标题这类不动点线与归属的改动也会换出新图对象，按对象身份重跑就是白读盘、白排、白写盘
  const input = useMemo(() => layoutInputOf(graph), [graph]);
  const shape = useMemo(() => JSON.stringify(input), [input]);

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
        if (active()) { setBusy(false); setError(i18n.t('map:layout.readFailed')); }
        return;
      }
      if (!active()) return;
      // 索引没加载完（canPrune = false）时图不完整，归属可能判错：不按组丢坐标、也不记组，等完整图再说
      const stale = canPrune ? [
        ...staleIds({ ...storedGroups, ...memory.current.groups }, input.groups),
        // 坐标跑得离同主题其他成员很远的，也重摆，否则主题框一直被它撑着
        ...strayMembers(input.nodes, { ...stored, ...memory.current.positions }),
      ] : [];
      memory.current = { ...memory.current, positions: without(memory.current.positions, stale) };
      const previous = without({ ...stored, ...memory.current.positions }, stale);
      /** 本轮开始时的内存坐标：finish 只让这之后拖过的点盖住新布局 */
      const startPositions = memory.current.positions;
      setWritable(true);
      const finish = (next: GraphPositions) => {
        if (!active()) return;
        // 布局期间用户可能还在拖：本轮开始后拖过的点（move 每次都换新对象）不能被复位；
        // 其余以 worker 结果为准——框长大后同一行的邻居要让开、新成员要和老成员一起平移，不能拿内存里的旧坐标盖回去
        const dragged = Object.fromEntries(Object.entries(memory.current.positions).filter(([id, p]) => startPositions[id] !== p));
        const merged = { ...previous, ...next, ...dragged };
        // 图还不完整（索引在加载、正在编辑的草稿、书名没读完）：归属可能判错，这一轮的坐标只拿来显示，
        // 不进记忆、不落盘。坐标和算它用的归属必须一起存，否则以后会被当成主题成员的坐标钉住
        if (!canPrune) {
          setPositions(merged);
          setBusy(false);
          return;
        }
        memory.current = {
          root,
          positions: Object.fromEntries(input.ids.filter(id => merged[id]).map(id => [id, merged[id]])),
          groups: input.groups,
        };
        setPositions(memory.current.positions);
        setBusy(false);
        void Promise.all([
          saveKnowledgeLayout(root, memory.current.positions, input.ids, true),
          saveKnowledgeGroups(root, memory.current.groups, input.ids, true),
        ]).catch(() => { if (active()) setError(i18n.t('map:layout.saveFailed')); });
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
        const { ids: _ids, groups: _groups, ...message } = input;
        worker.postMessage({ ...message, positions: previous });
      } catch {
        if (active()) { setBusy(false); setError(i18n.t('map:layout.computeFailed')); }
      }
    })();
    return () => { generation.current++; worker?.terminate(); };
  }, [root, shape, canPrune, loading, retry]); // eslint-disable-line react-hooks/exhaustive-deps -- input 随 shape 一起变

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
    const { ids, nodes } = input;
    // 拖到离主题其他节点很远的地方：不撑大主题框，重新摆回框里
    if (canPrune && strayMembers(nodes, memory.current.positions).length > 0) {
      setRetry(n => n + 1);
      return;
    }
    void Promise.all([
      saveKnowledgeLayout(root, memory.current.positions, ids, canPrune),
      saveKnowledgeGroups(root, memory.current.groups, ids, canPrune),
    ]).then(() => { if (task === generation.current) setError(null); })
      .catch(() => { if (task === generation.current) setError(i18n.t('map:layout.saveFailed')); });
  }, [root, input, canPrune, writable]);

  const currentRoot = memory.current.root === root;
  return { positions: currentRoot ? positions : {}, busy: busy || !currentRoot, error, move, moveMany, save, retry: () => setRetry(n => n + 1) };
}
