/**
 * relocate — wiki 里一切「改 rel」的唯一入口（主题即文件夹 · 批 1，方案第六节）
 *
 * 页面的身份是 rel，所以挪一个文件 / 文件夹，凡是按 rel 记的状态都得跟着改，漏一处就是一处悬空：
 *   · SQLite `wiki_page_state`：编辑者标位、指纹、审查快照（moveRelStates，文件夹按前缀）；
 *   · settings `wiki_graph_layout_v5`：地图上 `page:<rel>` 节点的坐标（主题落点的键、成员表里的主题与成员都换）；
 *     升级换算要读的老两行 `wiki_graph_layout_v4` / `wiki_graph_groups_v1` 也一起换；
 *   · localStorage：`wenji.topicPins`（固定的主题）、`pageTabs:<主题rel>`（键与里面的标签，原文标签 `book:` 不动）、
 *     `wenji.recent:<root>`（工作台「最近」）；
 *   · `books.rel_path`：挪的是原文文件（或装着原文的文件夹）；
 *   · 主题左栏的手排顺序 `<主题>/.tree-order.json`：改名原地换名字，挪走的从旧文件夹那层摘掉，删掉的摘掉；
 *   · 正文里写死路径的引用：引用块 `:::excerpt{src=<rel>}`、`[文字](路径.md)`、带目录的 `[[目录/名字]]`。
 *     按标题的 `[[名字]]` 不受挪动影响（标题没变），不碰——改标题的那种挪动（主题改名）由调用方另外改写名字链接。
 * 对外三件：
 *   · relocate：真的挪（core 的 wiki_move），再改状态、改正文里的路径引用，最后 git 提交一次、刷新树与索引；
 *   · rekeyRelState：只改状态、不动盘（文件监听认出 Finder 里的挪动、各处改名流程收尾都走它）；
 *   · relocateRemoved：删掉之后的清理（固定、标签、最近、地图里摘掉；原文 rel_path 置空）。
 *
 * 状态是尽力而为的：某一项改不动（读写不了 localStorage、库忙）只记警告，不拦挪动本身——文件已经挪好了，
 * 状态丢了最多是标签回默认、地图重摆、固定少一条。
 */

import { remapAllSavedTabs } from '@/components/wiki/pageTabsStorage';
import { clearBookLocations, rekeyBookLocations } from '@/services/bookLocationService';
import { forgetTreeOrder, rekeyTreeOrder } from '@/services/topics/topicTreeOrder';
import { isTauri } from '@/services/env';
import { rewriteRecentRels } from '@/services/recent/recentStore';
import { normalizeLinkRel } from '@/services/wiki/links';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { remapKnowledgeMapIds } from '@/services/wiki/knowledgeMapStorage';
import { moveRelStates, noteAppRewrite, type PageAttributionPorts } from '@/services/wiki/pageAttribution';
import { applyRelMoves, excerptRelForSource } from '@/services/wiki/wikiLayout';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { commitWiki, moveEntry, readFile, writeFile } from '@/services/wiki/wikiService';
import {
  rewriteMarkdownExcerpts,
  rewriteMarkdownLinks,
  rewriteNativeExcerpts,
  rewriteNativeLinks,
} from '@/services/topics/renameTopic';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

export interface RelMove {
  from: string;
  to: string;
}

export interface RekeyOptions {
  /**
   * 通知开着的界面（标签、导航栈）把旧 rel 换成新的（wikiStore.noteRelMoves）。默认通知；
   * 改名流程自己会跳到新页、换标签，传 false 保持它们原来的界面行为。
   */
  notifyOpenViews?: boolean;
  /** 展开文件夹挪动用的已知 rel（通知界面要逐页的 from/to）；不给就用当前索引里的页面与文件树 */
  knownRels?: Iterable<string>;
  /** wiki_page_state 的读写口（测试注入内存库） */
  statePorts?: PageAttributionPorts;
}

/** 打开中编辑器的写入闸门（同 migrateSourcePages 的 hooks）：改写正文前作废欠着的保存，改完放开 */
export interface RelocateHooks {
  holdWrites?: (rel: string) => Promise<void> | void;
  releaseWrites?: (rel: string, rewritten: boolean) => void;
}

function realMoves(moves: ReadonlyArray<RelMove>): RelMove[] {
  return moves.filter(move => move.from && move.to && move.from !== move.to);
}

async function step(what: string, run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.warn(`[relocate] ${what} failed, skipped:`, e);
  }
}

/** 文件夹挪动展开成逐页的 from/to（界面上开着的标签只认整页的 rel） */
function expandMoves(moves: ReadonlyArray<RelMove>, knownRels: Iterable<string>): RelMove[] {
  const out = new Map<string, string>();
  for (const move of moves) out.set(move.from, move.to);
  for (const rel of knownRels) {
    const to = applyRelMoves(rel, moves);
    if (to !== null) out.set(rel, to);
  }
  return [...out].map(([from, to]) => ({ from, to }));
}

function currentKnownRels(): string[] {
  const index = useWikiIndexStore.getState().index;
  return [...index.byRel.keys(), ...useWikiStore.getState().tree.filter(entry => !entry.isDir).map(entry => entry.relPath)];
}

