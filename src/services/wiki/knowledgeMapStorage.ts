import { getDb } from '@/services/db';
import i18n from '@/i18n';
import type { GraphPoint, GraphPositions } from './relationMapTypes';

let writes: Promise<void> = Promise.resolve();

function saveSetting(key: string, value: unknown) {
  return getDb().then(db => db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, JSON.stringify(value)],
  ));
}

const isPoint = (point: unknown): point is GraphPoint => !!point && typeof point === 'object' && 'x' in point && 'y' in point
  && Number.isFinite(point.x) && Number.isFinite(point.y);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * v5：坐标属于主题。每个主题存自己的落点，成员存相对这个落点的位置——节点换了主题，在新主题名下没有坐标，
 * 只能当新成员重摆，不会带着旧位置进来把框撑大。未归类的节点存绝对坐标。
 * （v2 力导打包 → v3 行列流式 → v4 整张地图的绝对坐标 + 另一行的归属组 → v5 按主题存）
 */
const MAP_KEY = 'wiki_graph_layout_v5';
/** members 里未归类节点那一组的键 */
export const UNCLASSIFIED_KEY = '__unclassified__';
export interface MapLayoutDoc {
  /** 主题节点 id → 它的落点（regionAnchor，与主题在地图上的坐标同一口径） */
  topics: Record<string, GraphPoint>;
  /** 主题节点 id（或 UNCLASSIFIED_KEY）→ 成员节点 id → 相对该主题落点的位置；未归类存绝对坐标 */
  members: Record<string, Record<string, GraphPoint>>;
}
type MapStore = Record<string, MapLayoutDoc>;

export function parseMapLayouts(value: string | null): MapStore {
  if (value === null) return {};
  const parsed: unknown = JSON.parse(value);
  const invalid = () => new Error(i18n.t('map:storage.invalidLayout'));
  if (!isRecord(parsed)) throw invalid();
  for (const doc of Object.values(parsed)) {
    if (!isRecord(doc) || !isRecord(doc.topics) || !isRecord(doc.members)) throw invalid();
    for (const point of Object.values(doc.topics)) if (!isPoint(point)) throw invalid();
    for (const group of Object.values(doc.members)) {
      if (!isRecord(group)) throw invalid();
      for (const point of Object.values(group)) if (!isPoint(point)) throw invalid();
    }
  }
  return parsed as MapStore;
}

async function readMapStore(): Promise<MapStore> {
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [MAP_KEY]);
  return parseMapLayouts(rows[0]?.value ?? null);
}

/** 这个根还没有 v5 记录（升级后第一次）返回 null，调用方拿 v4 换算一次 */
export async function readMapLayout(root: string): Promise<MapLayoutDoc | null> {
  await writes;
  return (await readMapStore())[root] ?? null;
}

/** 整份替换这个根的记录。整个 JSON 共用一行，串行读改写，避免不同根目录的延迟保存互相覆盖 */
export function saveMapLayout(root: string, doc: MapLayoutDoc): Promise<void> {
  const snapshot = structuredClone(doc);
  const next = writes.then(async () => {
    const store = await readMapStore();
    await saveSetting(MAP_KEY, { ...store, [root]: snapshot });
  });
  writes = next.catch(() => {});
  return next;
}

/** v4 的整张地图绝对坐标：只剩升级换算时读一次 */
const KEY = 'wiki_graph_layout_v4';
type LayoutStore = Record<string, GraphPositions>;

export function parseKnowledgeLayouts(value: string | null): LayoutStore {
  if (value === null) return {};
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) throw new Error(i18n.t('map:storage.invalidLayout'));
  for (const positions of Object.values(parsed)) {
    if (!isRecord(positions)) throw new Error(i18n.t('map:storage.invalidLayout'));
    for (const point of Object.values(positions)) if (!isPoint(point)) throw new Error(i18n.t('map:storage.invalidLayout'));
  }
  return parsed as LayoutStore;
}

async function readStore(): Promise<LayoutStore> {
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [KEY]);
  return parseKnowledgeLayouts(rows[0]?.value ?? null);
}

export async function readKnowledgeLayout(root: string): Promise<GraphPositions> {
  await writes;
  return (await readStore())[root] ?? {};
}

