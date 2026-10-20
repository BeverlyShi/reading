// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic';
import { migrateTopicMarkdown } from '../topicDocument';
import { joinBlocks, splitBlocks } from '../reviewBlocks';
import { diffContent } from '../reviewDiff';
import { acceptChange, listChanges, pageReviewState, revertChange } from '../reviewEngine';

const paragraph = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const native = (content: JSONContent[], head = '') => serializeNativeTopic({
  format: 'reading-topic', version: 1, head, doc: { type: 'doc', content },
});

describe('原生主题逐块审阅', () => {
  it('分块再拼回保留完整节点、页头与文档属性', () => {
    const topic = migrateTopicMarkdown('---\ntitle: 主题\n---\n\n正文');
    topic.doc.attrs = { custom: 'preserved' };
    const content = serializeNativeTopic(topic);
    expect(splitBlocks(content).blocks.map(block => block.kind)).toEqual(['frontmatter', 'tiptap']);
    expect(joinBlocks(splitBlocks(content))).toBe(content);
  });

  it('文字不变时属性和 mark 修改仍会出现待审阅条目', () => {
    const snapshot = native([{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] }]);
    const current = native([{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '标题', marks: [{ type: 'bold' }] }] }]);
    expect(pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, current)).toBe('dirty');
    expect(listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)).toMatchObject([{ kind: 'rewritten', isTiptap: true }]);
  });

  it('局部撤销保留其他节点的表格属性、marks、引用与新改动', () => {
    const table: JSONContent = {
      type: 'table', attrs: { wikiRaw: 'original table' }, content: [{
        type: 'tableRow', content: [{
          type: 'tableCell', attrs: { colspan: 2, rowspan: 1, colwidth: [160, 200] },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '单元格', marks: [{ type: 'italic' }] }] }],
        }],
      }],
    };
    const reference: JSONContent = { type: 'paragraph', attrs: { blockId: 'source' }, content: [{ type: 'wikiLink', attrs: { target: '来源', raw: '[[来源#^abc]]', blockId: 'abc' } }] };
    const snapshot = native([paragraph('原文'), table, reference, paragraph('末尾')]);
    const current = native([paragraph('改写'), table, reference, paragraph('末尾改写')]);
    const change = listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)[0];
    const result = parseNativeTopic(revertChange(current, snapshot, change.id));
    expect(result?.doc.content).toEqual([paragraph('原文'), table, reference, paragraph('末尾改写')]);
    expect(listChanges({ reviewSnapshot: snapshot, editedByUser: true }, serializeNativeTopic(result!))).toHaveLength(1);
  });

  it('新增、删除逐条保留和撤销不会把原生文档降级为 Markdown', () => {
    for (const [snapshot, current] of [
      [native([paragraph('一')]), native([paragraph('一'), paragraph('二')])],
      [native([paragraph('一'), paragraph('二')]), native([paragraph('一')])],
    ]) {
      const change = listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)[0];
      expect(acceptChange(snapshot, current, change.id)).toBe(current);
      expect(revertChange(current, snapshot, change.id)).toBe(snapshot);
    }
  });

  it('块 id 和解析器缓存不算内容变化，但引用目标 blockId 是实际变化', () => {
    const old = native([paragraph('正文'), { type: 'table', attrs: { wikiRaw: '旧表格源码' } }, { type: 'wikiContainer', attrs: { raw: '旧容器源码', name: 'card' } }]);
    const current = native([{ ...paragraph('正文'), attrs: { blockId: 'source' } }, { type: 'table', attrs: { wikiRaw: '新表格源码' } }, { type: 'wikiContainer', attrs: { raw: '新容器源码', name: 'card' } }]);
    expect(pageReviewState({ reviewSnapshot: old, editedByUser: true }, current)).toBe('clean');
    const link = (blockId: string) => native([{ type: 'paragraph', content: [{ type: 'wikiLink', attrs: { target: '来源', blockId } }] }]);
    expect(pageReviewState({ reviewSnapshot: link('old'), editedByUser: true }, link('new'))).toBe('dirty');
  });

  it('原生对象属性顺序不影响判等', () => {
    const snapshot = native([{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '标题' }] }]);
    const current = native([{ content: [{ text: '标题', type: 'text' }], attrs: { level: 2 }, type: 'heading' }]);
    expect(pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, current)).toBe('clean');
  });

  it('复制列表段落只补来源 id，不触发 Markdown 或原生主题的未审阅状态', () => {
    const before = '10. 第一段\n\n    第二段';
    const after = before + ' ^abcd12';
    expect(pageReviewState({ reviewSnapshot: before, editedByUser: true }, after)).toBe('clean');
    const list = (blockId?: string): JSONContent => ({ type: 'bulletList', content: [{
      type: 'listItem', content: [{ ...paragraph('正文'), ...(blockId ? { attrs: { blockId } } : {}) }],
    }] });
    expect(pageReviewState({ reviewSnapshot: native([list()]), editedByUser: true }, native([list('abcd12')]))).toBe('clean');
  });

  it('旧 Markdown 快照与同内容的迁移文档保持已审阅状态', () => {
    const snapshot = '---\ntitle: 主题\n---\n\n# 标题\n\n正文\n';
    expect(pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, serializeNativeTopic(migrateTopicMarkdown(snapshot)))).toBe('clean');
  });

  it('从旧快照撤销最后一条变化仍写回原生 JSON', () => {
    const snapshot = '---\ntitle: 主题\n---\n\n原文\n';
    const currentTopic = migrateTopicMarkdown(snapshot);
    currentTopic.doc.content = [paragraph('改写')];
    const current = serializeNativeTopic(currentTopic);
    const change = listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)[0];
    const result = revertChange(current, snapshot, change.id);
    expect(parseNativeTopic(result)).toEqual(migrateTopicMarkdown(snapshot));
    expect(acceptChange(snapshot, current, change.id)).toBe(current);
  });

  it('只改原生页头（head 变、doc 不变）不算待审查', () => {
    const snapshot = native([paragraph('原文')], '---\ntitle: 主题\nstatus: 未解答\nbook_ids: [a]\n---\n\n');
    const current = native([paragraph('原文')], '---\ntitle: 主题\nstatus: 已回答\nbook_ids: [a, b]\n---\n\n');
    expect(pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, current)).toBe('clean');
    expect(listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)).toEqual([]);
  });

  it('原生页头与正文都改：只列正文那一条', () => {
    const snapshot = native([paragraph('原文')], '---\ntitle: 旧名\n---\n\n');
    const current = native([paragraph('改写')], '---\ntitle: 新名\n---\n\n');
    expect(listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)).toMatchObject([{ kind: 'rewritten', isFrontmatter: false, isTiptap: true }]);
  });

  it('原生页头更新也能独立撤销（引擎层仍认页头条目，只是不列给用户）', () => {
    const snapshot = native([paragraph('原文')], '---\ntitle: 旧名\n---\n\n');
    const current = native([paragraph('改写')], '---\ntitle: 新名\n---\n\n');
    const change = diffContent(snapshot, current).find(item => item.isFrontmatter)!;
    expect(parseNativeTopic(revertChange(current, snapshot, change.id))).toMatchObject({
      head: '---\ntitle: 旧名\n---\n\n', doc: { content: [paragraph('改写')] },
    });
  });
});
