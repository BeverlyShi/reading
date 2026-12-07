import { useEffect } from 'react';
import { create } from 'zustand';
import type { PageMeta, SourceFile, TopicMeta } from '@reading/core/api';
import i18n from '@/i18n';
import { getApi, hasServiceApi } from '@/services/api';
import { getBookLocations, onBookLocationsChanged } from '@/services/bookLocationService';
import type { WikiAttribution, PageEditors } from '@/services/wiki/pageAttribution';
import { getReviewRow, isReviewable, pageReviewState, type PageReviewState } from '@/services/wiki/reviewEngine';
import {
  emptyWikiIndex,
  indexLayoutContext,
  linkSignature,
  pageLinkSignature,
  updateWikiIndexPage,
  type WikiIndex,
  type WikiPage,
  type WikiPageType,
} from '@/services/wiki/wikiIndex';
import { topicDirsOfTree } from '@/services/wiki/wikiLayout';
import { listTree, readFile } from '@/services/wiki/wikiService';
import {
  getEntitySnapshot,
  onResync,
  replaceScope,
  resetWikiTables,
  subscribeTables,
  type CachedPage,
  type LocalChange,
} from './entityCache';
import { publishLocal } from './localChanges';
import { useWikiStore } from './wikiStore';

/**
 * wikiIndexStore — 全库索引在界面里的镜像（任务 9b 起不再自己建）。
 *
 * 索引由知识库服务建、服务监听盘、服务按页增量推变更批次（core/service/node/wikiIndex.ts，见
 * docs/architecture/knowledge-service.md 第 8 节）。界面这一侧：
 *   · 根就绪 / 收到 resync 时拉一次 pages.snapshot + topics.list，整块灌进 entityCache（没变的条目沿用旧引用）；
 *   · 之后 page / backlinks / topic / source 批次由 ApiClient 单例直接应用到 entityCache（src/services/api）；
 *   · 这里订阅 entityCache，按需把它拼回老形状的 WikiIndex（byType、摘录表、主题文件夹集合这些派生表只在相关的页变了才重算），
 *     给还吃整份索引的老派生函数用（useWikiStructure、关系地图、主题树……）。没有逐页解析、没有整份重装配。
 *   · 编辑者归属直接取 PageMeta.editedBy（对账在服务里做）；审查两态仍用界面 reviewEngine（任务 14 合一前），
 *     只对「服务说可能有改动」的那几页读正文细判，见 reviewOf。
 *
 * 写完盘想马上看到结果的（MCP 回执、改名收尾、导入后读索引）调 syncPages(rels) / refresh()：
 * 让服务立刻对盘（pages.refresh），返回时那批变更已经应用，不等文件监听 300ms 防抖。
 * 编辑器里还没落盘的链接改动走 applyDraft：本地按草稿重算这一页，经本地总线先发一批，落盘后服务的批次盖回。
 */
interface WikiIndexStore {
  index: WikiIndex;
  loading: boolean;
  indexedRoot: string | null;
  error: string | null;
  warnings: string[];
  /** rel → 被谁编辑过（服务对账后的 PageMeta.editedBy）；两位都假的不在表里 */
  attribution: WikiAttribution;
  /** rel → 审查两态；只含 question / output 两类、用户写过的页 */
  reviewStates: Map<string, PageReviewState>;
  /**
   * 让索引跟上盘：根还没拉过快照就拉；拉过了就请服务立刻整库对一遍（列树按修改时间，只重读变了的），
   * 返回时变更已经应用。写盘后马上要读索引的入口用它
   */
  refresh: () => Promise<void>;
  /** 只让这几页立刻跟上盘（逻辑 rel，主题写 `主题.md`）；返回时变更已经应用 */
  syncPages: (rels: readonly string[]) => Promise<void>;
  /** 单页局部更新：保留 / 撤销 / 我看过了 之后徽标要马上跟着变 */
  setReviewState: (rel: string, state: PageReviewState) => void;
  /**
   * 编辑器里还没落盘的全文：链接相关的部分（正文链接、页头关系、归属书）变了才立刻并进缓存，
   * 地图不等保存就跟上；打字不动链接时什么也不做。落盘后服务的批次以盘为准盖回
   */
  applyDraft: (rel: string, text: string) => void;
}

