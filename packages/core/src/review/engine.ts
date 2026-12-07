/**
 * 审查引擎（从界面 src/services/wiki/reviewEngine.ts 搬进 core，架构评审任务 14）：知识库服务的索引与界面
 * 判「这一页有没有待审查改动」用同一份口径。
 *
 * 审查只针对一种情况：这一页有用户自己写的内容（wiki_page_state.edited_by_user），而一次外部改动
 * （Claude 经 MCP / 别的软件）改了**正文**。只动页头的改动不算；用户没写过的页（AI 新建的）不审；
 * 用户在应用里自己保存的不审——每次保存快照都推到这一版全文。
 *
 * 语义（方向别搞反）：磁盘上的文件**已经是新版本**，agent 直接写，没有暂存区。
 *   · ✓ 保留 = 认可这条改动 → 快照向当前内容靠拢（acceptChange 产出新快照），磁盘文件不动。
 *   · ✗ 撤销 = 拒绝这条改动 → 那一段回滚成快照里的版本（revertChange 产出新的文件全文，写盘由调用方做）。
 *
 * 两处依赖编辑器的口径由调用方注入（configureReviewEngine），core 里给的是轻量默认：
 *   · migrateMarkdown：快照是老 markdown、当前是原生主题（或反过来）时把 markdown 换成原生文档再比。界面注入编辑器那套
 *     markdown → TipTap 转换；服务里没有编辑器，默认不转，混合格式按「去掉块 id 与空白后的正文」粗比（只影响存量老快照）。
 *   · listBlockTexts：列表项里的块 id 也要剥（判等不看块 id）。界面用 markdown 词法器认列表；默认按行首列表符号认。
 */
import type { PageType } from '../api/schema.js';
import { BLOCK_ID_TAIL, stripBlockId } from '../wikiIndex/refs.js';
import { parseNativeTopic, serializeNativeTopic, type NativeTopicDocument } from '../service/migrations/nativeTopic.js';
import {
  blockTextsEqual,
  insertBlock,
  joinBlocks,
  removeBlock,
  replaceBlock,
  splitBlocks,
  type ReviewBlock,
  type ReviewBlockDoc,
} from './blocks.js';
import { compareNode, stableJson } from './compare.js';
import { diffBlocks, type ReviewChange } from './diff.js';

export { reviewNodeKey } from './compare.js';

type WikiPageType = PageType;

export interface ReviewEngineConfig {
  /** markdown 全文 → 原生主题信封（编辑器那套）；不给 = 混合格式粗比 */
  migrateMarkdown?: (markdown: string) => NativeTopicDocument;
  /** markdown 里挂在列表项上的块 id → 去掉块 id 的文字 */
  listBlockTexts?: (markdown: string) => ReadonlyMap<string, string>;
}

const config: ReviewEngineConfig = {};

/** 界面启动时注入编辑器口径（只调一次；测试可以覆盖） */
export function configureReviewEngine(next: ReviewEngineConfig): void {
  Object.assign(config, next);
}

/** 行首是列表符号的行（含任务项），行尾块 id 也算列表块的 id */
const LIST_LINE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?(.*)$/;

function defaultListBlockTexts(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!/\^[a-z0-9]{4,12}/.test(markdown)) return out;
  for (const line of markdown.split(/\r?\n/)) {
    const m = LIST_LINE.exec(line);
    if (!m) continue;
    const id = BLOCK_ID_TAIL.exec(m[1])?.[1];
    if (id) out.set(id, stripBlockId(m[1]).trim());
  }
  return out;
}

function listBlockTexts(markdown: string): ReadonlyMap<string, string> {
  return (config.listBlockTexts ?? defaultListBlockTexts)(markdown);
}

/** 顶层段落行尾的块 id（不是列表、引用、缩进代码） */
function isBlockIdLine(line: string): boolean {
  if (/^ {4,}|^\t/.test(line)) return false;
  return !/^[ \t]*(?:[-*+]|\d+[.)])[ \t]|^[ \t]*>/.test(line);
}

function stripBlockIdLine(line: string, lists?: ReadonlyMap<string, string>): string {
  const id = BLOCK_ID_TAIL.exec(line)?.[1];
  return isBlockIdLine(line) || (id && lists?.has(id)) ? stripBlockId(line) : line;
}

/** 一页的审查状态：已审查 / 有未审查改动 */
export type PageReviewState = 'clean' | 'dirty';

