import { useEffect } from 'react';
import { create } from 'zustand';
import i18n from '@/i18n';
import { reconcile, type WikiAttribution } from '@/services/wiki/pageAttribution';
import {
  collectReviewStates,
  getReviewRow,
  isReviewable,
  loadReviewRows,
  pageReviewState,
  type PageReviewState,
} from '@/services/wiki/reviewEngine';
import {
  buildWikiIndex,
  createWikiIndexPorts,
  emptyWikiIndex,
  indexLayoutContext,
  linkSignature,
  moveWikiIndexPage,
  pageLinkSignature,
  rebindBookLocations,
  updateWikiIndexPage,
  type WikiIndex,
} from '@/services/wiki/wikiIndex';
import { listTree } from '@/services/wiki/wikiService';
import { shareWikiIndex } from '@/services/wiki/shareWikiIndex';
import { connectWikiIndexBridge } from './entityBridge';
import { getBookLocations, onBookLocationsChanged } from '@/services/bookLocationService';
import { useWikiStore } from './wikiStore';

/**
 * wikiIndexStore — 全库索引的内存态（问题导向知识库 · 批 2a）
 *
 * 索引全量重建，根变化或用户从外部工具切回来时重来一次（wiki 文件常被外部 agent 直接改）。
 * 自己在编辑器里存的那一页走单页增量（只重读这一页），全量刷新留作外部改动的兜底。
 * 只存内存，不落库；页面通过 useWikiIndex() 消费。
 *
 * 重建这一趟顺手把编辑者归属对账了（批 2d）：正文本来就要全读一遍，对账只是多比一次指纹。
 * 对账落库，所以不挡在索引展示前面——索引先上屏，归属算完再补上头像。
 * 审查三态（批 4b）吃同一份正文：读一次审查行就能把整库的三态算出来，与对账并行，同样不挡索引。
 *
 * 主题即文件夹（批 1）：建索引时顺带从书库取原文位置（books.rel_path），新布局主题页的原文由它推出。
 * 书库里的位置变了（导入 / 删除 / 挪动，见 bookLocationService 的广播）不重读盘，换一份位置重新装配即可。
 */
interface WikiIndexStore {
  index: WikiIndex;
  loading: boolean;
  indexedRoot: string | null;
  error: string | null;
  warnings: string[];
  /** rel → 被谁编辑过；对账完成前是空的（页面上就是不出头像） */
  attribution: WikiAttribution;
  /** rel → 审查三态；只含 question / output 两类，算完之前是空的 */
  reviewStates: Map<string, PageReviewState>;
  /**
   * 全量重建。`background`：已经建好的同一个根在后台对一遍盘（切回窗口那种），不亮 loading、
   * 途中有单页增量 / 草稿并进来就把这一趟作废；盘面没变则索引对象原样保留，订阅方不重渲染
   */
  refresh: (opts?: { background?: boolean }) => Promise<void>;
  /** 攒一会儿再重建：自动保存那种连发的触发点走这条，免得每敲几个字就全量扫一遍盘 */
  refreshSoon: () => void;
  /** 攒一会儿再只重读这一页：自己编辑保存走这条，其余页复用上一轮的解析产物 */
  updatePageSoon: (rel: string) => void;
  /** 单页局部更新：保留/撤销/我看过了 之后徽标要马上跟着变，不必等下一次全量重建 */
  setReviewState: (rel: string, state: PageReviewState) => void;
  /**
   * 编辑器里还没落盘的全文：链接相关的部分（正文链接、页头关系、归属书）变了才立刻并进索引，
   * 地图不等保存就跟上；打字不动链接时什么也不做。落盘后照旧走 updatePageSoon 以磁盘为准再对一遍
   */
  applyDraft: (rel: string, text: string) => void;
}

/** 并发/迟到的重建结果按序号丢弃，避免旧结果盖掉新索引 */
let buildSeq = 0;

/** refreshSoon / updatePageSoon 共用的合并窗口：停笔落盘后再等这么久，期间又存了就从头计时 */
const REFRESH_SOON_DELAY = 1500;
let soonTimer: ReturnType<typeof setTimeout> | null = null;
/** 窗口里攒下的活：'all' = 全量重建，Set = 这几页各走增量。全量一旦攒上就盖过单页 */
let pending: 'all' | Set<string> | null = null;
/** 攒这批活时的根。根变了旧账作废——增量吃的是上一个根的索引 */
let pendingRoot: string | null = null;
/** 成功全量建过一次，才有底可供增量改 */
let built = false;
/** 正在全量重建的是哪个根：页面挂载时据此判断「这个根已经在建了」，不重复开一趟 */
let buildingRoot: string | null = null;
/** 全量重建途中书库位置又变了：那一趟读的位置可能已经过期，建完再换一次 */
let locationsStale = false;
/** 上一次全量重建（开始）的时间：切回窗口的节流按它算，全应用共用一份 */
let lastFullBuildAt = 0;
/**
 * 上一次全量重建读到的盘面：根、树（路径 + 修改时间）、正文、原文位置，以及据此建出的索引。
 * 下一趟读到的一模一样、且索引期间没被增量改过，就沿用旧索引对象（见 refresh）。
 */