/**
 * 只改状态、不动盘：mapping 里每一条是文件或文件夹的挪动（文件夹按前缀，`X` 只管 `X` 自己与 `X/…`）。
 * 改的是本文件头列的那几样里除「正文引用」之外的全部。
 */
export async function rekeyRelState(root: string, mapping: ReadonlyArray<RelMove>, opts: RekeyOptions = {}): Promise<void> {
  const moves = realMoves(mapping);
  if (moves.length === 0) return;
  const map = (rel: string) => applyRelMoves(rel, moves);

  await step('wiki_page_state', () => moveRelStates(root, moves, opts.statePorts));
  if (isTauri()) await step('knowledge map', () => remapKnowledgeMapIds(root, map));
  await step('topic pins', () => useTopicPinsStore.getState().rewriteRels(root, rel => map(rel) ?? rel));
  await step('saved tabs', () => remapAllSavedTabs(map));
  await step('recent', () => rewriteRecentRels(root, rel => map(rel) ?? rel));
  await step('book locations', () => rekeyBookLocations(moves, root));
  await step('tree order', () => rekeyTreeOrder(root, moves));

  if (opts.notifyOpenViews !== false) {
    useWikiStore.getState().noteRelMoves(root, expandMoves(moves, opts.knownRels ?? currentKnownRels()));
  }
}

/** rel 在不在这些被删掉的文件 / 文件夹里 */
function removedBy(rels: readonly string[]): (rel: string) => boolean {
  return rel => rels.some(gone => rel === gone || rel.startsWith(`${gone}/`));
}

/**
 * 删掉之后的清理：固定的主题、存下的标签（以它为宿主的那一套）、「最近」、地图坐标与分组里摘掉；
 * 落在里面的原文 rel_path 置空（书留在库里）。wiki_page_state 的行留着不删（审查历史还要用，同 reconcile 的口径）。
 */
export async function relocateRemoved(root: string, rels: readonly string[]): Promise<void> {
  const gone = rels.filter(Boolean);
  if (gone.length === 0) return;
  const isGone = removedBy(gone);
  if (isTauri()) await step('knowledge map', () => remapKnowledgeMapIds(root, rel => (isGone(rel) ? false : null)));
  await step('topic pins', () => useTopicPinsStore.getState().rewriteRels(root, rel => (isGone(rel) ? null : rel)));
  await step('saved tabs', () => remapAllSavedTabs(rel => (isGone(rel) ? false : null)));
  await step('recent', () => rewriteRecentRels(root, rel => (isGone(rel) ? null : rel)));
  await step('book locations', () => clearBookLocations(gone));
  await step('tree order', () => forgetTreeOrder(root, gone));
  await step('refresh', () => refreshAfterChange());
}

/** 正文里一条引用的目标是不是写死了这个 rel（带目录才算；只写名字的按标题解析，挪动不影响它） */
function pathMatcher(oldRel: string): (target: string) => boolean {
  return target => {
    const rel = normalizeLinkRel(target);
    return rel !== null && (rel === oldRel || `${rel}.md` === oldRel);
  };
}

/**
 * 一页全文里写死 oldRel 的引用换成 newRel：`[[目录/名字]]`、`[文字](目录/名字.md)`、引用块 `src=`。
 * 原生主题走节点，其余按 markdown；只写名字的链接、代码里的字面量都不动。复用 renameTopic 的改写函数。
 */
export function rewritePathRefsInText(text: string, oldRel: string, newRel: string): string {
  const matches = pathMatcher(oldRel);
  const native = parseNativeTopic(text);
  if (native) {
    const doc = rewriteNativeExcerpts(rewriteNativeLinks(native.doc, matches, newRel, oldRel), matches, newRel);
    return doc === native.doc ? text : serializeNativeTopic({ ...native, doc });
  }
  return rewriteMarkdownExcerpts(rewriteMarkdownLinks(text, matches, newRel, oldRel), matches, newRel);
}

/**
 * 挪动之后改正文里写死路径的引用。谁引了被挪的页，按挪动前的索引反链找；引用方自己也被挪了的，读写落在新位置。
 * 改写不算用户编辑：标位不动，只把指纹推到改写后那一版（noteAppRewrite）。不提交 git（relocate 统一提交）。
 * 某一页改不动跳过、记警告，不拦其余页。
 */
