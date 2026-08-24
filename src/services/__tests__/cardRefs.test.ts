/**
 * cardRefs.test.ts — 卡片引用关系的纯函数验收（卡片引用与关联卡 · 批 1）
 *
 * 覆盖：
 *   AC-抽取：深层嵌套里的 cardRef mark 抽得出来，同一 id 多处只算一次，保出现顺序。
 *   AC-坏值：空串 / 坏 JSON / cardId 不是字符串 → []。
 *   AC-反向索引：target → 引用它的 source 集合。
 *   AC-连线：收起卡与不存在的卡不连线，自引用不连线。
 *   AC-孤儿：收起且无外部入引用才算孤儿，自引用救不了自己。
 */
import { describe, it, expect } from 'vitest';
import {
  CARD_REF_MARK, buildRefIndex, deriveRefEdges, extractCardRefs, findOrphanCollapsed,
} from '../canvas/cardRefs';

/** 造一段带 cardRef mark 的文本节点 */
const ref = (cardId: unknown, text = '关联') => ({
  type: 'text',
  text,
  marks: [{ type: CARD_REF_MARK, attrs: { cardId } }],
});

const doc = (...content: unknown[]) => JSON.stringify({ type: 'doc', content });

describe('extractCardRefs', () => {
  it('AC-抽取：嵌套节点里的引用、去重保序', () => {
    const json = doc(
      { type: 'paragraph', content: [{ type: 'text', text: '开头' }, ref('c-2')] },
      {
        type: 'bulletList',
        content: [{
          type: 'listItem',
          content: [{ type: 'paragraph', content: [ref('c-1'), ref('c-2', '再提一次')] }],
        }],
      },
    );

    expect(extractCardRefs(json)).toEqual(['c-2', 'c-1']);
  });

  it('AC-坏值：空串 / 坏 JSON / 非字符串 cardId 一律为空', () => {
    expect(extractCardRefs('')).toEqual([]);
    expect(extractCardRefs('{ 这不是 JSON')).toEqual([]);
    expect(extractCardRefs(doc({ type: 'paragraph', content: [ref(42), ref(null), ref('')] }))).toEqual([]);
    // 别的 mark 不认
    expect(extractCardRefs(JSON.stringify({
      type: 'doc',
      content: [{ type: 'text', text: '粗体', marks: [{ type: 'bold' }] }],
    }))).toEqual([]);
  });
});

describe('buildRefIndex', () => {
  it('AC-反向索引：谁引用了我', () => {
    const index = buildRefIndex([
      { id: 'a', docJson: doc({ type: 'paragraph', content: [ref('c')] }) },
      { id: 'b', docJson: doc({ type: 'paragraph', content: [ref('c')] }) },
      { id: 'c', docJson: '' },
    ]);

    expect(index.get('c')).toEqual(new Set(['a', 'b']));
    expect(index.has('a')).toBe(false);
  });
});

describe('deriveRefEdges', () => {
  const cards = [
    { id: 'a', docJson: doc({ type: 'paragraph', content: [ref('b'), ref('hidden'), ref('gone'), ref('a')] }), collapsed: false },
    { id: 'b', docJson: '', collapsed: false },
    { id: 'hidden', docJson: doc({ type: 'paragraph', content: [ref('b')] }), collapsed: true },
  ];

  it('AC-连线：收起卡两端都不连，不存在的卡不连，自引用不连', () => {
    expect(deriveRefEdges(cards)).toEqual([{ source: 'a', target: 'b' }]);
  });
});

describe('findOrphanCollapsed', () => {
  it('AC-孤儿：收起且没有外部入引用', () => {
    const cards = [
      { id: 'a', docJson: doc({ type: 'paragraph', content: [ref('kept')] }), collapsed: false },
      { id: 'kept', docJson: '', collapsed: true },
      { id: 'lost', docJson: '', collapsed: true },
      // 自引用救不了自己
      { id: 'selfish', docJson: doc({ type: 'paragraph', content: [ref('selfish')] }), collapsed: true },
      { id: 'onCanvas', docJson: '', collapsed: false },
    ];

    expect(findOrphanCollapsed(cards)).toEqual(['lost', 'selfish']);
  });
});