/** 有没有知识库服务可连（Electron 里才有；浏览器预览、普通测试没有，索引就是空的） */
const hasService = hasServiceApi;

// ── 快照：整块灌进 entityCache ─────────────────────────────────────────

/** 每次拉快照 +1：迟到的结果按它丢掉 */
let loadSeq = 0;
/** 正在拉快照的根与那一趟的 promise（同一个根别重复拉） */
let loading: { root: string; promise: Promise<void> } | null = null;
/** 快照带来的诊断（批次不带，下一次快照再换） */
let extras: { warnings: string[]; readFailures: string[] } = { warnings: [], readFailures: [] };
/** 原文位置（books.rel_path）：主题页的资料、摘录认书这类老派生函数要；书库位置变了重查 */
let bookLocations: ReadonlyMap<string, string> = new Map();
/** 服务还在旧根上（界面刚换根、服务还没收到设置变更）时重试的计数 */
let rootRetries = 0;
let rootRetryTimer: ReturnType<typeof setTimeout> | null = null;

function jsonEqual(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 快照里的条目与缓存现有的逐条比：内容一样的沿用旧对象（按页订阅的组件不重渲），整张表都一样就返回旧表 */
function shareTable<V>(prev: ReadonlyMap<string, V>, entries: Iterable<[string, V]>, same: (a: V, b: V) => boolean): ReadonlyMap<string, V> {
  const next = new Map<string, V>();
  let unchanged = true;
  for (const [key, value] of entries) {
    const old = prev.get(key);
    if (old !== undefined && same(old, value)) next.set(key, old);
    else { next.set(key, value); unchanged = false; }
  }
  if (unchanged && next.size === prev.size) return prev;
  return next;
}

/** 由出链反推入链（与 core 装配同一口径：自引不算，按 rel 排序） */
function backlinksOf(pages: Iterable<Pick<WikiPage, 'rel' | 'outLinks'>>): Map<string, string[]> {
  const sets = new Map<string, Set<string>>();
  for (const page of pages) {
    for (const target of page.outLinks) {
      if (target === page.rel) continue;
      const set = sets.get(target);
      if (set) set.add(page.rel);
      else sets.set(target, new Set([page.rel]));
    }
  }
  const out = new Map<string, string[]>();
  for (const [rel, set] of sets) out.set(rel, [...set].sort((a, b) => a.localeCompare(b)));
  return out;
}

interface Snapshot {
  pages: PageMeta[];
  warnings: string[];
  readFailures: string[];
  root?: string | null;
  sources?: SourceFile[];
}

/**
 * 快照落地。要在快照回来的那一拍同步做完：之后到达的批次（seq 更大）接着应用在它上面，
 * 中间不能隔着别的 await，否则先到的批次会被晚落地的快照盖掉。
 */
function applySnapshot(root: string, snap: Snapshot): void {
  const cache = getEntitySnapshot();
  const sameRoot = useWikiIndexStore.getState().indexedRoot === root;
  const prevPages = sameRoot ? cache.pages : new Map<string, CachedPage>();
  const pages = shareTable<CachedPage>(prevPages, snap.pages.map(p => [p.rel, p as unknown as CachedPage]), jsonEqual);
  const backlinks = shareTable<readonly string[]>(sameRoot ? cache.backlinks : new Map(), backlinksOf(pages.values()), sameStrings);
  const sources = shareTable<SourceFile>(sameRoot ? cache.sources : new Map(), (snap.sources ?? []).map(s => [s.rel, s]), jsonEqual);
  extras = {
    warnings: sameStrings(extras.warnings, snap.warnings) ? extras.warnings : snap.warnings,
    readFailures: sameStrings(extras.readFailures, snap.readFailures) ? extras.readFailures : snap.readFailures,
  };
  // 先记下根（镜像与审查两态据此认根），再换表；换表会同步触发 recompute
  useWikiIndexStore.setState({ indexedRoot: root, loading: false, error: null });
  replaceScope('wiki', { pages, backlinks, sources });
  recompute(); // 表都没变（只换了诊断）时也要跟上
}

function applyTopics(root: string, list: TopicMeta[]): void {
  if (useWikiIndexStore.getState().indexedRoot !== root) return;
  const cache = getEntitySnapshot();
  const topics = shareTable<TopicMeta>(cache.topics, list.map(t => [t.rel, t]), jsonEqual);
  replaceScope('wiki', { topics });
}

/** 拉一次快照（换根、首次、resync）。根对不上（服务还在旧根上）就等一会儿再拉 */
function loadSnapshot(root: string): Promise<void> {
  const seq = ++loadSeq;
  if (rootRetryTimer) { clearTimeout(rootRetryTimer); rootRetryTimer = null; }
  const store = useWikiIndexStore.getState();
  if (store.indexedRoot !== root) {
    resetWikiTables();
    useWikiIndexStore.setState({ indexedRoot: null, loading: true, error: null });
  }
  const promise = (async () => {
    // 原文位置是界面自己的库读（不在服务的批次顺序里），先取，免得夹在快照与主题之间
    const locations = await getBookLocations().catch(() => new Map<string, string>());
    if (seq !== loadSeq || useWikiStore.getState().root !== root) return;
    if (!sameLocationMap(bookLocations, locations)) bookLocations = locations;
    if (!hasService()) {
      // 没有服务（测试、浏览器预览）：空索引
      applySnapshot(root, { pages: [], warnings: [], readFailures: [], sources: [] });
      return;
    }
    const api = getApi();
    let stale = false;
    const snapshot = api.call('pages.snapshot', {}).then(snap => {
      if (seq !== loadSeq || useWikiStore.getState().root !== root) { stale = true; return; }
      if (snap.root !== undefined && snap.root !== root) { stale = true; return; }
      rootRetries = 0;
      applySnapshot(root, snap);
    });
    const topics = api.call('topics.list', {}).then(list => {
      if (!stale && seq === loadSeq) applyTopics(root, list);
    });
    await Promise.all([snapshot, topics]);
    if (stale && seq === loadSeq && useWikiStore.getState().root === root) {
      // 服务还没换到这个根：它换完会发 resync(wiki) 再拉；这里兜底隔一会儿重试
      if (rootRetries++ < 20) rootRetryTimer = setTimeout(() => { rootRetryTimer = null; void loadSnapshot(root); }, 250);
      else useWikiIndexStore.setState({ loading: false, error: i18n.t('map:index.readFailed') });
    }
  })().catch(() => {
    if (seq !== loadSeq) return;
    useWikiIndexStore.setState({ loading: false, error: i18n.t('map:index.readFailed') });
  }).finally(() => {
    if (loading?.promise === promise) loading = null;
  });
  loading = { root, promise };
  return promise;
}

function sameLocationMap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/** 这个根的索引就绪（已拉过就不拉；正在拉就等那一趟） */
function ensureLoaded(root: string | null): Promise<void> {
  if (!root) {
    ++loadSeq;
    loading = null;
    resetWikiTables();
    useWikiIndexStore.setState({ indexedRoot: null, loading: false, error: null, warnings: [] });
    return Promise.resolve();
  }
  if (loading?.root === root) return loading.promise;
  if (useWikiIndexStore.getState().indexedRoot === root) return Promise.resolve();
  return loadSnapshot(root);
}

// 服务换根 / 重建 / 迁移跑完发 resync：重拉快照（只在已经拉过或正在拉这个根时）
onResync(scope => {
  if (scope !== 'wiki' && scope !== 'all') return;
  const root = useWikiStore.getState().root;
  const store = useWikiIndexStore.getState();
  if (root && (store.indexedRoot === root || loading?.root === root || store.loading)) void loadSnapshot(root);
});

// 书库里的原文位置变了（导入 / 删除 / 挪动）：页面那边由服务重查 books 后发批次；这里只换镜像上的 bookLocations
onBookLocationsChanged(() => {
  void getBookLocations().then(locations => {
    if (sameLocationMap(bookLocations, locations)) return;
    bookLocations = locations;
    recompute();
  }).catch(() => { /* 读不到就沿用 */ });
});

// ── 镜像：由 entityCache 拼回 WikiIndex ─────────────────────────────────

const collator = new Intl.Collator('zh');
const PAGE_TYPES: readonly WikiPageType[] = Object.keys(emptyWikiIndex().byType) as WikiPageType[];

let derived: {
  pages: ReadonlyMap<string, CachedPage>;
  backlinks: ReadonlyMap<string, readonly string[]>;
  sources: ReadonlyMap<string, SourceFile>;
  bookLocations: ReadonlyMap<string, string>;
  extras: typeof extras;
  index: WikiIndex;
} | null = null;

function sameSet(a: ReadonlySet<string> | undefined, b: ReadonlySet<string>): boolean {
  if (!a || a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/** 按类型列表：只重排有页变了的类型；成员与标题都没变就按原顺序换上新对象，不排序 */
function deriveByType(prev: WikiIndex['byType'], pages: ReadonlyMap<string, CachedPage>, changed: ReadonlySet<WikiPageType> | null): WikiIndex['byType'] {
  const out = { ...prev };
  for (const type of PAGE_TYPES) {
    if (changed && !changed.has(type)) continue;
    const list: WikiPage[] = [];
    for (const page of pages.values()) if (page.type === type) list.push(page as WikiPage);
    const old = prev[type] ?? [];
    const sameOrder = old.length === list.length && old.every(p => {
      const now = pages.get(p.rel);
      return now !== undefined && now.type === type && now.title === p.title;
    });
    out[type] = sameOrder ? old.map(p => pages.get(p.rel) as WikiPage) : list.sort((a, b) => collator.compare(a.title, b.title));
  }
  return out;
}

function deriveExcerpts(prev: Map<string, string[]>, pages: ReadonlyMap<string, CachedPage>): Map<string, string[]> {
  const next = new Map<string, string[]>();
  for (const page of pages.values()) {
    if (page.type !== 'excerpt' || !page.bookId) continue;
    const list = next.get(page.bookId);
    if (list) list.push(page.rel);
    else next.set(page.bookId, [page.rel]);
  }
  let same = next.size === prev.size;
  for (const [id, list] of next) {
    const old = prev.get(id);
    if (old && sameStrings(old, list)) next.set(id, old);
    else same = false;
  }
  return same ? prev : next;
}

function deriveAttribution(prev: WikiAttribution, pages: ReadonlyMap<string, CachedPage>): WikiAttribution {
  const next: WikiAttribution = new Map();
  let same = true;
  for (const page of pages.values()) {
    const by = page.editedBy;
    if (!by || (!by.user && !by.ai)) continue;
    const old = prev.get(page.rel);
    if (old && old.user === by.user && old.ai === by.ai) next.set(page.rel, old);
    else { next.set(page.rel, { user: by.user, ai: by.ai } satisfies PageEditors); same = false; }
  }
  return same && next.size === prev.size ? prev : next;
}

/**
 * entityCache 的 wiki 表变了：拼一份新的 WikiIndex。没变的派生表沿用旧引用
 * （useWikiStructure 的结构比较按引用比这些表）。审查两态顺带跟上变了的页。
 */
function recompute(): void {
  const cache = getEntitySnapshot();
  const prev = derived;
  if (prev && prev.pages === cache.pages && prev.backlinks === cache.backlinks && prev.sources === cache.sources
    && prev.bookLocations === bookLocations && prev.extras === extras) return;
  const prevIndex = prev?.index ?? emptyWikiIndex();
  const pages = cache.pages;

  // 哪些页变了（引用比较）：派生表只为它们重算
  let changedTypes: Set<WikiPageType> | null = null;
  const changedPages: Array<{ rel: string; page: CachedPage | undefined; old: CachedPage | undefined }> = [];
  if (prev && prev.pages !== pages) {
    changedTypes = new Set();
    for (const [rel, page] of pages) {
      const old = prev.pages.get(rel);
      if (old === page) continue;
      changedPages.push({ rel, page, old });
      changedTypes.add(page.type);
      if (old) changedTypes.add(old.type);
    }
    for (const [rel, old] of prev.pages) {
      if (pages.has(rel)) continue;
      changedPages.push({ rel, page: undefined, old });
      changedTypes.add(old.type);
    }
  } else if (!prev) {
    for (const [rel, page] of pages) changedPages.push({ rel, page, old: undefined });
  }

  const pagesChanged = !prev || prev.pages !== pages;
  let { byType, bookIdToExcerpts, topicDirs } = prevIndex;
  if (pagesChanged) {
    byType = deriveByType(prevIndex.byType, pages, changedTypes);
    bookIdToExcerpts = deriveExcerpts(prevIndex.bookIdToExcerpts, pages);
    const dirs = topicDirsOfTree([...pages.keys(), ...extras.readFailures].map(relPath => ({ relPath, isDir: false })));
    topicDirs = sameSet(prevIndex.topicDirs, dirs) ? prevIndex.topicDirs : dirs;
  }
  let { sourceRefs, sourceSnapshots } = prevIndex;
  if (!prev || prev.sources !== cache.sources) {
    const refs = new Map<string, string>();
    const snaps = new Map<string, string | null>();
    for (const source of cache.sources.values()) {
      if (source.kind === 'ref') { if (source.bookId) refs.set(source.rel, source.bookId); }
      else snaps.set(source.rel, source.bookId);
    }
    sourceRefs = refs;
    sourceSnapshots = snaps;
  }

  const index: WikiIndex = {
    byRel: pages as unknown as Map<string, WikiPage>,
    byType,
    backlinks: cache.backlinks as Map<string, string[]>,
    bookIdToExcerpts,
    topicDirs,
    sourceRefs,
    sourceSnapshots,
    bookLocations,
    warnings: extras.warnings,
    readFailures: extras.readFailures,
  };
  derived = { pages, backlinks: cache.backlinks, sources: cache.sources, bookLocations, extras, index };
  const store = useWikiIndexStore.getState();
  const attribution = pagesChanged ? deriveAttribution(store.attribution, pages) : store.attribution;
  useWikiIndexStore.setState({
    index,
    ...(attribution !== store.attribution ? { attribution } : {}),
    ...(store.warnings !== extras.warnings ? { warnings: extras.warnings } : {}),
  });
  if (changedPages.length > 0) reviewOf(changedPages);
}

subscribeTables(['pages', 'backlinks', 'sources'], () => recompute());

// ── 审查两态（界面 reviewEngine，任务 14 合一前） ──────────────────────

/** rel → 细判过的那一版指纹（同一版不再读正文） */
const reviewedHash = new Map<string, string>();
let reviewEpoch = 0;

/**
 * 变了的页跟一下审查两态。服务给的 review 是粗口径（去掉块 id / 行尾空白 / 多余空行后比快照），
 * 粗口径说 clean 的细判也一定 clean；说 dirty 的才读正文按块细判（多半只有零星几页）。
 */
function reviewOf(changed: Array<{ rel: string; page: CachedPage | undefined; old: CachedPage | undefined }>): void {
  const root = useWikiIndexStore.getState().indexedRoot;
  const current = useWikiIndexStore.getState().reviewStates;
  let next: Map<string, PageReviewState> | null = null;
  const verify: Array<{ rel: string; hash: string }> = [];
  const put = (rel: string, state: PageReviewState | null) => {
    const now = (next ?? current).get(rel);
    if (state === null ? !(next ?? current).has(rel) : now === state) return;
    next ??= new Map(current);
    if (state === null) next.delete(rel);
    else next.set(rel, state);
  };
  for (const { rel, page, old } of changed) {
    if (!page || !isReviewable(page.type) || !page.editedBy?.user) { reviewedHash.delete(rel); put(rel, null); continue; }
    const hash = page.hash ?? '';
    if (old && old.hash === page.hash && old.review === page.review && old.editedBy?.user === page.editedBy.user
      && (next ?? current).has(rel)) continue;
    if (page.review !== 'dirty') { reviewedHash.set(rel, hash); put(rel, 'clean'); continue; }
    if (reviewedHash.get(rel) === hash && current.has(rel)) { put(rel, current.get(rel)!); continue; }
    // 细判之前先按粗口径亮着（徽标不闪没），读完正文再改
    put(rel, (current.get(rel) ?? 'dirty'));
    verify.push({ rel, hash });
  }
  if (next) useWikiIndexStore.setState({ reviewStates: next });
  if (!root || verify.length === 0) return;
  const epoch = reviewEpoch;
  for (const { rel, hash } of verify) {
    void Promise.all([getReviewRow(root, rel), readFile(root, rel)])
      .then(([row, text]) => {
        if (epoch !== reviewEpoch || useWikiIndexStore.getState().indexedRoot !== root) return;
        if ((getEntitySnapshot().pages.get(rel)?.hash ?? '') !== hash) return; // 这期间又变了，等下一批
        reviewedHash.set(rel, hash);
        useWikiIndexStore.getState().setReviewState(rel, pageReviewState(row, text));
      })
      .catch(() => { /* 读不到就按粗口径 */ });
  }
}

// ── 草稿：没落盘的链接改动先并进缓存 ─────────────────────────────────

function sameRecord(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  const ka = Object.keys(a ?? {});
  if (ka.length !== Object.keys(b ?? {}).length) return false;
  return ka.every(k => a![k] === b?.[k]);
}

/** 草稿重算会动到的那些字段一样（服务侧字段 hash / version / review / editedBy 与修改时间不比） */
function sameDraftFields(a: CachedPage, b: WikiPage): boolean {
  return a.type === b.type && a.title === b.title && a.status === b.status && a.topic === b.topic
    && a.createdAt === b.createdAt && a.bookId === b.bookId && sameStrings(a.bookIds, b.bookIds ?? [])
    && sameRecord(a.referenceBooks, b.referenceBooks) && sameStrings(a.mergedFrom, b.mergedFrom)
    && sameStrings(a.outLinks, b.outLinks) && sameStrings(a.danglingLinks, b.danglingLinks)
    && sameStrings(a.linkNames, b.linkNames) && sameStrings(a.parseWarnings, b.parseWarnings)
    && a.summary === b.summary && !!a.noResearchNote === !!b.noResearchNote
    && !!a.legacyRelations === !!b.legacyRelations && !!a.retiredType === !!b.retiredType;
}

/** 草稿算出来的页 → 缓存行：服务侧字段沿用上一版（新页给默认值），其余按草稿 */
function draftRow(old: CachedPage | undefined, page: WikiPage): CachedPage {
  const { legacyRelations, retiredType, ...rest } = page;
  return {
    hash: old?.hash ?? '',
    version: old?.version ?? 0,
    review: old?.review ?? 'clean',
    editedBy: old?.editedBy ?? { user: true, ai: false },
    ...rest,
    mtimeMs: old?.mtimeMs ?? page.mtimeMs,
    bookIds: page.bookIds ?? [],
    referenceBooks: page.referenceBooks ?? {},
    noResearchNote: page.noResearchNote === true,
    ...(legacyRelations ? { legacyRelations } : {}),
    ...(retiredType ? { retiredType } : {}),
  };
}

/** 现镜像与草稿重算结果之间的差异，编成本地批次 */
function draftChanges(cur: WikiIndex, next: WikiIndex): LocalChange[] {
  const changes: LocalChange[] = [];
  for (const [rel, page] of next.byRel) {
    const old = cur.byRel.get(rel) as CachedPage | undefined;
    if (old && sameDraftFields(old, page)) continue;
    changes.push({ entity: 'page', op: 'upsert', key: rel, data: draftRow(old, page) });
  }
  for (const rel of cur.byRel.keys()) if (!next.byRel.has(rel)) changes.push({ entity: 'page', op: 'remove', key: rel });
  const targets = new Set([...cur.backlinks.keys(), ...next.backlinks.keys()]);
  for (const rel of targets) {
    const before = cur.backlinks.get(rel) ?? [];
    const after = next.backlinks.get(rel) ?? [];
    if (!sameStrings(before, after)) changes.push({ entity: 'backlinks', op: 'upsert', key: rel, data: [...after] });
  }
  return changes;
}

// ── store ───────────────────────────────────────────────────────────

export const useWikiIndexStore = create<WikiIndexStore>(set => ({
  index: emptyWikiIndex(),
  loading: false,
  indexedRoot: null,
  error: null,
  warnings: [],
  attribution: new Map(),
  reviewStates: new Map(),

  refresh: async () => {
    const root = useWikiStore.getState().root;
    if (!root || useWikiIndexStore.getState().indexedRoot !== root) { await ensureLoaded(root); return; }
    if (!hasService()) return;
    try {
      await getApi().call('pages.refresh', {});
    } catch (e) {
      console.warn('[wikiIndex] refresh failed:', e);
    }
  },

  syncPages: async (rels) => {
    const root = useWikiStore.getState().root;
    if (!root || useWikiIndexStore.getState().indexedRoot !== root) { await ensureLoaded(root); return; }
    const list = [...new Set(rels)].filter(Boolean);
    if (list.length === 0 || !hasService()) return;
    try {
      await getApi().call('pages.refresh', { rels: list });
    } catch (e) {
      console.warn('[wikiIndex] sync failed:', e);
    }
  },

  applyDraft: (rel, text) => {
    const store = useWikiIndexStore.getState();
    // 还没拉过这个根的快照就不插手
    if (store.loading || !store.indexedRoot || store.indexedRoot !== useWikiStore.getState().root) return;
    const page = store.index.byRel.get(rel);
    // 拿缓存里这一页现有的同类字段当基准：上一笔草稿并进去过就是它，被服务的批次盖回磁盘版也跟着回来
    if (page && pageLinkSignature(page) === linkSignature(rel, text, indexLayoutContext(store.index))) return;
    const next = updateWikiIndexPage(store.index, rel, text, page?.mtimeMs ?? null);
    if (next === store.index) return;
    const changes = draftChanges(store.index, next);
    if (changes.length > 0) publishLocal(changes);
  },

  setReviewState: (rel, state) => set(s => {
    if (s.reviewStates.get(rel) === state) return {};
    const next = new Map(s.reviewStates);
    next.set(rel, state);
    return { reviewStates: next };
  }),
}));

/**
 * 立刻只让这一页跟上盘，不等文件监听：MCP 写盘后要马上让索引跟上（回执就是拿它答话的）。
 */
export async function refreshWikiPageNow(root: string, rel: string): Promise<void> {
  if (useWikiStore.getState().root !== root) return;
  await useWikiIndexStore.getState().syncPages([rel]);
}

/**
 * 页面改名落盘之后：重列树，同时请服务只重读挪过的页和改写过链接的页（不整库重读），两边都回来了再一起换上——
 * 中间没有「树里已是新文件、索引里还没有这一页」的那一帧，文件树那一行不会闪没。
 * moves 里的页、原文快照、替身都按新旧路径各对一次（旧的当删掉、新的当新出现）；文件夹由服务列树对账。
 */
export async function settleRenamedPages(
  root: string,
  moves: ReadonlyArray<{ from: string; to: string }>,
  rewritten: ReadonlyArray<{ rel: string; text: string }>,
): Promise<void> {
  const rels = [...moves.flatMap(move => [move.from, move.to]), ...rewritten.map(page => page.rel)];
  const [tree] = await Promise.all([
    listTree(root).catch(() => null),
    useWikiIndexStore.getState().syncPages(rels),
  ]);
  if (useWikiStore.getState().root !== root) return;
  if (tree) useWikiStore.setState({ tree });
  else await useWikiStore.getState().refreshTree();
}

/** 仅测试用：模块级状态跨用例会残留，测试拿它回到干净起点 */
export function __resetWikiIndexScheduling(): void {
  ++loadSeq;
  loading = null;
  extras = { warnings: [], readFailures: [] };
  bookLocations = new Map();
  rootRetries = 0;
  if (rootRetryTimer) clearTimeout(rootRetryTimer);
  rootRetryTimer = null;
  derived = null;
  reviewedHash.clear();
  reviewEpoch++;
}

/**
 * 仅测试用：把一份现成的 WikiIndex（多半是测试用 buildWikiIndex 从内存盘建的）当成服务推来的快照灌进去，
 * 镜像与 entityCache 一起就位。页对象补上服务侧字段的默认值。
 */
export function __seedWikiIndexForTests(root: string, index: WikiIndex): void {
  useWikiStore.setState({ root });
  const pages = [...index.byRel.values()].map(page => draftRow(undefined, page) as unknown as PageMeta);
  bookLocations = index.bookLocations ?? new Map();
  const sources: SourceFile[] = [
    ...[...(index.sourceRefs ?? [])].map(([rel, bookId]) => ({ rel, kind: 'ref' as const, bookId })),
    ...[...(index.sourceSnapshots ?? [])].map(([rel, bookId]) => ({ rel, kind: 'snapshot' as const, bookId })),
  ];
  ++loadSeq;
  loading = null;
  applySnapshot(root, { pages, warnings: index.warnings, readFailures: index.readFailures, sources });
}

/**
 * 索引的加载口（不订阅索引本身）：根变化时拉这个根的快照；之后的新鲜度全靠服务推批次。
 * 只要「有索引可用」而不读它的组件（启动遮罩、工作台）挂这个；要读页面用 src/hooks/data 的窄 hook。
 */
export function useWikiIndexLoader(): void {
  const root = useWikiStore(s => s.root);
  useEffect(() => {
    void ensureLoaded(root);
  }, [root]);
}

/**
 * 整份索引的消费口（加载口 + 订阅整份索引 / 归属 / 审查两态）。整份订阅意味着任何一页保存都重渲，
 * 只给确实展示全库的页面（主题总览）用；其余组件用 src/hooks/data 的窄 hook。
 */
export function useWikiIndex() {
  useWikiIndexLoader();
  const index = useWikiIndexStore(s => s.index);
  const loading = useWikiIndexStore(s => s.loading);
  const warnings = useWikiIndexStore(s => s.warnings);
  const attribution = useWikiIndexStore(s => s.attribution);
  const reviewStates = useWikiIndexStore(s => s.reviewStates);
  const refresh = useWikiIndexStore(s => s.refresh);
  const syncPages = useWikiIndexStore(s => s.syncPages);
  const applyDraft = useWikiIndexStore(s => s.applyDraft);
  return { index, loading, warnings, attribution, reviewStates, refresh, syncPages, applyDraft };
}