/**
 * v4 配套的归属组（`member:<主题>` / `unclassified`）：每个节点算 v4 坐标时在哪一组。
 * 升级换算时只带组没变的节点的坐标，读一次就不再用
 */
const GROUPS_KEY = 'wiki_graph_groups_v1';
export type KnowledgeGroups = Record<string, string>;
type GroupStore = Record<string, KnowledgeGroups>;

export function parseKnowledgeGroups(value: string | null): GroupStore {
  if (value === null) return {};
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) throw new Error(i18n.t('map:storage.invalidGroups'));
  for (const groups of Object.values(parsed)) {
    if (!isRecord(groups)) throw new Error(i18n.t('map:storage.invalidGroups'));
    for (const group of Object.values(groups)) if (typeof group !== 'string') throw new Error(i18n.t('map:storage.invalidGroups'));
  }
  return parsed as GroupStore;
}

async function readGroupStore(): Promise<GroupStore> {
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [GROUPS_KEY]);
  return parseKnowledgeGroups(rows[0]?.value ?? null);
}

export async function readKnowledgeGroups(root: string): Promise<KnowledgeGroups> {
  await writes;
  return (await readGroupStore())[root] ?? {};
}

/**
 * 节点 id 改写（relocate 用）：页面节点 `page:<rel>` 的 rel 按 map 换。map 返回新 rel = 换，null = 不动，
 * false = 这一页没了（坐标 / 分组整条丢掉）。原文节点 `book:<id>` 不受影响。
 */
export type KnowledgeRelMap = (rel: string) => string | null | false;

const PAGE_ID_PREFIX = 'page:';

function remapNodeId(id: string, map: KnowledgeRelMap): string | null | false {
  if (!id.startsWith(PAGE_ID_PREFIX)) return null;
  const to = map(id.slice(PAGE_ID_PREFIX.length));
  return typeof to === 'string' ? `${PAGE_ID_PREFIX}${to}` : to;
}

/** 分组值 `member:<主题节点 id>` 里的主题跟着换；主题没了就留原值（换算时自然对不上，当新节点重摆） */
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
export function remapKnowledgeLayouts(store: LayoutStore, root: string, map: KnowledgeRelMap): LayoutStore {
  const positions = store[root];
  if (!positions) return store;
  const next = remapRecord(positions, map, point => point);
  return next ? { ...store, [root]: next } : store;
}

/** 一个根的分组表按节点 id 改写（键与值里的主题都换）；没变化原样返回 */
export function remapKnowledgeGroups(store: GroupStore, root: string, map: KnowledgeRelMap): GroupStore {
  const groups = store[root];
  if (!groups) return store;
  const next = remapRecord(groups, map, group => remapGroupValue(group, map));
  return next ? { ...store, [root]: next } : store;
}

/**
 * 一个根的 v5 记录按节点 id 改写：主题落点的键、成员表外层的主题和内层的成员都换；
 * 主题没了，它的落点和整组成员一起丢掉。没变化原样返回
 */
export function remapMapLayouts(store: MapStore, root: string, map: KnowledgeRelMap): MapStore {
  const doc = store[root];
  if (!doc) return store;
  const topics = remapRecord(doc.topics, map, point => point);
  const members = remapRecord(doc.members, map, group => remapRecord(group, map, point => point) ?? group);
  if (!topics && !members) return store;
  return { ...store, [root]: { topics: topics ?? doc.topics, members: members ?? doc.members } };
}

/** 页面挪了 / 删了：地图坐标（v5，以及升级换算要读的 v4 与分组）一起改，排在同一条串行写链上 */
export function remapKnowledgeMapIds(root: string, map: KnowledgeRelMap): Promise<void> {
  const next = writes.then(async () => {
    const docs = await readMapStore();
    const nextDocs = remapMapLayouts(docs, root, map);
    if (nextDocs !== docs) await saveSetting(MAP_KEY, nextDocs);
    const layouts = await readStore();
    const nextLayouts = remapKnowledgeLayouts(layouts, root, map);
    if (nextLayouts !== layouts) await saveSetting(KEY, nextLayouts);
    const groups = await readGroupStore();
    const nextGroups = remapKnowledgeGroups(groups, root, map);
    if (nextGroups !== groups) await saveSetting(GROUPS_KEY, nextGroups);
  });
  writes = next.catch(() => {});
  return next;
}