let lastBuild: { root: string; index: WikiIndex; treeSig: string; texts: Map<string, string>; locSig: string } | null = null;
/** 主进程文件监听已经接上的根（useWikiWatcher 报上来）：外部改动有它逐批跟上 */
let watchedRoot: string | null = null;

/**
 * 仅测试用：模块级的窗口状态跨用例会残留，测试拿它回到干净起点。
 */
export function __resetWikiIndexScheduling() {
  if (soonTimer) clearTimeout(soonTimer);
  soonTimer = null;
  pending = null;
  pendingRoot = null;
  built = false;
  buildingRoot = null;
  locationsStale = false;
  lastFullBuildAt = 0;
  lastBuild = null;
  watchedRoot = null;
}

/** useWikiWatcher 接上 / 断开某个根的文件监听时调；null = 没在监听 */
export function setWikiWatchedRoot(root: string | null) {
  watchedRoot = root;
}

/** 没有文件监听时，切回窗口 2 秒内不重复整库重读 */
const FOCUS_REFRESH_GAP = 2000;
/** 有文件监听时外部改动已经逐批跟上，切回窗口只做低频兜底（防监听漏报） */
const WATCHED_FOCUS_REFRESH_GAP = 5 * 60_000;

/**
 * 切回窗口的全量刷新：全应用只挂一个监听（之前每个 useWikiIndex 各挂一个、各自节流，
 * 主题页上同时挂着三五处，切回一次就整库重读三五遍）。走后台模式，盘面没变什么都不换。
 */
function onWindowFocus() {
  const root = useWikiStore.getState().root;
  if (!root) return;
  const gap = root === watchedRoot ? WATCHED_FOCUS_REFRESH_GAP : FOCUS_REFRESH_GAP;
  if (Date.now() - lastFullBuildAt < gap) return;
  void useWikiIndexStore.getState().refresh({ background: true });
}
let focusUsers = 0;

const treeSignature = (tree: ReadonlyArray<{ relPath: string; isDir: boolean; mtimeMs?: number | null }>) =>
  tree.map(e => `${e.relPath}\u0000${e.isDir ? 1 : 0}\u0000${e.mtimeMs ?? ''}`).join('\u0001');
const locationsSignature = (locations: ReadonlyMap<string, string>) =>
  [...locations].map(([k, v]) => `${k}\u0000${v}`).sort().join('\u0001');
function sameTexts(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [rel, text] of a) if (b.get(rel) !== text) return false;
  return true;
}
/** 归属 / 审查三态这种小表：内容一样就别换新 Map，免得订阅方白白重渲染 */
function sameMapContent<V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (!b.has(key)) return false;
    const other = b.get(key);
    if (other !== value && JSON.stringify(other) !== JSON.stringify(value)) return false;
  }
  return true;
}

/**
 * 要发布的新索引与现有索引做结构共享（见 shareWikiIndex）：没变的页对象 / 反链数组沿用旧引用，
 * 整份都没变就返回现有索引本身——调用方据此跳过 setState，按页订阅的组件只在自己那页变了才重渲。
 */
function shareWithCurrent(next: WikiIndex): WikiIndex {
  return shareWikiIndex(useWikiIndexStore.getState().index, next);
}

/** 书库的原文位置变了：有底就换一份位置重新装配（不读盘）；正在全量重建就等它建完再换 */
async function rebindLocations(): Promise<void> {
  const store = useWikiIndexStore.getState();
  if (!built || !store.indexedRoot) return;
  if (store.loading) { locationsStale = true; return; }
  const seq = buildSeq;
  const locations = await getBookLocations().catch(() => null);
  const now = useWikiIndexStore.getState();
  if (!locations || seq !== buildSeq || now.loading || now.indexedRoot !== useWikiStore.getState().root) return;
  const next = shareWithCurrent(rebindBookLocations(now.index, locations));
  if (next !== now.index) useWikiIndexStore.setState({ index: next, warnings: next.warnings });
}