/** 审查判定要的那几列 */
export type ReviewInput = { reviewSnapshot: string | null; editedByUser: boolean };

/**
 * 参与审查的两类页面：主题，加上主题总结（用户主要在这里写字，MCP 的 edit_page 会改它）。
 * 摘录是原文划下来的，log 与 CLAUDE.md 不是知识页，都不进审查
 */
export const REVIEWABLE_PAGE_TYPES: WikiPageType[] = ['question', 'output'];

export function isReviewable(type: WikiPageType): boolean {
  return REVIEWABLE_PAGE_TYPES.includes(type);
}

// ── 比较口径 ──────────────────────────────────────────────────────────────

/**
 * 只用于比较的文本：剥掉顶层与列表段落行尾的块 id（` ^k3f9a2`）。
 * 「复制带出处」会往源段落写块 id，那不是内容改动，不该把整页顶成有未审查改动。
 *
 * 归一化只进判等，绝不进写回：块 id 是正文里出处角标的落点，从写回的文本里漏掉一个，
 * 对应的角标就变成「来源已删除」。
 */
function compareText(text: string, lists: ReadonlyMap<string, string>): string {
  return text.split(/\r?\n/).map(line => stripBlockIdLine(line, lists)).join('\n');
}

/** 混合格式（一边原生、一边 markdown）又没有注入转换时的粗比口径：原生那边取正文里的文字 */
function nativePlainText(node: { text?: string; content?: Array<{ text?: string; content?: unknown[] }> }): string {
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map(child => nativePlainText(child as never)).join('\n');
}

function coarseComparable(text: string): string {
  const native = parseNativeTopic(text);
  const body = native ? nativePlainText(native.doc as never) : text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');
  return body.split(/\r?\n/).map(line => stripBlockId(line).replace(/[ \t]+$/, '')).filter(line => line.trim() !== '').join('\n');
}

function reviewDocuments(snapshot: string, current: string): [ReviewBlockDoc, ReviewBlockDoc] {
  const nativeSnapshot = parseNativeTopic(snapshot);
  const nativeCurrent = parseNativeTopic(current);
  if ((nativeSnapshot || nativeCurrent) && (nativeSnapshot && nativeCurrent || config.migrateMarkdown)) {
    const migrate = config.migrateMarkdown!;
    return [
      splitBlocks(nativeSnapshot ? snapshot : serializeNativeTopic(migrate(snapshot))),
      splitBlocks(nativeCurrent ? current : serializeNativeTopic(migrate(current))),
    ];
  }
  return [splitBlocks(snapshot), splitBlocks(current)];
}

/** 块序列的比较用副本；accept / revert 写回一律用原始块 */
function compareBlocks(blocks: ReviewBlock[]): ReviewBlock[] {
  const lists = listBlockTexts(blocks.filter(block => block.kind !== 'tiptap').map(block => block.before + block.text).join(''));
  return blocks.map(block => ({ ...block, text: block.kind === 'tiptap'
    ? stableJson(compareNode(JSON.parse(block.text)))
    : compareText(block.text, lists) }));
}

/** 按比较口径判等：块 id 的有无不算差别 */
function blocksEqualIgnoringIds(a: ReviewBlock[], b: ReviewBlock[]): boolean {
  return blockTextsEqual(compareBlocks(a), compareBlocks(b));
}

/** 按比较口径 diff。条目里的下标对得上原始块序列（归一化是逐块一对一的） */
function diffDocs(snapDoc: ReviewBlockDoc, curDoc: ReviewBlockDoc): ReviewChange[] {
  return diffBlocks(compareBlocks(snapDoc.blocks), compareBlocks(curDoc.blocks));
}

// ── 状态判定 ──────────────────────────────────────────────────────────────

/**
 * 两态：用户没写过这一页、或没有快照 → clean；快照与当前内容一致 → clean；
 * 正文有待审查条目 → dirty。
 * 「一致」放宽到块级——只差空行数量这种纯空白改动、只多了个行尾块 id、只动了页头，
 * 都不该让页面卡在 dirty。
 */
export function pageReviewState(
  row: ReviewInput | null | undefined,
  currentContent: string,
): PageReviewState {
  if (!row || !row.editedByUser || row.reviewSnapshot === null) return 'clean';
  if (row.reviewSnapshot === currentContent) return 'clean';
  if (!config.migrateMarkdown && !parseNativeTopic(row.reviewSnapshot) !== !parseNativeTopic(currentContent)) {
    return coarseComparable(row.reviewSnapshot) === coarseComparable(currentContent) ? 'clean' : 'dirty';
  }
  return listChanges(row, currentContent).length === 0 ? 'clean' : 'dirty';
}

