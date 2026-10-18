/**
 * liveReview — 边看批注边编辑的那套比对（AI 改动批注改版 · 第二步，2026-10-18）
 *
 * 批注展开时正文就是常驻编辑器，改动标记与批注卡跟着编辑实时重算。这里的比对按**编辑器的顶层节点**做
 * （不是 reviewBlocks 的 markdown 块）：编辑器里的位置、撤销时换回去的内容都直接对得上节点。
 *
 * 三份文档（都是顶层节点数组）：
 *   · base   —— 磁盘上已知的那一版（打开时读到的，或者上次保存后的）；
 *   · ours   —— 编辑器里此刻的正文（用户可能刚改了几个字，还没落盘）；
 *   · theirs —— 审查快照（用户最后认可的版本）。base 与 theirs 的差别就是 AI 的改动。
 *
 * 规则（2026-10-18 用户拍板）：
 *   · 用户在 AI 没动过的地方写字：把这处修改也记进快照，AI 的批注原样留着；
 *   · 用户在 AI 改过的那一段里动手：这条改动算保留（带着用户的修改），批注消失；
 *   · 不再是「保存一次 = 全部保留」。
 * 落成算法就是一次块级三方合并：mergeSnapshot(base, ours, theirs) 得到「有效快照」，
 * 待审查条目 = diffNodes(有效快照, ours)。用户的修改两边都有，比对时自然不出现。
 */

import type { JSONContent } from '@tiptap/react';
import { diffBlocks, type ReviewChangeKind } from './reviewDiff';
import { reviewNodeKey } from './reviewCompare';

export type ReviewNodes = JSONContent[];

export interface LiveChange {
  /** 「kind + 内容哈希 + 序号」，同一轮内稳定 */
  id: string;
  kind: ReviewChangeKind;
  /** 快照里的位置；added 是它该插进快照的位置 */
  snapIndex: number;
  /** 编辑器正文里的位置；removed 是撤销时插回去的位置 */
  curIndex: number;
  /** 快照里的旧节点（rewritten / removed 有） */
  oldNode?: JSONContent;
  /** 正文里的新节点（rewritten / added 有） */
  newNode?: JSONContent;
}

const keyCache = new WeakMap<object, string>();

/** 节点比较键（按对象缓存：编辑器每次按键只有改过的节点是新对象） */
export function nodeKey(node: JSONContent): string {
  const cached = keyCache.get(node);
  if (cached !== undefined) return cached;
  const key = reviewNodeKey(node);
  keyCache.set(node, key);
  return key;
}

/** 快照 → 正文的待审查条目（相邻的删 + 增配成改写，规则同 reviewDiff.diffBlocks） */
export function diffNodes(snap: ReviewNodes, cur: ReviewNodes): LiveChange[] {
  const asBlocks = (nodes: ReviewNodes) => nodes.map(node => ({ kind: 'paragraph' as const, text: nodeKey(node), before: '' }));
  return diffBlocks(asBlocks(snap), asBlocks(cur)).map(change => ({
    id: change.id,
    kind: change.kind,
    snapIndex: change.snapshotIndex,
    curIndex: change.anchorIndex,
    ...(change.kind !== 'added' ? { oldNode: snap[change.snapshotIndex] } : {}),
    ...(change.kind !== 'removed' ? { newNode: cur[change.anchorIndex] } : {}),
  }));
}

/** ✓ 保留一条：把它应用到快照上，产出新快照 */
export function acceptLive(snap: ReviewNodes, change: LiveChange): ReviewNodes {
  const next = snap.slice();
  if (change.kind === 'rewritten') next.splice(change.snapIndex, 1, change.newNode!);
  else if (change.kind === 'added') next.splice(change.snapIndex, 0, change.newNode!);
  else next.splice(change.snapIndex, 1);
  return next;
}

// ── 三方合并 ──────────────────────────────────────────────────────────────

/** base 的 [from, to) 换成另一边的 [bFrom, bTo)；from === to 是在 from 处插入 */
interface Hunk { side: 'ours' | 'theirs'; from: number; to: number; bFrom: number; bTo: number }

/** LCS 找出两份键序列里不相等的区段 */
function hunks(a: string[], b: string[], side: Hunk['side']): Hunk[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  let open: Hunk | null = null;
  const close = () => { if (open) { out.push(open); open = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { close(); i++; j++; continue; }
    if (!open) open = { side, from: i, to: i, bFrom: j, bTo: j };
    if (j >= m || (i < n && table[(i + 1) * width + j] >= table[i * width + j + 1])) { i++; open.to = i; }
    else { j++; open.bTo = j; }
  }
  close();
  return out;
}

/** 两边的改动碰在同一处：区间相交，或插入点落在对方区间里面（贴着边不算） */
function clash(x: Hunk, y: Hunk): boolean {
  if (x.side === y.side) return false;
  const xEmpty = x.from === x.to;
  const yEmpty = y.from === y.to;
  if (xEmpty && yEmpty) return x.from === y.from;
  if (xEmpty) return y.from < x.from && x.from < y.to;
  if (yEmpty) return x.from < y.from && y.from < x.to;
  return x.from < y.to && y.from < x.to;
}

/**
 * 块级三方合并，得到「有效快照」：用户（ours）相对 base 的修改并进快照（theirs），
 * 与 AI 改动（theirs 相对 base 的差别）撞在同一处的，整处取用户这一版——等于那条 AI 改动被保留。
 */
export function mergeSnapshot(base: ReviewNodes, ours: ReviewNodes, theirs: ReviewNodes): ReviewNodes {
  const kb = base.map(nodeKey);
  const ko = ours.map(nodeKey);
  const kt = theirs.map(nodeKey);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((key, i) => key === b[i]);
  if (same(kb, ko)) return theirs;
  if (same(kb, kt)) return ours;

  const all = [...hunks(kb, ko, 'ours'), ...hunks(kb, kt, 'theirs')];
  // 撞在一起的改动并成一组（并查集）
  const parent = all.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let x = 0; x < all.length; x++) {
    for (let y = x + 1; y < all.length; y++) if (clash(all[x], all[y])) parent[find(x)] = find(y);
  }
  const groups = new Map<number, Hunk[]>();
  all.forEach((hunk, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), hunk]));
  const clusters = [...groups.values()]
    .map(list => ({ list, from: Math.min(...list.map(h => h.from)), to: Math.max(...list.map(h => h.to)) }))
    .sort((x, y) => x.from - y.from || x.to - y.to);

  const out: ReviewNodes = [];
  let cursor = 0;
  /** ours 相对 base 的下标偏移：已经走过的 ours 改动净增了多少节点 */
  let shift = 0;
  const delta = (list: Hunk[]) => list.filter(h => h.side === 'ours').reduce((sum, h) => sum + (h.bTo - h.bFrom) - (h.to - h.from), 0);
  for (const cluster of clusters) {
    for (; cursor < cluster.from; cursor++) out.push(ours[cursor + shift]);
    const sides = new Set(cluster.list.map(h => h.side));
    if (sides.size === 1 && sides.has('theirs')) {
      for (const h of cluster.list) out.push(...theirs.slice(h.bFrom, h.bTo));
    } else {
      // 只有用户改了，或两边撞在一起：这一整处取用户的版本
      const start = cluster.from + shift;
      const end = cluster.to + shift + delta(cluster.list);
      out.push(...ours.slice(start, end));
    }
    shift += delta(cluster.list);
    cursor = Math.max(cursor, cluster.to);
  }
  for (; cursor < base.length; cursor++) out.push(ours[cursor + shift]);
  return out;
}
