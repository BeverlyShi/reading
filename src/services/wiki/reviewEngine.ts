/**
 * reviewEngine — 逐条审查外部 agent 的改动（问题导向知识库 · 批 4a）
 *
 * 审查只针对一种情况：这一页有用户自己写的内容（wiki_page_state.edited_by_user），而一次外部改动
 * （Claude 经 MCP / 别的软件）改了**正文**。只动页头（归属、状态、关系、book_ids）的改动不算；
 * 用户没写过的页（AI 新建的）不审；用户在应用里自己保存的不审——每次保存快照都推到这一版全文
 * （见 pageAttribution.markUserEdit）。待审查不锁页：页面照常可写，用户接着写并保存 = 全部保留。
 *
 * 语义（方向别搞反）：磁盘上的文件**已经是新版本**，agent 直接写，没有暂存区。
 *   · ✓ 保留 = 认可这条改动 → 快照向当前内容靠拢（acceptChange 产出新快照），磁盘文件不动。
 *   · ✗ 撤销 = 拒绝这条改动 → 那一段回滚成快照里的版本（revertChange 产出新的文件全文，
 *     写盘由调用方做）。
 * 两个方向都往「快照 == 当前内容」收敛，条目处理完页面自然变已审查。
 * 唯一的整页动作是 markReviewed（全部保留）：快照直接对齐到当前全文。
 *
 * 每处理一条，调用方重新 diff 刷新列表：id 只保证同一轮内稳定。
 * DB 访问复用 pageAttribution 的 ports（同一张 wiki_page_state 表，v98 的两列就是给这里留的）。
 */

import type { WikiPageType } from './wikiIndex';
import { isListBlock, listBlockTexts, stripBlockIdLine } from './blockIds';
import type { JSONContent } from '@tiptap/react';
import { parseNativeTopic, serializeNativeTopic } from './nativeTopic';
import { migrateTopicMarkdown } from './topicDocument';
import {
  blockTextsEqual,
  insertBlock,
  joinBlocks,
  removeBlock,
  replaceBlock,
  splitBlocks,
  type ReviewBlock,
  type ReviewBlockDoc,
} from './reviewBlocks';
import { diffBlocks, type ReviewChange } from './reviewDiff';
import {
  createPageAttributionPorts,
  hashContent,
  type PageAttributionPorts,
} from './pageAttribution';

/** 审查用的 DB 口子与归属是同一套 */
export type ReviewPorts = PageAttributionPorts;
export const createReviewPorts = createPageAttributionPorts;

/** 一页的审查状态：已审查 / 有未审查改动 */
export type PageReviewState = 'clean' | 'dirty';

export interface ReviewRow {
  rel: string;
  reviewSnapshot: string | null;
  reviewedAt: number | null;
  /** 用户在应用里写过这一页：只有这样的页才审 */
  editedByUser: boolean;
}

/** 审查判定要的那几列 */
type ReviewInput = { reviewSnapshot: string | null; editedByUser: boolean };

/**
 * 参与审查的四类页面：主题、概念、实体，加上主题总结（用户主要在这里写字，MCP 的 edit_page 会改它）。
 * 摘录是原文划下来的，log 与 CLAUDE.md 不是知识页，都不进审查
 */
export const REVIEWABLE_PAGE_TYPES: WikiPageType[] = ['question', 'concept', 'entity', 'output'];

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

function compareNode(node: JSONContent, topLevel = true): JSONContent {
  const attrs = { ...node.attrs };
  if (topLevel && (node.type === 'paragraph' || node.type === 'heading')) delete attrs.blockId;
  if (node.type === 'table') delete attrs.wikiRaw;
  if (node.type === 'wikiContainer') delete attrs.raw;
  const next = { ...node, ...(node.content ? { content: node.content.map(child => compareNode(child, topLevel && isListBlock(node.type ?? ''))) } : {}) };
  if (Object.keys(attrs).length) next.attrs = attrs;
  else delete next.attrs;
  return next;
}

/** JSON 属性顺序不属于内容差异；只影响比较，不改变写回节点。 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
    : item);
}

function reviewDocuments(snapshot: string, current: string): [ReviewBlockDoc, ReviewBlockDoc] {
  const nativeSnapshot = parseNativeTopic(snapshot);
  const nativeCurrent = parseNativeTopic(current);
  if (nativeSnapshot || nativeCurrent) {
    return [
      splitBlocks(nativeSnapshot ? snapshot : serializeNativeTopic(migrateTopicMarkdown(snapshot))),
      splitBlocks(nativeCurrent ? current : serializeNativeTopic(migrateTopicMarkdown(current))),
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
  rows: Map<string, ReviewRow>,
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

/** 顶部入口的「N 个页面有未审查改动」 */
export function countDirtyPages(pages: ReviewPageInput[], rows: Map<string, ReviewRow>): number {
  let count = 0;
  for (const state of collectReviewStates(pages, rows).values()) {
    if (state === 'dirty') count++;
  }
  return count;
}

// ── DB 层 ────────────────────────────────────────────────────────────────

interface RawReviewRow {
  rel: string;
  review_snapshot: string | null;
  reviewed_at: number | null;
  edited_by_user: number;
}

function toReviewRow(raw: RawReviewRow): ReviewRow {
  return {
    rel: raw.rel,
    reviewSnapshot: raw.review_snapshot,
    reviewedAt: raw.reviewed_at,
    editedByUser: raw.edited_by_user === 1,
  };
}

/** 一页的审查行；库里没有这一页就是 null（= 不审） */
export async function getReviewRow(
  root: string,
  rel: string,
  ports: ReviewPorts = createReviewPorts(),
): Promise<ReviewRow | null> {
  const rows = await ports.select<RawReviewRow[]>(
    'SELECT rel, review_snapshot, reviewed_at, edited_by_user FROM wiki_page_state WHERE root = ? AND rel = ?',
    [root, rel],
  );
  return rows.length > 0 ? toReviewRow(rows[0]) : null;
}

/** 当前根下全部审查行，rel → 行。汇总统计拿它当输入 */
export async function loadReviewRows(
  root: string,
  ports: ReviewPorts = createReviewPorts(),
): Promise<Map<string, ReviewRow>> {
  const rows = await ports.select<RawReviewRow[]>(
    'SELECT rel, review_snapshot, reviewed_at, edited_by_user FROM wiki_page_state WHERE root = ?',
    [root],
  );
  return new Map(rows.map(raw => [raw.rel, toReviewRow(raw)]));
}

/**
 * 落一份快照。行不存在时补建（指纹按快照算，编辑者标位留空——那是 reconcile 的事）；
 * 已有行只动 review_snapshot / reviewed_at，不碰指纹与标位。
 */
export async function saveSnapshot(
  root: string,
  rel: string,
  snapshot: string,
  reviewedAt: number = Date.now(),
  ports: ReviewPorts = createReviewPorts(),
): Promise<void> {
  const hash = await hashContent(snapshot);
  await ports.executeBatch([{
    sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
          VALUES (?, ?, ?, 0, 0, ?, ?, ?)
          ON CONFLICT(root, rel) DO UPDATE SET
            review_snapshot = excluded.review_snapshot,
            reviewed_at = excluded.reviewed_at,
            updated_at = excluded.updated_at`,
    params: [root, rel, hash, snapshot, reviewedAt, reviewedAt],
  }]);
}

/** 全部保留：快照直接对齐到当前全文，待审查条目一并清掉 */
export async function markReviewed(
  root: string,
  rel: string,
  content: string,
  ports: ReviewPorts = createReviewPorts(),
): Promise<void> {
  await saveSnapshot(root, rel, content, Date.now(), ports);
}
