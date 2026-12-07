/**
 * 地图坐标与分组跟着页面挪 / 删改键（纯函数；任务 14 从界面 src/services/wiki/knowledgeMapStorage.ts 搬来，界面再导出）。
 * 三行设置：v5 按主题存的坐标（wiki_graph_layout_v5）、v4 整张地图的绝对坐标（wiki_graph_layout_v4，升级换算用）、
 * v4 配套的归属组（wiki_graph_groups_v1）。每行是 `{ [根]: … }`。
 */
import { movedRelOf, type RelMove } from './txn.js';

export const MAP_LAYOUT_V5_KEY = 'wiki_graph_layout_v5';
export const MAP_LAYOUT_V4_KEY = 'wiki_graph_layout_v4';
export const MAP_GROUPS_KEY = 'wiki_graph_groups_v1';

export interface GraphPoint {
  x: number;
  y: number;
}

export interface MapLayoutDoc {
  topics: Record<string, GraphPoint>;
  members: Record<string, Record<string, GraphPoint>>;
}

/**
 * 节点 id 改写：页面节点 `page:<rel>` 的 rel 按 map 换。map 返回新 rel = 换，null = 不动，
 * false = 这一页没了（坐标 / 分组整条丢掉）。原文节点 `book:<id>` 不受影响。
 */
export type KnowledgeRelMap = (rel: string) => string | null | false;

const PAGE_ID_PREFIX = 'page:';

function remapNodeId(id: string, map: KnowledgeRelMap): string | null | false {
  if (!id.startsWith(PAGE_ID_PREFIX)) return null;
  const to = map(id.slice(PAGE_ID_PREFIX.length));
  return typeof to === 'string' ? `${PAGE_ID_PREFIX}${to}` : to;
}

function remapGroupValue(group: string, map: KnowledgeRelMap): string {
  const at = group.indexOf(':');
  if (at === -1) return group;
  const to = remapNodeId(group.slice(at + 1), map);
  return typeof to === 'string' ? `${group.slice(0, at + 1)}${to}` : group;
}

function remapRecord<V>(record: Record<string, V>, map: KnowledgeRelMap, value: (v: V) => V): Record<string, V> | null {
  let changed = false;
  const out: Record<string, V> = {};
  for (const [id, v] of Object.entries(record)) {
    const to = remapNodeId(id, map);
    if (to === false) { changed = true; continue; }
    const key = to ?? id;
    const nextValue = value(v);
    if (key !== id || nextValue !== v) changed = true;
    // 新 id 上已经有（挪到的位置本来就有坐标）：留着它，不拿旧坐标盖
    if (key !== id && key in record) continue;
    out[key] = nextValue;
  }
  return changed ? out : null;
}

/** 一个根的 v4 坐标表按节点 id 改写；没变化原样返回 */
export function remapKnowledgeLayouts<S extends Record<string, Record<string, GraphPoint>>>(store: S, root: string, map: KnowledgeRelMap): S {
  const positions = store[root];
  if (!positions) return store;
  const next = remapRecord(positions, map, point => point);
  return next ? { ...store, [root]: next } : store;
}

/** 一个根的分组表按节点 id 改写（键与值里的主题都换）；没变化原样返回 */
export function remapKnowledgeGroups<S extends Record<string, Record<string, string>>>(store: S, root: string, map: KnowledgeRelMap): S {
  const groups = store[root];
  if (!groups) return store;
  const next = remapRecord(groups, map, group => remapGroupValue(group, map));
  return next ? { ...store, [root]: next } : store;
}

/**
 * 一个根的 v5 记录按节点 id 改写：主题落点的键、成员表外层的主题和内层的成员都换；
 * 主题没了，它的落点和整组成员一起丢掉。没变化原样返回
 */
export function remapMapLayouts<S extends Record<string, MapLayoutDoc>>(store: S, root: string, map: KnowledgeRelMap): S {
  const doc = store[root];
  if (!doc) return store;
  const topics = remapRecord(doc.topics, map, point => point);
  const members = remapRecord(doc.members, map, group => remapRecord(group, map, point => point) ?? group);
  if (!topics && !members) return store;
  return { ...store, [root]: { topics: topics ?? doc.topics, members: members ?? doc.members } };
}

/** 挪动 + 删除合成一个 KnowledgeRelMap（挪动按顺序生效；删掉的是挪完之后的位置，按前缀算） */
export function relMapOf(moves: ReadonlyArray<RelMove>, removed: readonly string[]): KnowledgeRelMap {
  return rel => {
    let cur = rel;
    for (const move of moves) cur = movedRelOf(cur, [move]) ?? cur;
    if (removed.some(gone => cur === gone || cur.startsWith(`${gone}/`))) return false;
    return cur !== rel ? cur : null;
  };
}
