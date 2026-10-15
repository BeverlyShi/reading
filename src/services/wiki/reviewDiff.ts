/**
 * reviewDiff — 快照与当前内容的段落级 diff（问题导向知识库 · 批 4a）
 *
 * 磁盘上的文件已经是新版本（外部 agent 直接写，没有暂存区），应用手里只有「上次审查时的快照」。
 * 这里对两份块序列做 LCS，把差异归成三种条目：
 *   · rewritten —— 同一处的删 + 增配成对，是「这段被改写了」；
 *   · added     —— 当前内容里凭空多出来的块；
 *   · removed   —— 快照里有、当前内容里没了的块。
 * 每条带 anchorIndex（在当前内容块序列里的位置，removed 用它该插回去的位置），4b 拿它把批注
 * 贴到正文对应段旁边；snapshotIndex 是同一条在快照里的位置，供 reviewEngine 定位改动。
 *
 * 块数量级几十到几百，O(n·m) 的 DP 足够，不引 diff 库。
 */

import type { ReviewBlock } from './reviewBlocks';
import { splitBlocks } from './reviewBlocks';

export type ReviewChangeKind = 'rewritten' | 'added' | 'removed';

export interface ReviewChange {
  /** 「kind + 内容哈希 + 序号」，同一轮 diff 内稳定；页面再被改写就要重算 */
  id: string;
  kind: ReviewChangeKind;
  /** 快照里的旧文本（rewritten / removed 有） */
  oldText?: string;
  /** 当前内容里的新文本（rewritten / added 有） */
  newText?: string;
  /** 在当前内容块序列里的位置；removed 是它该插回去的位置 */
  anchorIndex: number;
  /** 在快照块序列里的位置；added 是它该插进去的位置 */
  snapshotIndex: number;
  /** 页头的改动——不审（reviewEngine.listChanges 过滤掉），只在引擎内部区分 */
  isFrontmatter: boolean;
  /** 原生文档节点：批注转换为可读内容展示，写回仍用原始节点。 */
  isTiptap?: boolean;
}

interface Op {
  kind: 'removed' | 'added';
  block: ReviewBlock;
  oldIdx: number;
  newIdx: number;
}

/** FNV-1a 32 位，只用来给条目编个稳定的短 id */
function hash32(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** LCS 表回溯出「相等 / 删 / 增」的操作流，删增各自记下当时的两侧下标 */
function diffOps(oldBlocks: ReviewBlock[], newBlocks: ReviewBlock[]): Op[] {
  const n = oldBlocks.length;
  const m = newBlocks.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = oldBlocks[i].text === newBlocks[j].text
        ? table[(i + 1) * width + (j + 1)] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + (j + 1)]);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldBlocks[i].text === newBlocks[j].text) {
      i++;
      j++;
      continue;
    }
    if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
      ops.push({ kind: 'removed', block: oldBlocks[i], oldIdx: i, newIdx: j });
      i++;
    } else {
      ops.push({ kind: 'added', block: newBlocks[j], oldIdx: i, newIdx: j });
      j++;
    }
  }
  while (i < n) {
    ops.push({ kind: 'removed', block: oldBlocks[i], oldIdx: i, newIdx: j });
    i++;
  }
  while (j < m) {
    ops.push({ kind: 'added', block: newBlocks[j], oldIdx: i, newIdx: j });
    j++;
  }
  return ops;
}

function makeChange(
  kind: ReviewChangeKind,
  removed: Op | null,
  added: Op | null,
  ordinal: number,
  anchorOverride?: number,
): ReviewChange {
  const oldText = removed?.block.text;
  const newText = added?.block.text;
  const anchorIndex = anchorOverride ?? (added ? added.newIdx : removed!.newIdx);
  const snapshotIndex = removed ? removed.oldIdx : added!.oldIdx;
  const isFrontmatter = removed?.block.kind === 'frontmatter' || added?.block.kind === 'frontmatter';
  return {
    id: `${kind}-${hash32(`${oldText ?? ''}\u0000${newText ?? ''}`)}-${ordinal}`,
    kind,
    ...(oldText === undefined ? {} : { oldText }),
    ...(newText === undefined ? {} : { newText }),
    anchorIndex,
    snapshotIndex,
    isFrontmatter,
    ...(removed?.block.kind === 'tiptap' || added?.block.kind === 'tiptap' ? { isTiptap: true } : {}),
  };
}

/**
 * 块序列 diff。相邻的删 + 增按位置顺序两两配成 rewritten，多出来的保持各自类型。
 * 「相邻」以操作流里连续的一段非相等操作（一个 hunk）为界，跨 hunk 不配对。
 */
export function diffBlocks(oldBlocks: ReviewBlock[], newBlocks: ReviewBlock[]): ReviewChange[] {
  const ops = diffOps(oldBlocks, newBlocks);
  const changes: ReviewChange[] = [];
  let k = 0;

  while (k < ops.length) {
    // 一个 hunk：操作流里连续的一段（LCS 保证相等的块把 hunk 天然切开）
    const hunk: Op[] = [ops[k]];
    let end = k + 1;
    while (end < ops.length && isAdjacent(ops[end - 1], ops[end])) {
      hunk.push(ops[end]);
      end++;
    }
    k = end;

    const removed = hunk.filter(op => op.kind === 'removed');
    const added = hunk.filter(op => op.kind === 'added');
    const pairs = Math.min(removed.length, added.length);
    // 配剩下的删除排在这一处新块的后面：撤销时插回去才不会跑到改写后的段落前面
    const tailAnchor = hunk[0].newIdx + added.length;
    for (let p = 0; p < pairs; p++) changes.push(makeChange('rewritten', removed[p], added[p], changes.length));
    for (let p = pairs; p < removed.length; p++) changes.push(makeChange('removed', removed[p], null, changes.length, tailAnchor));
    for (let p = pairs; p < added.length; p++) changes.push(makeChange('added', null, added[p], changes.length));
  }

  return changes;
}

/** 两个操作是不是同一处的改动：中间没有夹着相等的块 */
function isAdjacent(prev: Op, next: Op): boolean {
  const oldGap = next.oldIdx - (prev.kind === 'removed' ? prev.oldIdx + 1 : prev.oldIdx);
  const newGap = next.newIdx - (prev.kind === 'added' ? prev.newIdx + 1 : prev.newIdx);
  return oldGap === 0 && newGap === 0;
}

/** 全文 diff：切块再比。空白差异（只有空行多少不同）不算改动 */
export function diffContent(snapshot: string, current: string): ReviewChange[] {
  return diffBlocks(splitBlocks(snapshot).blocks, splitBlocks(current).blocks);
}