/** 列出一页待审查的条目：只列正文，页头的改动不审；用户没写过的页、没有快照的页不出条目 */
export function listChanges(
  row: ReviewInput | null | undefined,
  currentContent: string,
): ReviewChange[] {
  if (!row || !row.editedByUser || row.reviewSnapshot === null) return [];
  return diffDocs(...reviewDocuments(row.reviewSnapshot, currentContent)).filter(change => !change.isFrontmatter);
}

// ── 逐条应用 ──────────────────────────────────────────────────────────────

/**
 * 处理完这一条之后两边块序列就一样了 → 直接返回对方全文。
 * 块间空白（空行多少、文末换行）不参与 diff，只有整份取过来才能逐字节收敛。
 *
 * 判等口径由调用方给，两个方向不一样：保留是往当前内容收敛，当前内容的块 id 只多不少，
 * 按 diff 的口径（忽略块 id）判就行；撤销是往快照收敛，快照可能还没记上新写的块 id，
 * 只差块 id 时整份取过来等于把源页面的 ` ^id` 删了，所以必须逐字节严格判等。
 * 两条路返回的都是未归一化的原文。
 */
function settle(
  doc: ReviewBlockDoc,
  target: ReviewBlockDoc,
  targetText: string,
  equal: (a: ReviewBlock[], b: ReviewBlock[]) => boolean,
): string {
  return equal(doc.blocks, target.blocks) ? targetText : joinBlocks(doc);
}

/**
 * ✓ 保留：把这条改动应用到快照上，产出新快照。磁盘文件不动。
 * id 找不到（页面在这中间又被改写了）就原样返回，调用方重算列表即可。
 */
export function acceptChange(snapshot: string, current: string, changeId: string): string {
  const [snapDoc, curDoc] = reviewDocuments(snapshot, current);
  const change = diffDocs(snapDoc, curDoc).find(c => c.id === changeId);
  if (!change) return snapshot;

  let next: ReviewBlockDoc;
  if (change.kind === 'rewritten') {
    next = replaceBlock(snapDoc, change.snapshotIndex, curDoc.blocks[change.anchorIndex]);
  } else if (change.kind === 'added') {
    next = insertBlock(snapDoc, change.snapshotIndex, curDoc.blocks[change.anchorIndex]);
  } else {
    next = removeBlock(snapDoc, change.snapshotIndex);
  }
  return settle(next, curDoc, curDoc.native && !parseNativeTopic(current) ? joinBlocks(curDoc) : current, blocksEqualIgnoringIds);
}

/**
 * ✗ 撤销：把这一段回滚成快照里的版本，产出新的文件全文（写盘由调用方做）。
 */
export function revertChange(current: string, snapshot: string, changeId: string): string {
  const [snapDoc, curDoc] = reviewDocuments(snapshot, current);
  const change = diffDocs(snapDoc, curDoc).find(c => c.id === changeId);
  if (!change) return current;

  let next: ReviewBlockDoc;
  if (change.kind === 'rewritten') {
    next = replaceBlock(curDoc, change.anchorIndex, snapDoc.blocks[change.snapshotIndex]);
  } else if (change.kind === 'added') {
    next = removeBlock(curDoc, change.anchorIndex);
  } else {
    next = insertBlock(curDoc, change.anchorIndex, snapDoc.blocks[change.snapshotIndex]);
  }
  return settle(next, snapDoc, snapDoc.native && !parseNativeTopic(snapshot) ? joinBlocks(snapDoc) : snapshot, blockTextsEqual);
}

// ── 汇总（纯内存，不走 SQL 聚合） ────────────────────────────────────────

export interface ReviewPageInput {
  rel: string;
  type: WikiPageType;
  content: string;
}

/** 可审查页面的状态表：rel → 两态。不参与审查的类型、用户没写过的页直接不出现 */
export function collectReviewStates(
  pages: ReviewPageInput[],
  rows: ReadonlyMap<string, ReviewInput>,
): Map<string, PageReviewState> {
  const states = new Map<string, PageReviewState>();
  for (const page of pages) {
    if (!isReviewable(page.type)) continue;
    const row = rows.get(page.rel);
    if (!row?.editedByUser) continue;
    states.set(page.rel, pageReviewState(row, page.content));
  }
  return states;
}
