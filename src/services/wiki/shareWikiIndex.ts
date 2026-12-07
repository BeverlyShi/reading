/**
 * 新旧索引的结构共享：装配（assembleWikiIndex）每次都新建全部页对象，哪怕只改了一页。
 * 这里把内容没变的页对象、反链数组、按类型列表、摘录表沿用旧引用，于是：
 * - 按页订阅（usePage 等）的组件只在自己那页真变了才重渲；
 * - 什么都没变时直接返回旧索引对象，整份订阅的也不重渲；
 * - 变更批次（entityCache）按引用比较就能算出「哪些页 / 反链变了」，不必逐字段比。
 *
 * 纯函数，O(页数)。只比元数据（索引里本来就只有元数据），不涉及正文。
 */
import type { WikiIndex, WikiPage } from './wikiIndex';

function sameArray<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameRecord(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

/** 两个页对象内容相同（字段集合与值都一样；数组 / 引用资料按元素比） */
export function samePage(a: WikiPage, b: WikiPage): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as Array<keyof WikiPage>;
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    if (Array.isArray(x) && Array.isArray(y)) { if (!sameArray(x, y)) return false; continue; }
    if (key === 'referenceBooks') { if (!sameRecord(x as Record<string, string>, y as Record<string, string>)) return false; continue; }
    return false;
  }
  return true;
}

function shareListMap(prev: Map<string, string[]>, next: Map<string, string[]>): Map<string, string[]> {
  let same = prev.size === next.size;
  for (const [key, list] of next) {
    const old = prev.get(key);
    if (old && sameArray(old, list)) next.set(key, old);
    else same = false;
  }
  return same ? prev : next;
}

function sameSet(a: ReadonlySet<string> | undefined, b: ReadonlySet<string> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

function sameMap<V>(a: ReadonlyMap<string, V> | undefined, b: ReadonlyMap<string, V> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [k, v] of a) if (!b.has(k) || b.get(k) !== v) return false;
  return true;
}

/**
 * 把 next 里与 prev 内容相同的部分换回 prev 的引用（就地改 next，next 是刚装配出来的、尚未发布的新对象）。
 * 全部相同返回 prev 本身。prev / next 须是同一个 wiki 根的索引。
 */
export function shareWikiIndex(prev: WikiIndex, next: WikiIndex): WikiIndex {
  if (prev === next) return prev;
  let same = prev.byRel.size === next.byRel.size;

  // 页对象：先换 byRel，按类型列表里放的是同一批对象，下面跟着换
  const swapped = new Map<WikiPage, WikiPage>();
  for (const [rel, page] of next.byRel) {
    const old = prev.byRel.get(rel);
    if (old && samePage(old, page)) {
      next.byRel.set(rel, old);
      swapped.set(page, old);
    } else {
      same = false;
    }
  }
  // 顺序也算：byRel 的插入序是树序，文件树 / 列表按它排
  if (same) {
    const a = prev.byRel.keys();
    for (const rel of next.byRel.keys()) if (a.next().value !== rel) { same = false; break; }
  }
  if (same) next.byRel = prev.byRel;

  const byType = next.byType as Record<string, WikiPage[]>;
  const prevByType = prev.byType as Record<string, WikiPage[]>;
  for (const type of Object.keys(byType)) {
    const list = byType[type].map(p => swapped.get(p) ?? p);
    if (sameArray(prevByType[type], list)) byType[type] = prevByType[type];
    else { byType[type] = list; same = false; }
  }
  if (Object.keys(prevByType).length !== Object.keys(byType).length) same = false;
  if (same) next.byType = prev.byType;

  next.backlinks = shareListMap(prev.backlinks, next.backlinks);
  if (next.backlinks !== prev.backlinks) same = false;
  next.bookIdToExcerpts = shareListMap(prev.bookIdToExcerpts, next.bookIdToExcerpts);
  if (next.bookIdToExcerpts !== prev.bookIdToExcerpts) same = false;

  if (sameArray(prev.warnings, next.warnings)) next.warnings = prev.warnings; else same = false;
  if (sameArray(prev.readFailures, next.readFailures)) next.readFailures = prev.readFailures; else same = false;
  if (sameSet(prev.topicDirs, next.topicDirs)) next.topicDirs = prev.topicDirs; else same = false;
  if (sameMap(prev.sourceSnapshots, next.sourceSnapshots)) next.sourceSnapshots = prev.sourceSnapshots; else same = false;
  if (sameMap(prev.sourceRefs, next.sourceRefs)) next.sourceRefs = prev.sourceRefs; else same = false;
  if (prev.bookLocations !== next.bookLocations) same = false;

  return same ? prev : next;
}
