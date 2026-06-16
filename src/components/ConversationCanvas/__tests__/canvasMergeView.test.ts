/**
 * canvasMergeView.test.ts — 合并组折叠 + 积木融合纯逻辑（BEV-200 / 去重④ BEV-204-A）
 *
 * 覆盖：批次编号、积木融合（主骨架 + 副独有挂载带来源标签 + 重复收起）、
 * 折叠（合并组只渲主卡、副卡隐去、独立/内容节点透传、单成员组不折叠、无主时兜底）。
 */

import { describe, it, expect } from 'vitest';
import { buildBatchOrdinals, fuseSections, foldMergeGroups, type MergeMember } from '../canvasMergeView';
import type { CanvasNode, CanvasCluster, Section } from '@/services/canvasService';

const sec = (title: string, body: string): Section => ({ type: 'text', title, body });

const node = (
  id: string, label: string,
  opts: { batch?: string; group?: string | null; primary?: boolean; sections?: Section[]; createdAt?: number; nodeType?: 'concept' | 'content' } = {},
): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId: opts.batch ?? null, label,
  detail: { role: 'concept', summary: `${label} 摘要`, sections: opts.sections ?? [] },
  nodeSource: 'ai', derivedFromNodeId: null, nodeType: opts.nodeType ?? 'concept',
  birthBatchId: opts.batch ?? null, mergeGroupId: opts.group ?? null, mergeIsPrimary: !!opts.primary,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: opts.createdAt ?? 0,
});

const cluster = (id: string, createdAt: number, sourceBookId: string | null = 'b'): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId, sourceMessageId: null, sourceQuote: null,
  title: null, clusterSource: 'ai', positionX: 0, positionY: 0, positionLocked: false, createdAt,
});

describe('buildBatchOrdinals', () => {
  it('按 createdAt 升序编号（1 起）', () => {
    const ord = buildBatchOrdinals([cluster('c2', 200), cluster('c1', 100)]);
    expect(ord.get('c1')).toBe(1);
    expect(ord.get('c2')).toBe(2);
  });
});

describe('fuseSections', () => {
  it('主骨架保留 + 副独有挂载带来源标签 + 重复收起', () => {
    const primary = node('p', '多巴胺', { batch: 'c1', sections: [sec('定义', 'A'), sec('特点', 'B')] });
    const secNode = node('s', '多巴胺', { batch: 'c2', sections: [sec('定义', 'A'), sec('成瘾', 'C')] });
    const members: MergeMember[] = [{ id: 's', label: '多巴胺', batchOrdinal: 2, isPrimary: false, sourceBookId: null, sourceBookTitle: null, sourceTag: '来自第2次' }];
    const dup = new Map([['s', [0]]]); // 副第 0 块与主重复 → 收起
    const fused = fuseSections(primary, members, new Map([['p', primary], ['s', secNode]]), dup);

    expect(fused.map(f => f.sourceTag)).toEqual([null, null, '来自第2次']); // 副段用 member.sourceTag
    expect(fused[2].section).toMatchObject({ title: '成瘾' }); // 副独有块挂载
  });
});

