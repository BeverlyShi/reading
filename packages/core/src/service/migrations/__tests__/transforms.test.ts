/**
 * 两个内容迁移的纯函数用例（从界面原实现的测试搬来：src 侧的 migratePageRelations / retireKnowledgePages 已删）。
 */
import { describe, expect, it } from 'vitest';

import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic.js';
import { migratedRelationsContent } from '../relations.js';
import { retiredPageContent } from '../retireKnowledge.js';

const EMPTY = 'relations:\n  parent: []\n  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n';
const isTopic = (name: string) => ['甲', '乙'].includes(name);
const migrate = (text: string, type: 'output' | 'excerpt' | 'question') => migratedRelationsContent(text, type, isTopic, 'zh');

describe('页头去掉页面关系', () => {
  it('总结：parent 换成 topic，空 relations 整块删掉，正文逐字节不动', () => {
    const text = '---\ncreated_at: 2026-09-01\nrelations:\n  parent:\n    - 甲\n  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n---\n\n正文\n';
    expect(migrate(text, 'output')).toBe('---\ncreated_at: 2026-09-01\ntopic: 甲\n---\n\n正文\n');
  });

  it('非空关系搬进正文末尾「相关」一行；parent 里不是主题的也一起搬，主题选第一个是主题的', () => {
    const text = '---\nrelations:\n  parent:\n    - 心流\n    - 乙\n  related: [久期, "[[折现率]]"]\n  conflicts_with:\n    - 久期\n---\n\n正文\n';
    expect(migrate(text, 'output')).toBe('---\ntopic: 乙\n---\n\n正文\n\n相关：[[心流]]、[[久期]]、[[折现率]]\n');
    expect(migratedRelationsContent(text, 'output', isTopic, 'en')).toBe('---\ntopic: 乙\n---\n\n正文\n\nRelated: [[心流]], [[久期]], [[折现率]]\n');
  });

  it('页头已经写了 topic 的以它为准', () => {
    const text = `---\ntopic: 乙\n${EMPTY.replace('parent: []', 'parent: [甲]')}---\n\n正文\n`;
    expect(migrate(text, 'output')).toBe('---\ntopic: 乙\n---\n\n正文\n\n相关：[[甲]]\n');
  });

  it('摘录 / 主题这类不属于主题的页：只删 relations，有值的全进「相关」', () => {
    expect(migrate(`---\nbook_id: b1\n${EMPTY}---\n\n`, 'excerpt')).toBe('---\nbook_id: b1\n---\n\n');
    expect(migrate('---\nrelations:\n  parent: [甲]\n---\n\n摘的一段\n', 'excerpt')).toBe('---\n---\n\n摘的一段\n\n相关：[[甲]]\n');
  });

  it('原生主题文件：改 envelope 的 head；有关系时「相关」追加成 doc 末尾一段，空文档里替掉那个空段落', () => {
    const native = (head: string, content: unknown[]) =>
      serializeNativeTopic({ format: 'reading-topic', version: 1, head, doc: { type: 'doc', content: content as never[] }, noResearchNote: true });
    const empty = native(`---\nstatus: 未解答\nbook_ids: []\n${EMPTY}---\n`, [{ type: 'paragraph' }]);
    const plain = parseNativeTopic(migrate(empty, 'question'))!;
    expect(plain.head).toBe('---\nstatus: 未解答\nbook_ids: []\n---\n');
    expect(plain.doc.content).toEqual([{ type: 'paragraph' }]);
    expect(plain.noResearchNote).toBe(true);

    const related = native('---\nrelations:\n  related: [久期]\n---\n', [{ type: 'paragraph' }]);
    const next = parseNativeTopic(migrate(related, 'question'))!;
    expect(next.head).toBe('---\n---\n');
    expect(next.doc.content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '相关：' },
          { type: 'wikiLink', attrs: { raw: '[[久期]]', target: '久期', alias: null, blockId: null } },
        ],
      },
    ]);
  });

  it('没有 relations 的页原样返回（可以重复跑）', () => {
    const text = '---\ntopic: 甲\n---\n\n正文\n';
    expect(migrate(text, 'output')).toBe(text);
  });
});

describe('概念页退役', () => {
  it('删掉 type: concept / entity，页头其余字段与正文原样', () => {
    expect(retiredPageContent('---\ntype: concept\ncreated_at: 2026-12-01\n---\n\n正文 [[甲]]\n', [])).toBe(
      '---\ncreated_at: 2026-12-01\n---\n\n正文 [[甲]]\n',
    );
    expect(retiredPageContent('---\ntype: "entity"\n---\n\n正文\n', [])).not.toContain('type:');
  });

  it('book_ids 改成正文开头一行书引用，正文已经引到的书不重复', () => {
    const next = retiredPageContent('---\ntype: concept\nbook_ids: [b1, b2]\n---\n\n见 [[book:b2]]。\n', ['b1', 'b2']);
    expect(next).not.toContain('book_ids');
    expect(next).not.toContain('type:');
    expect(next).toContain('[[book:b1]]\n\n见 [[book:b2]]。');
    expect(next.match(/\[\[book:b2\]\]/g)).toHaveLength(1);
  });

  it('幂等：改过的再过一遍不变；不是退役类型的页不动', () => {
    const once = retiredPageContent('---\ntype: entity\nbook_ids: [b1]\n---\n\n正文\n', ['b1']);
    expect(retiredPageContent(once, [])).toBe(once);
    const excerpt = '---\ntype: excerpt\nbook_id: b1\n---\n\n一段\n';
    expect(retiredPageContent(excerpt, [])).toBe(excerpt);
  });
});
