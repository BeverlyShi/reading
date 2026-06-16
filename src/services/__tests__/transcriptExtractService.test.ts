/**
 * transcriptExtractService.test.ts — BEV-218① 时间块 → 画布节点（纯构造）回归。
 */
import { describe, it, expect } from 'vitest';
import { buildExtractNode } from '../transcriptExtractService';
import type { TranscriptBlock } from '../transcriptReadService';

const block: TranscriptBlock = { startMs: 65_000, endMs: 70_000, text: '刻意练习的核心是反馈', segIdxStart: 3 };

describe('buildExtractNode · 时间块提炼成节点', () => {
  it('book scope → 节点锚 bookId；含时间码的引用积木', () => {
    const { node, edge } = buildExtractNode({ kind: 'book', id: 'bk1' }, '学习之道', block, null, 1000, 'n1');
    expect(node.bookId).toBe('bk1');
    expect(node.projectId).toBeNull();
    expect(node.nodeSource).toBe('user');
    expect(node.detail?.sections[0]).toMatchObject({ type: 'quote', title: '源视频 01:05', body: '刻意练习的核心是反馈', source: '学习之道' });
    expect(edge).toBeNull(); // 无 content 节点 → 不连边（节点自带时间）
  });

  it('project scope → 节点锚 projectId', () => {
    const { node } = buildExtractNode({ kind: 'project', id: 'pj1' }, 'v', block, null, 1000, 'n1');
    expect(node.projectId).toBe('pj1');
    expect(node.bookId).toBeNull();
  });

  it('有视频 content 节点 → 连一条「提炼自 mm:ss」的边', () => {
    const { node, edge } = buildExtractNode({ kind: 'book', id: 'bk1' }, 'v', block, 'content-node-9', 1000, 'n1');
    expect(edge).not.toBeNull();
    expect(edge).toMatchObject({
      sourceNodeId: 'n1',
      targetNodeId: 'content-node-9',
      sourceKind: 'node',
      targetKind: 'node',
      relationshipLabel: '提炼自 01:05',
      edgeSource: 'user',
    });
    expect(edge!.bookId).toBe('bk1');
    expect(node.label.length).toBeLessThanOrEqual(25);
  });
});
