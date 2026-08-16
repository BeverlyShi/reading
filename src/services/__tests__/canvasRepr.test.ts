/**
 * canvasRepr.test.ts — 簇文本表示层（canvas/repr.ts）纯逻辑验收
 *
 *  - normalizeLabel：标题规范化（去首尾标点 / 全角→半角 / 小写；不剥括号注释）。
 *  - reprOf：簇表示 = 标题 + 前 N 个代表节点 label（排除内容节点 / 别簇节点）。
 *  - recallClusterCandidates：标题+labels 词面重叠召回，排除自己、按重叠降序、限 topK、中文 2-gram。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster, CanvasNode } from '../canvasService';
import {
  normalizeLabel, reprOf, recallClusterCandidates, type ClusterRepr,
} from '../canvas/repr';

const mkCluster = (id: string, title: string | null): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title, clusterSource: 'ai', parentClusterId: null, islandId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});
const mkNode = (id: string, clusterId: string, label: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, nodeType: 'concept', birthBatchId: clusterId, mergeGroupId: null, mergeIsPrimary: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0, ...over,
});
const repr = (id: string, title: string, nodeLabels: string[] = []): ClusterRepr => ({ id, title, nodeLabels });

describe('normalizeLabel', () => {
  it('去首尾空格与标点', () => {
    expect(normalizeLabel('  多巴胺。 ')).toBe('多巴胺');
    expect(normalizeLabel('“多巴胺”，')).toBe('多巴胺');
  });
  it('大小写不敏感', () => {
    expect(normalizeLabel('Dopamine')).toBe(normalizeLabel('dopamine'));
  });
  it('全角转半角', () => {
    expect(normalizeLabel('ＤＡ')).toBe('da');
  });
  it('不剥括号注释（留给模型判）', () => {
    expect(normalizeLabel('多巴胺（神经递质）')).not.toBe(normalizeLabel('多巴胺'));
  });
});

describe('reprOf', () => {
  it('取本簇概念节点的前 6 个 label，按 createdAt 升序，排除内容节点与别簇节点', () => {
    const cluster = mkCluster('c1', '锚定效应');
    const nodes: CanvasNode[] = [
      mkNode('n2', 'c1', '锚点B', { createdAt: 2 }),
      mkNode('n1', 'c1', '锚点A', { createdAt: 1 }),
      mkNode('x', 'other', '别簇节点', { createdAt: 0 }),
      mkNode('content', 'c1', '内容节点', { nodeType: 'content', createdAt: 0 }),
      ...Array.from({ length: 8 }, (_, i) => mkNode(`m${i}`, 'c1', `多余${i}`, { createdAt: 10 + i })),
    ];
    const r = reprOf(cluster, nodes);
    expect(r.id).toBe('c1');
    expect(r.title).toBe('锚定效应');
    expect(r.nodeLabels).toHaveLength(6);                    // 上限 6
    expect(r.nodeLabels.slice(0, 2)).toEqual(['锚点A', '锚点B']); // 升序
    expect(r.nodeLabels).not.toContain('别簇节点');
    expect(r.nodeLabels).not.toContain('内容节点');
  });
  it('标题为空 → 兜底「(未命名)」', () => {
    expect(reprOf(mkCluster('c1', null), []).title).toBe('(未命名)');
    expect(reprOf(mkCluster('c1', '  '), []).title).toBe('(未命名)');
  });
});

describe('recallClusterCandidates', () => {
  it('召回有词面重叠的簇（中文 2-gram），排除自己与无关簇', () => {
    const cand = repr('cand', '睡眠与忙脑袋的双向恶性循环');
    const pool = [
      repr('a', '睡眠破坏的神经机制'),     // 共享「睡眠」→ 命中
      repr('b', '昼夜节律与睡眠'),         // 共享「睡眠」→ 命中
      repr('c', '激素失衡'),               // 无重叠 → 不中
      cand,                                // 自己 → 排除
    ];
    const got = recallClusterCandidates(cand, pool).map(r => r.id);
    expect(got.sort()).toEqual(['a', 'b']);
  });
  it('按重叠分降序 + 限 topK', () => {
    const cand = repr('cand', '睡眠 节律', ['褪黑素']);
    const pool = [
      repr('hi', '睡眠 节律 褪黑素'),   // 重叠 3
      repr('mid', '睡眠 节律'),         // 重叠 2
      repr('lo', '睡眠'),               // 重叠 1
    ];
    expect(recallClusterCandidates(cand, pool, 2).map(r => r.id)).toEqual(['hi', 'mid']);
  });
  it('候选无可比词 → 兜底取前 topK', () => {
    const got = recallClusterCandidates(repr('cand', ''), [repr('a', 'X'), repr('b', 'Y'), repr('c', 'Z')], 2);
    expect(got.map(r => r.id)).toEqual(['a', 'b']);
  });
});
