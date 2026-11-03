/**
 * recentStore — 工作台首页「最近」：最近打开过的 wiki 页 / 资料 / 输出文档（按打开顺序，不记时间）。
 *
 * 单机偏好，落 localStorage `wenji.recent:<wikiRoot>`（与侧栏开合、固定主题同一口径，丢了无害）。
 * 只存「是什么 + 哪一个」，标题、类型、副标题由首页渲染时从 wiki 索引与书库现取，
 * 取不到（已删除）的直接跳过，所以这里不必跟着删除 / 改名回写。
 *
 * 读写都包 try/catch：隐私模式、配额满、被手改成坏数据时退回空列表，不影响导航本身。
 */

export type RecentKind = 'wiki' | 'reader' | 'outputDoc';

export interface RecentEntry {
  kind: RecentKind;
  /** wiki / outputDoc 是相对 wiki 根的 rel，reader 是 bookId */
  key: string;
}

export const RECENT_KEY_PREFIX = 'wenji.recent:';

/** 最多记几条（首页只显示前 8 条） */
export const RECENT_LIMIT = 20;

const KINDS: RecentKind[] = ['wiki', 'reader', 'outputDoc'];

export function recentStorageKey(root: string | null): string {
  return `${RECENT_KEY_PREFIX}${root ?? ''}`;
}

function isEntry(value: unknown): value is RecentEntry {
  if (!value || typeof value !== 'object') return false;
  const { kind, key } = value as Record<string, unknown>;
  return KINDS.includes(kind as RecentKind) && typeof key === 'string' && key.length > 0;
}

const sameEntry = (a: RecentEntry, b: RecentEntry) => a.kind === b.kind && a.key === b.key;

/** 读出某个根的最近列表；坏数据逐条丢掉，整块坏了就是空列表 */
export function readRecent(root: string | null): RecentEntry[] {
  try {
    const raw = localStorage.getItem(recentStorageKey(root));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: RecentEntry[] = [];
    for (const item of parsed) {
      if (isEntry(item) && !result.some(e => sameEntry(e, item))) result.push({ kind: item.kind, key: item.key });
    }
    return result.slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

/** 记一次打开：去重后放到最前，超出上限的从尾部丢掉。返回记完之后的列表 */
export function recordRecent(root: string | null, entry: RecentEntry): RecentEntry[] {
  const next = [{ kind: entry.kind, key: entry.key }, ...readRecent(root).filter(e => !sameEntry(e, entry))].slice(0, RECENT_LIMIT);
  try {
    localStorage.setItem(recentStorageKey(root), JSON.stringify(next));
  } catch {
    // 写不进去就只是这次没记上
  }
  return next;
}

/**
 * 按 rel 整体改写「最近」里的 wiki 页 / 输出文档（relocate 用，类型不变）：fn 返回新 rel 就换，返回 null 就去掉；
 * 换完重复的只留靠前那条。没碰到任何一条就不写。
 */
export function rewriteRecentRels(root: string | null, fn: (rel: string) => string | null): void {
  const entries = readRecent(root);
  let changed = false;
  const next: RecentEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'wiki' && entry.kind !== 'outputDoc') {
      next.push(entry);
      continue;
    }
    const to = fn(entry.key);
    if (to !== entry.key) changed = true;
    if (to === null) continue;
    const moved = { kind: entry.kind, key: to };
    if (!next.some(e => sameEntry(e, moved))) next.push(moved);
    else changed = true;
  }
  if (!changed) return;
  try {
    localStorage.setItem(recentStorageKey(root), JSON.stringify(next));
  } catch {
    // 写不进去就算了：首页渲染时取不到旧页会直接跳过
  }
}

/**
 * 页面换了路径（内容总结迁成总结）：「最近」里指向旧 rel 的那条换成新 rel，类型一并换（总结走输出文档那一屏），
 * 位置不变；新 rel 本来就在列表里就只留靠前的那条。
 */
export function renameRecentRel(root: string | null, from: string, to: RecentEntry): void {
  const entries = readRecent(root);
  if (!entries.some(e => (e.kind === 'wiki' || e.kind === 'outputDoc') && e.key === from)) return;
  const next: RecentEntry[] = [];
  for (const entry of entries) {
    const moved = (entry.kind === 'wiki' || entry.kind === 'outputDoc') && entry.key === from ? to : entry;
    if (!next.some(e => sameEntry(e, moved))) next.push(moved);
  }
  try {
    localStorage.setItem(recentStorageKey(root), JSON.stringify(next));
  } catch {
    // 写不进去就算了：首页渲染时取不到旧页会直接跳过
  }
}