export async function rewritePathRefs(
  root: string,
  index: WikiIndex,
  moves: ReadonlyArray<RelMove>,
  opts: { hooks?: RelocateHooks; statePorts?: PageAttributionPorts } = {},
): Promise<Array<{ rel: string; text: string }>> {
  const done: Array<{ rel: string; text: string }> = [];
  const real = realMoves(moves);
  const pairs = [...index.byRel.keys()]
    .map(rel => ({ from: rel, to: applyRelMoves(rel, real) }))
    .filter((pair): pair is RelMove => pair.to !== null && pair.to !== pair.from);
  const referrers = new Map<string, RelMove[]>();
  for (const pair of pairs) {
    for (const rel of index.backlinks.get(pair.from) ?? []) {
      const list = referrers.get(rel);
      if (list) list.push(pair);
      else referrers.set(rel, [pair]);
    }
  }
  for (const [rel, targets] of referrers) {
    const actual = applyRelMoves(rel, real) ?? rel;
    await opts.hooks?.holdWrites?.(actual);
    let rewritten = false;
    try {
      const before = await readFile(root, actual);
      const apply = (text: string) => targets.reduce((acc, pair) => rewritePathRefsInText(acc, pair.from, pair.to), text);
      const after = apply(before);
      if (after === before) continue;
      await writeFile(root, actual, after, { commit: false });
      rewritten = true;
      done.push({ rel: actual, text: after });
      await noteAppRewrite(root, actual, { before, after }, apply, opts.statePorts)
        .catch(e => console.warn('[relocate] failed to sync fingerprint, skipped:', actual, e));
    } catch (e) {
      console.warn('[relocate] failed to rewrite path refs, skipped:', actual, e);
    } finally {
      opts.hooks?.releaseWrites?.(actual, rewritten);
    }
  }
  return done;
}

async function refreshAfterChange(): Promise<void> {
  await useWikiStore.getState().refreshTree();
  await useWikiIndexStore.getState().refresh();
}

/**
 * 挪的是原文（书的 rel_path 或网页 / 转写稿快照）时，旁边的「<原文名> 摘录.md」跟着挪、跟着改名。
 * 摘录页在不在看 knownRels（索引里的页面与文件树）；调用方自己已经挪它的不重复加。
 */
export function withExcerptCompanions(
  moves: ReadonlyArray<RelMove>,
  index: Pick<WikiIndex, 'bookLocations' | 'sourceSnapshots'>,
  knownRels: Iterable<string>,
): RelMove[] {
  const sources = new Set<string>([...(index.bookLocations?.values() ?? []), ...(index.sourceSnapshots?.keys() ?? [])]);
  const known = new Set(knownRels);
  const out = [...moves];
  for (const move of moves) {
    if (!sources.has(move.from)) continue;
    const from = excerptRelForSource(move.from);
    if (!known.has(from) || out.some(item => item.from === from)) continue;
    out.push({ from, to: excerptRelForSource(move.to) });
  }
  return out;
}

/**
 * 挪文件 / 文件夹（可以一批）：原文旁边的摘录页一并挪（withExcerptCompanions）；逐条 wiki_move（目标已存在就停在那一条、抛错），已经挪成的照样改状态、
 * 改正文路径引用、提交一次 git、刷新树与索引，然后再把错抛出去。返回实际挪成的那几条。
 */
export async function relocate(
  root: string,
  moves: ReadonlyArray<RelMove>,
  opts: {
    index?: WikiIndex;
    message?: string;
    hooks?: RelocateHooks;
    statePorts?: PageAttributionPorts;
    /** 同 RekeyOptions.notifyOpenViews：改名流程自己跳到新页，传 false */
    notifyOpenViews?: boolean;
    /** 收尾不提交 git（调用方还有别的改写，最后统一提交） */
    commit?: boolean;
    /** 收尾不重列树、不全量重建索引（调用方自己按改了哪几页去对，见 settleRenamedPages） */
    refresh?: boolean;
    /** 正文里写死路径、跟着改写了的页和新正文：refresh: false 时调用方拿它只对这几页 */
    onRewritten?: (pages: ReadonlyArray<{ rel: string; text: string }>) => void;
    /** 实际挪成的那几条；中途失败抛错时也会先报一次，一批里谁成了谁没成靠它分 */
    onDone?: (done: readonly RelMove[]) => void;
  } = {},
): Promise<RelMove[]> {
  const index = opts.index ?? useWikiIndexStore.getState().index;
  const knownRels = [...index.byRel.keys(), ...currentKnownRels()];
  const done: RelMove[] = [];
  let failure: unknown = null;
  for (const move of realMoves(withExcerptCompanions(moves, index, knownRels))) {
    try {
      await moveEntry(root, move.from, move.to);
      done.push(move);
    } catch (e) {
      failure = e;
      break;
    }
  }
  if (done.length > 0) {
    await rekeyRelState(root, done, { knownRels, statePorts: opts.statePorts, notifyOpenViews: opts.notifyOpenViews });
    // 先改写再回报：可选调用 `?.()` 没有回调时连参数都不求值，不能把改写本身塞进参数里
    const rewritten = await rewritePathRefs(root, index, done, { hooks: opts.hooks, statePorts: opts.statePorts });
    opts.onRewritten?.(rewritten);
    // i18n-exception: git 提交信息是数据
    const message = opts.message ?? `wiki: 移动 ${done.map(move => `${move.from} → ${move.to}`).join('；')}`;
    // 提交在后台排队（gitCommit 按根串行、失败只记日志），界面不等它
    if (opts.commit !== false) void step('git commit', () => commitWiki(root, undefined, message));
    if (opts.refresh !== false) await step('refresh', () => refreshAfterChange());
  }
  opts.onDone?.(done);
  if (failure) throw failure;
  return done;
}
