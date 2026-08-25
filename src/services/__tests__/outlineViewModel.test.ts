/**
 * 大纲快照 → 大纲页那棵树（纯函数）。
 */
import { describe, it, expect } from 'vitest';
import type { OutlineNode, OutlineSnapshot } from '@reading/core/outline';
import {
  bodyPreview, buildOutlineView, confidenceOf, truncate,
} from '@/services/outline/outlineViewModel';

function node(over: Partial<OutlineNode> & Pick<OutlineNode, 'id' | 'kind' | 'text'>): OutlineNode {
  return {
    topicId: 't1',
    parentId: null,
    position: 0,
    body: null,
    confidence: null,
    attrs: {},
    sourceKind: null,
    sourceChunkId: null,
    sourceLabel: '',
    canvasRegionId: null,
    canvasCardId: null,
    ...over,
  };
}

const snapshot: OutlineSnapshot = {
  nodes: [
    node({ id: 'i2', kind: 'issue', text: '影响', position: 1 }),
    node({ id: 'i1', kind: 'issue', text: '原因', position: 0 }),
    node({ id: 'c2', kind: 'claim', text: '观点乙', parentId: 'i1', position: 1, confidence: 'doubtful' }),
    node({
      id: 'c1', kind: 'claim', text: '观点甲', parentId: 'i1', position: 0,
      confidence: 'confirmed', body: '第一段\n\n第二段',
    }),
    node({
      id: 'm1', kind: 'material', text: '一段引文', parentId: 'c1', position: 0,
      sourceKind: 'chunk', sourceChunkId: 'pc_1', sourceLabel: '《书》· 第一章',
    }),
    node({
      id: 'm2', kind: 'material', text: '另一段', parentId: 'c1', position: 1,
      sourceKind: 'free', sourceLabel: '某次访谈',
    }),
  ],
  links: [{ id: 'l1', topicId: 't1', aNodeId: 'c1', bNodeId: 'c2', kind: 'conflict', note: '结论相反' }],
};

describe('buildOutlineView', () => {
  it('按 position 组装三层，链接在两端都挂一条', () => {
    const view = buildOutlineView(snapshot);
    expect(view.map(i => i.text)).toEqual(['原因', '影响']);

    const [first] = view;
    expect(first.claims.map(c => c.text)).toEqual(['观点甲', '观点乙']);
    expect(first.claims[0].materials.map(m => m.sourceLabel)).toEqual(['《书》· 第一章', '某次访谈']);
    expect(first.claims[0].materials[0].sourceChunkId).toBe('pc_1');

    expect(first.claims[0].links).toEqual([
      { id: 'l1', kind: 'conflict', note: '结论相反', peerText: '观点乙' },
    ]);
    expect(first.claims[1].links[0].peerText).toBe('观点甲');
    expect(view[1].claims).toEqual([]);
  });

  it('对端节点已不在快照里的链接直接跳过', () => {
    const view = buildOutlineView({
      nodes: snapshot.nodes.filter(n => n.id !== 'c2'),
      links: snapshot.links,
    });
    expect(view[0].claims[0].links).toEqual([]);
  });
});

describe('确信度与截断', () => {
  it('confidence 缺省按待查算', () => {
    expect(confidenceOf({ confidence: null })).toBe('pending');
    expect(confidenceOf({ confidence: 'doubtful' })).toBe('doubtful');
  });

  it('truncate 超长才加省略号，bodyPreview 只取第一段', () => {
    expect(truncate('一二三四五', 3)).toBe('一二三…');
    expect(truncate(' 一二三 ', 3)).toBe('一二三');
    expect(bodyPreview('第一段\n\n第二段')).toBe('第一段');
    expect(bodyPreview(null)).toBe('');
  });
});
