/**
 * transcriptExtractService.test.ts — BEV-218① 时间块 → 画布概念节点（纯构造）回归。
 * 提炼只产「概念节点」、不连边（内容节点无 Handle、按设计不参与连线）；来源视频+时间点记在引用积木里。
 */
import { describe, it, expect } from 'vitest';
import { buildExtractNode } from '../transcriptExtractService';
import type { TranscriptBlock } from '../transcriptReadService';

const block: TranscriptBlock = { startMs: 65_000, endMs: 70_000, text: '刻意练习的核心是反馈', segIdxStart: 3 };

describe('buildExtractNode · 时间块提炼成节点', () => {
  it('book scope → 节点锚 bookId；来源/时间点记在引用积木（不连边）', () => {
    const node = buildExtractNode({ kind: 'book', id: 'bk1' }, '学习之道', block, 1000, 'n1');
    expect(node.id).toBe('n1');
    expect(node.bookId).toBe('bk1');
    expect(node.projectId).toBeNull();
    expect(node.nodeType).toBe('concept');
    expect(node.nodeSource).toBe('user');
    // 来源视频 + 时间点靠引用积木承载，而非画出来的边
    expect(node.detail?.sections[0]).toMatchObject({ type: 'quote', title: '源视频 01:05', body: '刻意练习的核心是反馈', source: '学习之道' });
    expect(node.label.length).toBeLessThanOrEqual(25);
  });

  it('project scope → 节点锚 projectId', () => {
    const node = buildExtractNode({ kind: 'project', id: 'pj1' }, 'v', block, 1000, 'n1');
    expect(node.projectId).toBe('pj1');
    expect(node.bookId).toBeNull();
  });
});
