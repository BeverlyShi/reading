/**
 * 窄订阅 hook（架构任务 7，对应契约 docs/architecture/backend-api.md 第 9 节第 4 条）。
 *
 * 界面组件不再订阅整份 wikiIndex / 整张 books 数组，而是按用到的那几条订阅：
 *   pages.get → usePage          pages.getMany → usePages        pages.list → usePageList / useTopicPages
 *   pages.backlinks → useBacklinks                               pages.nameIndex → usePageNames
 *   topics.ofBook(s) → useTopicsOfBook / useTopicsOfBooks
 *   books.get → useBook          books.list → useBooks           progress.get → useProgress
 * 数据来自 entityCache（按 page / backlinks / book / progress 变更批次增量维护），
 * 返回值在内容没变时保持同一个引用，所以只有真受影响的组件重渲。
 *
 * 另有两个过渡期 hook 读 wikiIndexStore：
 * - useWikiStructure：还要把整份索引喂给老的派生函数（关系地图、主题树、链接卡片……）的组件用。
 *   只在「结构」变了才给新值（页的增删改名、类型、状态、归属、链接、资料挂载），只改正文（摘要、修改时间）不算。
 *   这些派生搬进服务（pages.relationMap 等）后逐个换掉。
 * - useWikiIndexSelect：从索引里挑一个派生值、按给定相等判断去重（App 级迁移 hook、主题文件夹集合这类）。
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { ReadingProgress } from '@reading/core/api';
import {
  getEntitySnapshot,
  subscribeTables,
  type CachedBook,
  type CachedPage,
  type EntitySnapshot,
  type Table,
} from '@/stores/entityCache';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { WikiIndex, WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import {
  selectBacklinks, selectBook, selectPage, selectPageList, selectPageNames, selectPages, selectProgress,
  selectTopicPages, selectTopicsOfBook, selectTopicsOfBooks, type PageFilter,
} from './selectors';
import { useLatest } from '@/hooks/useLatest';

export type { PageFilter } from './selectors';

// ── 通用：带去重的外部 store 选择器 ──────────────────────────────────────────

export type Equal<T> = (a: T, b: T) => boolean;

/** 数组按元素引用比较 */
export function shallowArray<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Map 按值引用比较（值是数组的按元素比） */
export function shallowMap<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (!b.has(k)) return false;
    const w = b.get(k)!;
    if (v === w) continue;
    if (Array.isArray(v) && Array.isArray(w) && shallowArray(v, w)) continue;
    return false;
  }
  return true;
}

/**
 * useSyncExternalStore + 选择器 + 相等判断：store 变了先算选择结果，与上次相等就返回上次的引用（不重渲）。
 * deps 变了（比如换了 rel）才视为新的选择器。
 */