describe('foldMergeGroups', () => {
  it('合并组折成主卡、副卡隐去；元数据含 ×N / 成员 / 融合', () => {
    const p = node('p', '多巴胺', { batch: 'c1', group: 'g1', primary: true, sections: [sec('定义', 'A')], createdAt: 1 });
    const s = node('s', 'dopamine', { batch: 'c2', group: 'g1', sections: [sec('别名', 'X')], createdAt: 2 });
    const standalone = node('z', '血清素', { batch: 'c1', createdAt: 3 });
    const { renderNodes, metaByPrimary } = foldMergeGroups(
      [p, s, standalone], [cluster('c1', 100), cluster('c2', 200)], new Map(),
    );

    expect(renderNodes.map(n => n.id).sort()).toEqual(['p', 'z']); // s 被折叠隐去
    const meta = metaByPrimary.get('p')!;
    expect(meta.count).toBe(2);
    expect(meta.members.map(m => m.id)).toEqual(['p', 's']); // 主在前
    expect(meta.members[0].isPrimary).toBe(true);
    expect(meta.fused.map(f => f.sourceTag)).toEqual([null, '来自第2次']); // 主「定义」+ 副「别名」挂载
  });

  it('独立节点 / 内容节点透传；单成员组不折叠', () => {
    const content = node('c', '内容', { group: 'g2', nodeType: 'content' }); // content 即便挂组也不折叠
    const lone = node('lone', 'x', { batch: 'c1', group: 'g3', primary: true });
    const { renderNodes, metaByPrimary } = foldMergeGroups([content, lone], [cluster('c1', 100)], new Map());

    expect(renderNodes.map(n => n.id).sort()).toEqual(['c', 'lone']);
    expect(metaByPrimary.size).toBe(0);
  });

  it('组内无主标记 → 最早出生的兜底为主', () => {
    const a = node('a', '多巴胺', { batch: 'c1', group: 'g1', createdAt: 5 });
    const b = node('b', '多巴胺', { batch: 'c2', group: 'g1', createdAt: 6 });
    const { renderNodes, metaByPrimary } = foldMergeGroups(
      [a, b], [cluster('c1', 100), cluster('c2', 200)], new Map(),
    );

    expect(metaByPrimary.has('a')).toBe(true);
    expect(metaByPrimary.get('a')!.members[0].id).toBe('a');
    expect(renderNodes.map(n => n.id)).toEqual(['a']); // 只渲主卡 a
  });
});

describe('foldMergeGroups · 来源标签「来自《书名》」（BEV-221）', () => {
  it('跨书合并：副段标「来自《书名》」，单本一段不加 ·第N次', () => {
    const p = node('p', '可复用火箭', { batch: 'cA', group: 'g1', primary: true, sections: [sec('定义', 'D')], createdAt: 1 });
    const s = node('s', '可复用火箭', { batch: 'cB', group: 'g1', sections: [sec('成本', 'C')], createdAt: 2 });
    const clusters = [cluster('cA', 100, 'book-A'), cluster('cB', 200, 'book-B')];
    const titles = new Map([['book-A', '马斯克传'], ['book-B', 'SpaceX']]);
    const meta = foldMergeGroups([p, s], clusters, new Map(), titles).metaByPrimary.get('p')!;

    expect(meta.fused.map(f => f.sourceTag)).toEqual([null, '来自《SpaceX》']);
    expect(meta.members.map(m => m.sourceBookTitle)).toEqual(['马斯克传', 'SpaceX']); // 来源列表显书名
  });

  it('同书多段：同一本书贡献多段 → 加「·第k次」消歧', () => {
    const p = node('p', '多巴胺', { batch: 'c1', group: 'g1', primary: true, sections: [sec('定义', 'D')], createdAt: 1 });
    const s = node('s', '多巴胺', { batch: 'c2', group: 'g1', sections: [sec('成瘾', 'A')], createdAt: 2 });
    const clusters = [cluster('c1', 100, 'book-X'), cluster('c2', 200, 'book-X')];
    const titles = new Map([['book-X', '大脑书']]);
    const meta = foldMergeGroups([p, s], clusters, new Map(), titles).metaByPrimary.get('p')!;

    expect(meta.fused.map(f => f.sourceTag)).toEqual([null, '来自《大脑书》·第2次']);
  });

  it('来源缺失（source_book_id 空 / 书名查不到）→ 回落旧文案，不崩', () => {
    const p = node('p', '熵', { batch: 'c1', group: 'g1', primary: true, sections: [sec('定义', 'D')], createdAt: 1 });
    const s = node('s', '熵', { batch: 'c2', group: 'g1', sections: [sec('补', 'X')], createdAt: 2 });
    // c1 有 book-Z 但 titleMap 里没有；c2 来源书为 null（来源固化前的旧簇）→ 都回落
    const clusters = [cluster('c1', 100, 'book-Z'), cluster('c2', 200, null)];
    const meta = foldMergeGroups([p, s], clusters, new Map(), new Map()).metaByPrimary.get('p')!;

    expect(meta.fused.map(f => f.sourceTag)).toEqual([null, '来自第2次']);
    expect(meta.members.map(m => m.sourceBookTitle)).toEqual([null, null]);
  });
});
