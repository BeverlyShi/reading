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