onBookLocationsChanged(() => { void rebindLocations(); });

/** 攒活时记下根，根一换就把旧账丢掉重来 */
function notePendingRoot(root: string | null) {
  if (pendingRoot !== root) pending = null;
  pendingRoot = root;
}

function armSoonTimer() {
  if (soonTimer) clearTimeout(soonTimer);
  soonTimer = setTimeout(() => {
    soonTimer = null;
    // 正在重建的那一趟读的是改动落盘前的盘面，等它跑完再排一轮，别跟它抢
    if (useWikiIndexStore.getState().loading) { armSoonTimer(); return; }
    const job = pending;
    pending = null;
    if (!job) return;
    const root = useWikiStore.getState().root;
    // 没有底、或根已经不是攒活时那个 → 增量无从谈起，全量重来
    if (job === 'all' || !built || root !== pendingRoot || !root) { void useWikiIndexStore.getState().refresh(); return; }
    for (const rel of job) void updateOnePage(root, rel);
  }, REFRESH_SOON_DELAY);
}

/**
 * 单页增量：只重读这一页，装配段照旧跑全套，得到的索引与全量重建等价。
 * 归属与审查三态只对这一页跟一下，其余页维持上一轮结果。
 */
async function updateOnePage(root: string, rel: string) {
  const seq = buildSeq;
  let text: string;
  try {
    text = await createWikiIndexPorts(root).readFile(rel);
  } catch {
    // 读不到多半是被改名/删掉了，这种结构性变化只有全量认得
    void useWikiIndexStore.getState().refresh();
    return;
  }
  const store = useWikiIndexStore.getState();
  if (store.loading || seq !== buildSeq || root !== useWikiStore.getState().root) return;

  const next = shareWithCurrent(updateWikiIndexPage(store.index, rel, text, Date.now()));
  if (next !== store.index) useWikiIndexStore.setState({ index: next, warnings: next.warnings });

  void reconcile(root, [{ rel, content: text }])
    .then(attribution => { if (seq === buildSeq) useWikiIndexStore.setState({ attribution }); })
    .catch(() => { /* 归属只是锦上添花，对账失败就维持现状 */ });

  const type = next.byRel.get(rel)?.type;
  if (type && isReviewable(type)) {
    void getReviewRow(root, rel)
      .then(row => useWikiIndexStore.getState().setReviewState(rel, pageReviewState(row, text)))
      .catch(() => { /* 读不到审查行就维持原徽标 */ });
  }
}

/**
 * 立刻只重读这一页，不进防抖窗口：MCP 写盘后要马上让索引跟上（回执就是拿它答话的），
 * 界面上那几条自动保存的触发点照旧走 updatePageSoon。
 */
export async function refreshWikiPageNow(root: string, rel: string): Promise<void> {
  await updateOnePage(root, rel);
}

/**
 * 页面改名落盘之后：列一次目录、只重读改了名的页和改写过链接的页，树与索引背靠背一起换——
 * 中间没有「树里已是新文件、索引里还没有这一页」的那一帧，文件树那一行不会闪没。
 * 不整库重读：调用方把改写过的页（按名字改的链接、relocate 报上来的写死路径）都交进 rewritten。
 * moves 里的页、原文快照、替身都按新路径重读一遍；二进制原文不在索引里，跳过。
 * 索引还没建好或正在重建时退回老路：重列树、全量重建。
 */
export async function settleRenamedPages(
  root: string,
  moves: ReadonlyArray<{ from: string; to: string }>,
  rewritten: ReadonlyArray<{ rel: string; text: string }>,
): Promise<void> {
  const seq = buildSeq;
  const fallback = async () => {
    await useWikiStore.getState().refreshTree();
    await useWikiIndexStore.getState().refresh();
  };
  const ready = () => {
    const store = useWikiIndexStore.getState();
    return built && !store.loading && seq === buildSeq && store.indexedRoot === root && useWikiStore.getState().root === root;
  };
  if (!ready()) { await fallback(); return; }
  const ports = createWikiIndexPorts(root);
  let tree: Awaited<ReturnType<typeof listTree>>;
  let moved: Array<{ from: string; to: string; text: string }>;
  try {
    const { index } = useWikiIndexStore.getState();
    const indexed = (rel: string) => index.byRel.has(rel) || !!index.sourceRefs?.has(rel) || !!index.sourceSnapshots?.has(rel);
    [tree, moved] = await Promise.all([
      listTree(root),
      Promise.all(moves.filter(move => indexed(move.from)).map(async move => ({ ...move, text: await ports.readFile(move.to) }))),
    ]);
  } catch {
    await fallback();
    return;
  }
  if (!ready()) { await fallback(); return; }
  const now = Date.now();
  let next = useWikiIndexStore.getState().index;
  for (const move of moved) next = moveWikiIndexPage(next, move.from, move.to, move.text, now);
  for (const page of rewritten) next = updateWikiIndexPage(next, page.rel, page.text, now);
  next = shareWithCurrent(next);
  useWikiStore.setState({ tree });
  if (next !== useWikiIndexStore.getState().index) useWikiIndexStore.setState({ index: next, warnings: next.warnings });
}

