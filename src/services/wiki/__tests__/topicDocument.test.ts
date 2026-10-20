// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { findBlockIndex, findBlockText, listCitableBlocks, withBlockIdAt } from '../blockIds';
import { parsePage, setQuestionBookIds, setQuestionStatus } from '../frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic';
import { migrateTopicMarkdown, validateTopicDoc } from '../topicDocument';

const legacy = '---\r\nstatus: 部分回答\r\nbook_ids: [book-1]\r\ncustom: keep # comment\r\n---\r\n\r\n## 标题\n\n**正文** ^abcd12\n\n[[concepts/概念.md]]\n';

describe('主题原生文档契约', () => {
  it('迁移保留旧页头、块 ID、格式和链接，索引仍可读取', () => {
    const native = migrateTopicMarkdown(legacy);
    expect(native.head).toBe('---\r\nstatus: 部分回答\r\nbook_ids: [book-1]\r\ncustom: keep # comment\r\n---\r\n');
    validateTopicDoc(native.doc);
    const text = serializeNativeTopic(native);
    expect(findBlockText(text, 'abcd12')).toBe('正文');
    expect(findBlockIndex(text, 'abcd12')).toBe(2);
    expect(parsePage(text).meta).toMatchObject({ status: '部分回答', bookIds: ['book-1'] });
    expect(parsePage(text).body).toContain('[[concepts/概念.md]]');
    expect(native.doc.content?.[1].content?.[0].marks).toContainEqual({ type: 'bold' });
  });

  it('资料关联、状态和引用写回不改变原生正文的其他属性', () => {
    const native = migrateTopicMarkdown(legacy);
    native.doc.content!.push({ type: 'table', content: [{ type: 'tableRow', content: [{
      type: 'tableCell', attrs: { colspan: 2, rowspan: 1, colwidth: [140, 180] },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '单元格第一段' }] }, { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] }],
    }] }] });
    validateTopicDoc(native.doc);
    const text = serializeNativeTopic(native);
    const updated = setQuestionStatus(setQuestionBookIds(text, ['book-2', 'book-2']), '已回答');
    expect(parseNativeTopic(updated)?.doc).toEqual(native.doc);
    expect(parsePage(updated).meta).toMatchObject({ status: '已回答', bookIds: ['book-2'] });
    const stamped = parseNativeTopic(withBlockIdAt(updated, 1, 'efgh34'))!;
    expect(stamped.doc.content?.[0].attrs?.blockId).toBe('efgh34');
    expect(stamped.doc.content?.slice(1)).toEqual(native.doc.content?.slice(1));
    expect(listCitableBlocks(updated)).toContainEqual({ index: 2, text: '正文', blockId: 'abcd12' });
    expect(stamped.head).toContain('custom: keep # comment');
  });

  it('空主题可编辑；未知版本、节点和属性拒绝自动降级', () => {
    validateTopicDoc(migrateTopicMarkdown('').doc);
    const native = migrateTopicMarkdown('正文');
    expect(() => parseNativeTopic(JSON.stringify({ ...native, version: 2 }))).toThrow('格式不受支持');
    expect(() => validateTopicDoc({ type: 'doc', content: [{ type: 'futureWidget' }] })).toThrow('暂不支持');
    native.doc.content![0].attrs = { futureStyle: 'keep' };
    expect(() => validateTopicDoc(native.doc)).toThrow('暂不支持');
  });

  it('引用原生段落时保留公式、Wiki 链接与图片文字', () => {
    const text = serializeNativeTopic(migrateTopicMarkdown('$x+y$ [[概念]] ![图](a.png) ^abcd12'));
    expect(findBlockText(text, 'abcd12')).toBe('$x+y$ [[概念]] ![图](a.png)');
    expect(listCitableBlocks(text)).toEqual([{ index: 1, text: '$x+y$ [[概念]] ![图](a.png)', blockId: 'abcd12' }]);
  });
});
