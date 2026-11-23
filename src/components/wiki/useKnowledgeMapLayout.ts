import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  readKnowledgeGroups, readKnowledgeLayout, readMapLayout, saveMapLayout, UNCLASSIFIED_KEY, type MapLayoutDoc,
} from '@/services/wiki/knowledgeMapStorage';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
import { mapPlacement, strayMembers, type Placement } from '@/services/wiki/topicRegions';
import { satelliteBookOf } from '@/services/wiki/satellites';
import { GRAPH_MINOR_NODE_SIZE, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';
import i18n from '@/i18n';
import { nodeTier } from './GraphNodeGlyph';

/**
 * 喂给布局 worker 的图（不含坐标）：主题成了簇，节点带归属 / 未归类标记，三级节点的格子更小。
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
    clusters: graph.nodes.filter(n => n.type === 'question').map(n => ({ id: n.id })),
    // 卫星画在原文身上：碰到卫星的边折算成原文的边（只剩原文自己的去掉），布局才知道谁和谁挨着
    edges: graph.edges
      .map(e => ({ source: satellites.get(e.source) ?? e.source, target: satellites.get(e.target) ?? e.target }))
      .filter(e => e.source !== e.target),
  };
}

function placementFields(placement: Placement | undefined) {
  return placement?.kind === 'member' ? { cluster: placement.topic } : { unclassified: true };
}

/** 换算坐标只用得着的那部分布局输入（layoutInputOf 的结果可以直接传） */
type LayoutInput = { nodes: ReadonlyArray<{ id: string; cluster?: string }>; clusters: ReadonlyArray<{ id: string }> };

/** 节点眼下在 doc 里归哪一组：主题成员归它的主题；不在任何主题里（或主题不在图里）的归未归类，和布局 worker 同一口径 */
function groupKeys(input: LayoutInput) {
  const clusters = new Set(input.clusters.map(c => c.id));
  return new Map(input.nodes.map(n => [n.id, n.cluster && clusters.has(n.cluster) ? n.cluster : UNCLASSIFIED_KEY]));
}

/**
 * 存的坐标换成地图上的绝对坐标：主题 = 落点，成员 = 主题落点 + 相对位置，未归类照搬。
 * 只认节点**眼下**所在的那一组——换了主题的节点在新主题名下没有坐标，别的主题名下的旧条目不认，当新成员重摆
 */
export function toAbsolute(doc: MapLayoutDoc, input: LayoutInput): GraphPositions {
  const result: GraphPositions = {};
  for (const { id } of input.clusters) if (doc.topics[id]) result[id] = doc.topics[id];
  for (const [id, group] of groupKeys(input)) {
    const point = doc.members[group]?.[id];
    if (!point) continue;
    if (group === UNCLASSIFIED_KEY) { result[id] = point; continue; }
    const anchor = doc.topics[group];
    if (anchor) result[id] = { x: anchor.x + point.x, y: anchor.y + point.y };
  }
  return result;
}

/** 绝对坐标按当前归属折回成要存的样子：只收 input 里有坐标的；主题成员要它的主题也有坐标才算得出相对位置 */
export function fromAbsolute(abs: GraphPositions, input: LayoutInput): MapLayoutDoc {
  const doc: MapLayoutDoc = { topics: {}, members: {} };
  for (const { id } of input.clusters) if (abs[id]) doc.topics[id] = abs[id];
  for (const [id, group] of groupKeys(input)) {
    const point = abs[id];
    if (!point) continue;
    const anchor = group === UNCLASSIFIED_KEY ? { x: 0, y: 0 } : abs[group];
    if (!anchor) continue;
    (doc.members[group] ??= {})[id] = { x: point.x - anchor.x, y: point.y - anchor.y };
  }
  return doc;
}

/**
 * 升级换算（v4 整张地图的绝对坐标 → v5）：只带上次布局时的组（v1 归属记录）和眼下一致的节点，
 * 组变了 / 没有组记录的当新节点重摆；主题落点照搬；跑得离同主题其他成员很远的也丢掉，免得一换算就把框撑大
 */
export function migrateLayout(v4Positions: GraphPositions, v1Groups: Record<string, string>, input: LayoutInput): MapLayoutDoc {
  const abs: GraphPositions = {};
  for (const { id } of input.clusters) if (v4Positions[id]) abs[id] = v4Positions[id];
  for (const [id, group] of groupKeys(input)) {
    const expected = group === UNCLASSIFIED_KEY ? 'unclassified' : `member:${group}`;
    if (v1Groups[id] === expected && v4Positions[id]) abs[id] = v4Positions[id];
  }
  for (const id of strayMembers(input.nodes, abs)) delete abs[id];
  return fromAbsolute(abs, input);
}

export function useKnowledgeMapLayout(root: string, graph: RelationMap, canPrune: boolean, loading: boolean) {
  /** doc 是权威；positions 是它在当前图下的绝对坐标缓存（拖动改的是它，再按当前归属折回 doc） */
  const memory = useRef<{ root: string; doc: MapLayoutDoc | null; positions: GraphPositions }>({ root, doc: null, positions: {} });
  /** 本轮的布局输入：move 按它把绝对坐标折回 doc；图不完整（prunable = false）的一轮不折，doc 只认完整图 */
  const round = useRef<{ input: LayoutInput; prunable: boolean } | null>(null);
  /** 本轮开始后拖过的节点：finish 不让布局结果把它们复位 */
  const dragged = useRef(new Set<string>());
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
    if (memory.current.root !== root) memory.current = { root, doc: null, positions: {} };
    dragged.current = new Set();
    round.current = null;
    setPositions(memory.current.positions);
    setBusy(true);
    setError(null);
    setWritable(false);
    if (!loading) void (async () => {
      let doc = memory.current.doc;
      try {
        if (!doc) {
          doc = await readMapLayout(root);
          // 升级后第一次：拿 v4 的绝对坐标换算一次，落盘后就不再读老的两行
          if (!doc) {
            const [v4, groups] = await Promise.all([readKnowledgeLayout(root), readKnowledgeGroups(root)]);
            doc = migrateLayout(v4, groups, input);
          }
        }
      } catch {
        if (active()) { setBusy(false); setError(i18n.t('map:layout.readFailed')); }
        return;
      }
      if (!active()) return;
      const abs = toAbsolute(doc, input);
      round.current = { input, prunable: canPrune };
      // 图完整时缓存换成当前图下的坐标：换了主题的节点旧坐标不留在缓存里，拖动折回 doc 时不会被带进新主题
      if (canPrune) memory.current = { root, doc, positions: abs };
      setWritable(true);
      const finish = (next: GraphPositions) => {
        if (!active()) return;
        // 布局期间用户可能还在拖：本轮开始后拖过的点不能被复位；
        // 其余以 worker 结果为准——框长大后同一行的邻居要让开、新成员要和老成员一起平移，不能拿旧坐标盖回去
        const moved = Object.fromEntries([...dragged.current].flatMap(id => memory.current.positions[id] ? [[id, memory.current.positions[id]]] : []));
        const merged: GraphPositions = { ...abs, ...next, ...moved };
        const shown = Object.fromEntries(input.ids.filter(id => merged[id]).map(id => [id, merged[id]]));
        // 图还不完整（索引在加载、正在编辑的草稿、书名没读完）：归属可能判错，这一轮的坐标只拿来显示，
        // doc 不动、不落盘，否则会按错的归属记成某个主题的成员；只更新显示缓存，这时拖动才有其他节点的坐标可垫底
        if (!canPrune) {
          memory.current = { root, doc: memory.current.doc, positions: shown };
          setPositions(shown);
          setBusy(false);
          return;
        }
        const nextDoc = fromAbsolute(merged, input);
        memory.current = { root, doc: nextDoc, positions: shown };
        setPositions(shown);
        setBusy(false);
        void saveMapLayout(root, nextDoc).catch(() => { if (active()) setError(i18n.t('map:layout.saveFailed')); });
      };
      if (input.ids.every(id => abs[id])) { finish(abs); return; }
      setPositions(abs);
      try {
        worker = new Worker(new URL('../../workers/forceWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<GraphPositions>) => { worker?.terminate(); finish(event.data); };
        worker.onerror = () => {
          worker?.terminate();
          if (active()) { setBusy(false); setError(i18n.t('map:layout.computeFailed')); }
        };
        const { ids: _ids, ...message } = input;
        worker.postMessage({ ...message, positions: abs });
      } catch {
        if (active()) { setBusy(false); setError(i18n.t('map:layout.computeFailed')); }
      }
    })();
    return () => { generation.current++; worker?.terminate(); };
  }, [root, shape, canPrune, loading, retry]); // eslint-disable-line react-hooks/exhaustive-deps -- input 随 shape 一起变

  /** 挪一个或多个节点（拖整块主题框时主题落点和成员一起挪，相对位置不变）：只产生一次状态更新 */
  const moveMany = useCallback((updates: GraphPositions) => {
    const previous = memory.current.root === root ? memory.current : { root, doc: null, positions: {} };
    const next = { ...previous.positions, ...updates };
    const now = round.current;
    memory.current = { root, doc: now?.prunable ? fromAbsolute(next, now.input) : previous.doc, positions: next };
    for (const id of Object.keys(updates)) dragged.current.add(id);
    setPositions(next);
  }, [root]);

  const move = useCallback((id: string, x: number, y: number) => moveMany({ [id]: { x, y } }), [moveMany]);

  const save = useCallback(() => {
    const doc = memory.current.doc;
    if (!writable || !canPrune || memory.current.root !== root || !doc) return;
    const task = generation.current;
    void saveMapLayout(root, doc)
      .then(() => { if (task === generation.current) setError(null); })
      .catch(() => { if (task === generation.current) setError(i18n.t('map:layout.saveFailed')); });
  }, [root, canPrune, writable]);

  const currentRoot = memory.current.root === root;
  return { positions: currentRoot ? positions : {}, busy: busy || !currentRoot, error, move, moveMany, save, retry: () => setRetry(n => n + 1) };
}
