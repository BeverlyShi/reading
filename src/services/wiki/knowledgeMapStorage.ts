import { getDb } from '@/services/db';
import i18n from '@/i18n';
import type { GraphPositions } from './relationMapTypes';

/** 布局算法换代就升一位：老坐标整体作废、从头铺一次（v2 力导打包 → v3 行列流式 → v4 三类摆放：贴靠 / 跨主题 / 未归类网格） */
const KEY = 'wiki_graph_layout_v4';
type LayoutStore = Record<string, GraphPositions>;
let writes: Promise<void> = Promise.resolve();

export function parseKnowledgeLayouts(value: string | null): LayoutStore {
  if (value === null) return {};
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(i18n.t('map:storage.invalidLayout'));
  for (const positions of Object.values(parsed)) {
    if (!positions || typeof positions !== 'object' || Array.isArray(positions)) throw new Error(i18n.t('map:storage.invalidLayout'));
    for (const point of Object.values(positions)) {
      if (!point || typeof point !== 'object' || !('x' in point) || !('y' in point) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        throw new Error(i18n.t('map:storage.invalidLayout'));
      }
    }
  }
  return parsed as LayoutStore;
}

export function mergeKnowledgeLayout(
  store: LayoutStore, root: string, positions: GraphPositions, liveIds: string[], canPrune: boolean,
): LayoutStore {
  const merged = { ...store[root], ...positions };
  const live = new Set(liveIds);
  return { ...store, [root]: canPrune ? Object.fromEntries(Object.entries(merged).filter(([id]) => live.has(id))) : merged };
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

/** 整个 JSON 共用一行，串行读改写，避免不同根目录的延迟保存互相覆盖。 */
export function saveKnowledgeLayout(root: string, positions: GraphPositions, liveIds: string[], canPrune: boolean): Promise<void> {
  const snapshot = structuredClone(positions);
  const next = writes.then(async () => {
    const store = mergeKnowledgeLayout(await readStore(), root, snapshot, liveIds, canPrune);
    const db = await getDb();
    await db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [KEY, JSON.stringify(store)],
    );
  });
  writes = next.catch(() => {});
  return next;
}

/**
 * 每个节点上次布局时的归属组（`member:<主题>` / `near:<主题>` / `between` / `unclassified`）：
 * 归属变了的节点要丢掉旧坐标重新摆。与坐标分两行存，共用同一条串行写链
 */
const GROUPS_KEY = 'wiki_graph_groups_v1';
export type KnowledgeGroups = Record<string, string>;
type GroupStore = Record<string, KnowledgeGroups>;

export function parseKnowledgeGroups(value: string | null): GroupStore {
  if (value === null) return {};
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(i18n.t('map:storage.invalidGroups'));
  for (const groups of Object.values(parsed)) {
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) throw new Error(i18n.t('map:storage.invalidGroups'));
    for (const group of Object.values(groups)) if (typeof group !== 'string') throw new Error(i18n.t('map:storage.invalidGroups'));
  }
  return parsed as GroupStore;
}

export function mergeKnowledgeGroups(
  store: GroupStore, root: string, groups: KnowledgeGroups, liveIds: string[], canPrune: boolean,
): GroupStore {
  const merged = { ...store[root], ...groups };
  const live = new Set(liveIds);
  return { ...store, [root]: canPrune ? Object.fromEntries(Object.entries(merged).filter(([id]) => live.has(id))) : merged };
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

export function saveKnowledgeGroups(root: string, groups: KnowledgeGroups, liveIds: string[], canPrune: boolean): Promise<void> {
  const snapshot = { ...groups };
  const next = writes.then(async () => {
    const store = mergeKnowledgeGroups(await readGroupStore(), root, snapshot, liveIds, canPrune);
    const db = await getDb();
    await db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [GROUPS_KEY, JSON.stringify(store)],
    );
  });
  writes = next.catch(() => {});
  return next;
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

/** 分组值 `member:<主题节点 id>` / `near:<主题节点 id>` 里的主题跟着换；主题没了就留原值（下次布局自然判成过期） */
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

/** 一个根的坐标表按节点 id 改写；没变化原样返回 */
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

/** 页面挪了 / 删了：地图坐标与分组两行一起改，排在同一条串行写链上 */
export function remapKnowledgeMapIds(root: string, map: KnowledgeRelMap): Promise<void> {
  const next = writes.then(async () => {
    const db = await getDb();
    const save = (key: string, value: unknown) => db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, JSON.stringify(value)],
    );
    const layouts = await readStore();
    const nextLayouts = remapKnowledgeLayouts(layouts, root, map);
    if (nextLayouts !== layouts) await save(KEY, nextLayouts);
    const groups = await readGroupStore();
    const nextGroups = remapKnowledgeGroups(groups, root, map);
    if (nextGroups !== groups) await save(GROUPS_KEY, nextGroups);
  });
  writes = next.catch(() => {});
  return next;
}