export const useWikiIndexStore = create<WikiIndexStore>(set => ({
  index: emptyWikiIndex(),
  loading: false,
  indexedRoot: null,
  error: null,
  warnings: [],
  attribution: new Map(),
  reviewStates: new Map(),

  refreshSoon: () => {
    notePendingRoot(useWikiStore.getState().root);
    pending = 'all';
    armSoonTimer();
  },

  updatePageSoon: (rel) => {
    notePendingRoot(useWikiStore.getState().root);
    if (pending !== 'all') {
      if (pending) pending.add(rel);
      else pending = new Set([rel]);
    }
    armSoonTimer();
  },

  applyDraft: (rel, text) => {
    const store = useWikiIndexStore.getState();
    // 没有底（还没建过、根已换、正在重建）就不插手，等全量那一趟
    if (!built || store.loading || !store.indexedRoot || store.indexedRoot !== useWikiStore.getState().root) return;
    const page = store.index.byRel.get(rel);
    // 拿索引里这一页现有的同类字段当基准：上一笔草稿并进去过就是它，被全量重建盖回磁盘版也跟着回来
    if (page && pageLinkSignature(page) === linkSignature(rel, text, indexLayoutContext(store.index))) return;
    const next = shareWithCurrent(updateWikiIndexPage(store.index, rel, text, page?.mtimeMs ?? null));
    if (next === store.index) return;
    set({ index: next, warnings: next.warnings });
  },

  setReviewState: (rel, state) => set(s => {
    const next = new Map(s.reviewStates);
    next.set(rel, state);
    return { reviewStates: next };
  }),

  refresh: async (opts) => {
    const root = useWikiStore.getState().root;
    const seq = ++buildSeq;
    lastFullBuildAt = Date.now();
    if (!root) {
      lastBuild = null;
      set({
        index: emptyWikiIndex(),
        warnings: [],
        attribution: new Map(),
        reviewStates: new Map(),
        loading: false,
        indexedRoot: null,
        error: null,
      });
      return;
    }
    const before = useWikiIndexStore.getState();
    // 后台模式只用在已经建好的同一个根上；否则照常亮 loading（其余写入方据此让路）
    const background = !!opts?.background && built && !before.loading && before.indexedRoot === root;
    const startIndex = before.index;
    if (before.indexedRoot !== root) {
      built = false;
      lastBuild = null;
      set({ index: emptyWikiIndex(), indexedRoot: null, warnings: [], attribution: new Map(), reviewStates: new Map() });
    }
    if (!background) {
      set({ loading: true, error: null });
      buildingRoot = root;
    }
    locationsStale = false;
    // 建索引读到的正文顺手留一份给归属对账，不为此再读一遍盘
    const ports = createWikiIndexPorts(root);
    const texts = new Map<string, string>();
    let treeSig = '';
    // 原文位置读不到就当没有（老布局本来就用不上）：新布局主题页暂时显示没有原文，下一次位置变化或重建再补上
    const bookLocations = await getBookLocations().catch(() => new Map<string, string>());
    const built$ = await buildWikiIndex({
      listTree: async () => {
        const tree = await ports.listTree();
        treeSig = treeSignature(tree);
        return tree;
      },
      readFile: async rel => {
        const text = await ports.readFile(rel);
        texts.set(rel, text);
        return text;
      },
    }, { bookLocations }).catch(() => null);
    if (seq !== buildSeq || root !== useWikiStore.getState().root) return;
    if (!background) buildingRoot = null;
    if (!built$) { set({ loading: false, error: i18n.t('map:index.readFailed') }); return; }
    const now = useWikiIndexStore.getState();
    // 后台这一趟途中索引被单页增量 / 草稿 / 改名收尾改过：它读的盘面可能早于那次写入，以那边为准，这一趟作废
    if (background && now.index !== startIndex) return;

    const locSig = locationsSignature(bookLocations);
    // 盘面与上一趟一模一样、索引期间也没被别处改过：沿用旧索引对象，侧栏 / 树 / 地图都不用重算
    const unchanged = !!lastBuild && lastBuild.root === root && lastBuild.index === now.index
      && lastBuild.treeSig === treeSig && lastBuild.locSig === locSig && sameTexts(lastBuild.texts, texts);
    // 同一个根上重建：与现有索引结构共享，只有真变了的页换新对象
    const index = unchanged ? now.index : (now.indexedRoot === root ? shareWikiIndex(now.index, built$) : built$);
    lastBuild = { root, index, treeSig, texts, locSig };
    if (unchanged || index === now.index) {
      if (now.loading || now.error !== null) set({ loading: false, error: null });
    } else {
      set({ index, indexedRoot: root, warnings: index.warnings, loading: false, error: null });
    }
    built = true; // 有底了，之后的单页保存可以走增量
    if (locationsStale) { locationsStale = false; void rebindLocations(); }

    // 归属对账落库，不挡索引上屏；迟到的结果同样按序号丢弃。内容没变就不换新 Map
    const pages = [...texts].map(([rel, content]) => ({ rel, content }));
    void reconcile(root, pages)
      .then(attribution => {
        if (seq !== buildSeq) return;
        if (!sameMapContent(useWikiIndexStore.getState().attribution, attribution)) set({ attribution });
      })
      .catch(() => { /* 归属只是锦上添花，对账失败就维持现状 */ });

    // 审查三态：只对参与审查的三类页面算（摘录、主题总结与索引外的页不进审查）
    const reviewPages = [...texts]
      .map(([rel, content]) => ({ rel, type: index.byRel.get(rel)?.type, content }))
      .filter((p): p is { rel: string; type: NonNullable<typeof p.type>; content: string } =>
        p.type !== undefined && isReviewable(p.type));
    void loadReviewRows(root)
      .then(rows => {
        if (seq !== buildSeq) return;
        const reviewStates = collectReviewStates(reviewPages, rows);
        if (!sameMapContent(useWikiIndexStore.getState().reviewStates, reviewStates)) set({ reviewStates });
      })
      .catch(() => { /* 读不到审查行就整块静默，不出徽标 */ });
  },
}));