function useSelect<S, T>(
  subscribe: (fn: () => void) => () => void,
  getState: () => S,
  select: (s: S) => T,
  equal: Equal<T>,
  deps: readonly unknown[],
): T {
  const memo = useRef<{ state: S; value: T; deps: readonly unknown[] } | null>(null);
  const getSnapshot = () => {
    const state = getState();
    const m = memo.current;
    const sameDeps = !!m && m.deps.length === deps.length && m.deps.every((d, i) => Object.is(d, deps[i]));
    if (m && sameDeps && m.state === state) return m.value;
    const value = select(state);
    if (m && sameDeps && equal(m.value, value)) {
      memo.current = { state, value: m.value, deps };
      return m.value;
    }
    memo.current = { state, value, deps };
    return value;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function useEntity<T>(tables: readonly Table[], select: (s: EntitySnapshot) => T, equal: Equal<T>, deps: readonly unknown[]): T {
  const key = tables.join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const subscribe = useCallback((fn: () => void) => subscribeTables(tables, fn), [key]);
  return useSelect(subscribe, getEntitySnapshot, select, equal, deps);
}

// ── 页面（pages.*）──────────────────────────────────────────────────────────

/** pages.get：一页的索引行；不存在（或还没建好索引）为 null */
export function usePage(rel: string | null | undefined): CachedPage | null {
  return useEntity(['pages'], s => selectPage(s, rel), Object.is, [rel]);
}

/** 一页里挑一个字段（或派生值）：只在挑出来的值变了才重渲。比如只要类型、只要标题 */
export function usePageSelect<T>(rel: string | null | undefined, select: (page: CachedPage | null) => T, deps: readonly unknown[] = []): T {
  return useEntity(['pages'], s => select(selectPage(s, rel)), Object.is, [rel, ...deps]);
}

/** pages.getMany：按 rel 批量取，不存在的跳过；元素都没变就是同一个数组 */
export function usePages(rels: readonly string[]): CachedPage[] {
  const key = rels.join('\u0000');
  return useEntity(['pages'], s => selectPages(s, rels), shallowArray, [key]);
}

/** pages.list：按条件列页面（条件取交集；都不给 = 全部），按索引序。结果元素都没变就是同一个数组 */
export function usePageList(filter: PageFilter = {}): CachedPage[] {
  const { type, topic, dir, bookId } = filter;
  return useEntity(['pages'], s => selectPageList(s, { type, topic, dir, bookId }), shallowArray, [type, topic, dir, bookId]);
}

/** 某个主题（页头 topic 或主题文件夹名）下的页面 */
export function useTopicPages(topic: string | null | undefined, type?: WikiPageType): readonly CachedPage[] {
  return useEntity(['pages'], s => selectTopicPages(s, topic, type), shallowArray, [topic, type]);
}

/** pages.backlinks：链接到这一页的页面 rel；没有就是同一个空数组 */
export function useBacklinks(rel: string | null | undefined): readonly string[] {
  return useEntity(['backlinks'], s => selectBacklinks(s, rel), Object.is, [rel]);
}

/**
 * pages.nameIndex：链接名（规范化）→ 页面 rel[]。只在页的增删、改名时变（改正文不变）。
 * 要页面字段请再用 usePage(rel)。
 */
export function usePageNames(): ReadonlyMap<string, readonly string[]> {
  return useEntity(['pages'], selectPageNames, shallowMap, []);
}

// ── 主题 ↔ 资料（topics.ofBook / ofBooks）────────────────────────────────

/** topics.ofBooks：书 id → 收下它的学习主题 rel[]（口径同 services/wiki/topicBookIndex）。只在主题页的资料挂载变了才变 */
export function useTopicsOfBooks(): ReadonlyMap<string, readonly string[]> {
  return useEntity(['pages'], selectTopicsOfBooks, shallowMap, []);
}

/** topics.ofBook：这份资料所在的学习主题 rel[]（正常至多一个）；没有就是同一个空数组 */
export function useTopicsOfBook(bookId: string | null | undefined): readonly string[] {
  return useEntity(['pages'], s => selectTopicsOfBook(s, bookId), shallowArray, [bookId]);
}

/** wiki 页面表是否已经由一次完整建索引填好（之前是空表占位） */
export function useWikiReady(): boolean {
  return useEntity(['pages'], s => s.wikiReady, Object.is, []);
}

// ── 资料与进度（books.* / progress.*）────────────────────────────────────

/** books.get：一份资料；不存在为 undefined。只在这本书的元数据变了才重渲（阅读进度不算） */
export function useBook(id: string | null | undefined): CachedBook | undefined {
  return useEntity(['books'], s => selectBook(s, id), Object.is, [id]);
}

/** books.list：全部资料（书库序）。增删 / 任何一本元数据变了才是新数组；阅读进度不算 */
export function useBooks(): CachedBook[] {
  return useEntity(['books'], s => s.bookList, Object.is, []);
}

/** 书库至少成功加载过一次（之前 useBooks 是空数组占位） */
export function useLibraryReady(): boolean {
  return useEntity(['books'], s => s.libraryReady, Object.is, []);
}

/** progress.get：一份资料的阅读进度；没读过为 null */
export function useProgress(bookId: string | null | undefined): ReadingProgress | null {
  return useEntity(['progress'], s => selectProgress(s, bookId), Object.is, [bookId]);
}

export { getProgress } from '@/stores/entityCache';

// ── 过渡期：读 wikiIndexStore 的两个 hook ─────────────────────────────────

type IndexState = ReturnType<typeof useWikiIndexStore.getState>;
const subscribeIndex = (fn: () => void) => useWikiIndexStore.subscribe(fn);

/** 从索引 store 里挑一个派生值；equal 判断相等时不重渲 */
export function useWikiIndexSelect<T>(select: (s: IndexState) => T, equal: Equal<T> = Object.is, deps: readonly unknown[] = []): T {
  return useSelect(subscribeIndex, useWikiIndexStore.getState, select, equal, deps);
}

/** 一页的「结构」指纹：参与链接解析、树、地图、归属的字段；摘要与修改时间不在内 */
const structureKeys = new WeakMap<object, string>();
function structureKey(page: WikiPage): string {
  let key = structureKeys.get(page);
  if (key === undefined) {
    key = JSON.stringify([
      page.rel, page.type, page.title, page.status, page.topic, page.createdAt, page.bookId, page.bookIds ?? null,
      page.referenceBooks ?? null, page.mergedFrom, page.outLinks, page.danglingLinks, page.noResearchNote ?? false,
      page.legacyRelations ?? false, page.retiredType ?? false,
    ]);
    structureKeys.set(page, key);
  }
  return key;
}

/** 两份索引结构相同（只差正文派生的摘要 / 修改时间等） */
export function sameWikiStructure(a: WikiIndex, b: WikiIndex): boolean {
  if (a === b) return true;
  if (a.topicDirs !== b.topicDirs || a.sourceRefs !== b.sourceRefs || a.sourceSnapshots !== b.sourceSnapshots
    || a.bookLocations !== b.bookLocations || a.backlinks !== b.backlinks || a.bookIdToExcerpts !== b.bookIdToExcerpts
    || a.readFailures !== b.readFailures) return false;
  if (a.byRel.size !== b.byRel.size) return false;
  const ia = a.byRel.values();
  for (const pb of b.byRel.values()) {
    const pa = ia.next().value as WikiPage;
    if (pa === pb) continue;
    if (structureKey(pa) !== structureKey(pb)) return false;
  }
  return true;
}

/**
 * 全应用共用一份结构视图：各组件拿到的是同一个索引对象（地图的 isIndexOrDraftOf 这类按引用比较的判断才成立）。
 * 索引换了但结构没变就沿用上一份。
 */
let structural: WikiIndex | null = null;
function getStructure(): WikiIndex {
  const index = useWikiIndexStore.getState().index;
  if (structural === null || (index !== structural && !sameWikiStructure(structural, index))) structural = index;
  return structural;
}

/**
 * 过渡期：整份索引，但只在结构变了才给新值（见文件头）。只改正文的保存不会让用它的组件重渲。
 * 拿到的索引里摘要 / 修改时间可能是上一次结构变化时的值——要这两样用 usePage(rel)。
 */
export function useWikiStructure(): WikiIndex {
  return useSyncExternalStore(subscribeIndex, getStructure, getStructure);
}

/** 不订阅、现取结构视图（与 useWikiStructure 同一个对象） */
export { getStructure as getWikiStructure };

/**
 * 文件树的「结构视图」：只在条目（路径、是不是目录）增删改名时给新数组。
 * 保存一页后文件监听会重列树，那一页的修改时间变了、数组跟着换——用不到修改时间的组件（主题树、模块认主题）不该为此重渲。
 */
type Tree = ReturnType<typeof useWikiStore.getState>['tree'];
let structuralTree: Tree | null = null;
function sameTreeShape(a: Tree, b: Tree): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].relPath !== b[i].relPath || a[i].isDir !== b[i].isDir) return false;
  return true;
}
function getTreeStructure(): Tree {
  const tree = useWikiStore.getState().tree;
  if (structuralTree === null || (tree !== structuralTree && !sameTreeShape(structuralTree, tree))) structuralTree = tree;
  return structuralTree;
}
const subscribeTree = (fn: () => void) => useWikiStore.subscribe(fn);

