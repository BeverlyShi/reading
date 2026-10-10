import { getDb } from '@/services/db';
import i18n from '@/i18n';
import type { GraphPositions } from './relationMapTypes';

/** 布局算法换代就升一位：老坐标整体作废、从头铺一次（v2 力导打包 → v3 行列流式） */
const KEY = 'wiki_graph_layout_v3';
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