// 过渡期，任务 6/9 推真批次后删除：索引变化本地差分成页面 / 反链变更批次，喂给 entityCache（窄订阅 hook 的数据源）
connectWikiIndexBridge(useWikiIndexStore);

/**
 * 索引的加载口（不订阅索引本身）：根变化时重建；窗口重新聚焦时在后台对一遍盘（全应用一个监听，见 onWindowFocus）。
 * 没有文件监听时 2 秒内不重复刷，外部工具直接改盘全靠这一趟兜底；监听接上后外部改动由 useWikiWatcher
 * 逐批跟上，切回窗口只做 5 分钟一次的低频兜底。盘面没变时索引对象原样保留。
 * 页面自己写盘的改动不必等失焦：落盘后调 updatePageSoon(rel)，攒一下只重读这一页。
 *
 * 只要「有索引可用」而不读它的组件（启动遮罩、工作台）挂这个；要读页面用 src/hooks/data 的窄 hook。
 */
export function useWikiIndexLoader(): void {
  const refresh = useWikiIndexStore(s => s.refresh);
  const root = useWikiStore(s => s.root);

  // 只在这个根还没建过索引时建：切页挂载不再整库重读（重读期间侧栏「待归类」、地图都会闪一下）。
  // 之后的新鲜度靠：自己保存走单页增量、MCP / 助手写盘后 mcpBridgeService 通知、切回窗口全量重建。
  useEffect(() => {
    const state = useWikiIndexStore.getState();
    if (root && (state.indexedRoot === root || (state.loading && buildingRoot === root))) return;
    void refresh();
  }, [root, refresh]);

  // 切回窗口的兜底刷新全应用共用一个监听（见 onWindowFocus），这里只登记「有人在用索引」
  useEffect(() => {
    if (focusUsers++ === 0) window.addEventListener('focus', onWindowFocus);
    return () => { if (--focusUsers === 0) window.removeEventListener('focus', onWindowFocus); };
  }, []);
}

/**
 * 整份索引的消费口（加载口 + 订阅整份索引 / 归属 / 审查三态）。整份订阅意味着任何一页保存都重渲，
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
  const refreshSoon = useWikiIndexStore(s => s.refreshSoon);
  const updatePageSoon = useWikiIndexStore(s => s.updatePageSoon);
  const applyDraft = useWikiIndexStore(s => s.applyDraft);
  return { index, loading, warnings, attribution, reviewStates, refresh, refreshSoon, updatePageSoon, applyDraft };
}
