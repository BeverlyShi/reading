// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import { acceptLive, diffNodes, mergeSnapshot } from '../liveReview';

const p = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts: string[]) => texts.map(p);
const texts = (nodes: JSONContent[]) => nodes.map(node => node.content?.[0]?.text ?? '');

describe('mergeSnapshot（有效快照）', () => {
  // 快照（用户认可）：A B C D；AI 把 B 改成 B2（磁盘 base = A B2 C D）
  const snap = doc('A', 'B', 'C', 'D');
  const base = doc('A', 'B2', 'C', 'D');

  it('用户没动：有效快照就是原快照', () => {
    expect(texts(mergeSnapshot(base, base, snap))).toEqual(['A', 'B', 'C', 'D']);
  });

  it('用户改了 AI 没动过的段：修改并进快照，AI 那条照样待审', () => {
    const ours = doc('A', 'B2', 'C', 'D 补一句');
    const merged = mergeSnapshot(base, ours, snap);
    expect(texts(merged)).toEqual(['A', 'B', 'C', 'D 补一句']);
    const changes = diffNodes(merged, ours);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: 'rewritten', curIndex: 1 });
  });

  it('用户改了紧挨着 AI 改动的下一段：不算撞上', () => {
    const ours = doc('A', 'B2', 'C 改了', 'D');
    expect(texts(mergeSnapshot(base, ours, snap))).toEqual(['A', 'B', 'C 改了', 'D']);
  });

  it('用户在 AI 改过的段里动手：这条算保留（带着用户的修改），批注消失', () => {
    const ours = doc('A', 'B2 再改', 'C', 'D');
    const merged = mergeSnapshot(base, ours, snap);
    expect(texts(merged)).toEqual(['A', 'B2 再改', 'C', 'D']);
    expect(diffNodes(merged, ours)).toEqual([]);
  });

  it('用户把 AI 的改动手动改回去：同样不再出批注', () => {
    const ours = doc('A', 'B', 'C', 'D');
    expect(diffNodes(mergeSnapshot(base, ours, snap), ours)).toEqual([]);
  });

  it('AI 新增一段、用户在开头加一段：两处互不影响', () => {
    const base2 = doc('A', 'B', 'X', 'C');
    const ours = doc('新开头', 'A', 'B', 'X', 'C');
    const merged = mergeSnapshot(base2, ours, doc('A', 'B', 'C'));
    expect(texts(merged)).toEqual(['新开头', 'A', 'B', 'C']);
    expect(diffNodes(merged, ours)).toMatchObject([{ kind: 'added', curIndex: 3 }]);
  });

  it('AI 删了一段、用户在别处删了一段：AI 的删除仍待审', () => {
    const snap3 = doc('A', 'B', 'C', 'D');
    const base3 = doc('A', 'C', 'D');
    const ours = doc('A', 'C');
    const merged = mergeSnapshot(base3, ours, snap3);
    expect(texts(merged)).toEqual(['A', 'B', 'C']);
    expect(diffNodes(merged, ours)).toMatchObject([{ kind: 'removed', snapIndex: 1 }]);
  });
});

describe('acceptLive', () => {
  it('三种条目各自应用到快照上', () => {
    const snap = doc('A', 'B', 'C');
    const cur = doc('A', 'B2', 'C', 'D');
    const changes = diffNodes(snap, cur);
    let next = snap;
    for (const change of changes) next = acceptLive(next, change);
    expect(texts(next)).toEqual(['A', 'B2', 'C', 'D']);

    const removed = diffNodes(doc('A', 'B'), doc('A'));
    expect(texts(acceptLive(doc('A', 'B'), removed[0]))).toEqual(['A']);
  });
});