/** 文件树，只在结构变了才给新值（修改时间变了不算）。要修改时间的读 useWikiStore(s => s.tree) */
export function useWikiTreeStructure(): Tree {
  return useSyncExternalStore(subscribeTree, getTreeStructure, getTreeStructure);
}

export interface WikiWatchState {
  root: string | null;
  tree: ReturnType<typeof useWikiStore.getState>['tree'];
  index: WikiIndex;
  indexedRoot: string | null;
  loading: boolean;
}
type WatchField = keyof WikiWatchState;

/**
 * 不让宿主组件重渲的 wiki 状态监视：App 级的迁移 / 待办 hook 只是「状态变了看看要不要干活」，
 * 用 React 订阅会让整个 App 跟着每次保存重渲。这里在 store 外订阅，fields 里任一项变了，
 * 下一个微任务里调一次 check（同一拍里连着变多次只调一次）。挂载时先调一次。
 */
export function useWikiWatch(fields: readonly WatchField[], check: (s: WikiWatchState) => void): void {
  const ref = useLatest(check);
  const key = fields.join(',');
  useEffect(() => {
    const read = (): WikiWatchState => {
      const w = useWikiStore.getState();
      const i = useWikiIndexStore.getState();
      return { root: w.root, tree: w.tree, index: i.index, indexedRoot: i.indexedRoot, loading: i.loading };
    };
    let last = read();
    let queued = false;
    let alive = true;
    const run = () => { queued = false; if (alive) ref.current(last); };
    const changed = () => {
      const next = read();
      const differs = fields.some(f => !Object.is(next[f], last[f]));
      last = next;
      if (differs && !queued) { queued = true; queueMicrotask(run); }
    };
    ref.current(last);
    const offWiki = useWikiStore.subscribe(changed);
    const offIndex = useWikiIndexStore.subscribe(changed);
    return () => { alive = false; offWiki(); offIndex(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
