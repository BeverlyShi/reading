import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { docToMarkdown, docToMarkdownCached, markdownToDoc, wikiMarkdownSchema } from '../markdownRoundtrip';

/** 各种顶层块都来一点：空段落连着空段落、有序列表从 3 起、任务列表、表格、容器块、公式、块 id、模块围栏、HTML 块 */
const SAMPLE = [
  '# 标题一',
  '',
  '第一段，带 **粗体** 和 [[某个页面|别名]] 还有 $x^2$。 ^abc123',
  '',
  '&nbsp;',
  '',
  '&nbsp;',
  '',
  '第二段  ',
  '硬换行之后',
  '',
  '- 要点一',
  '- 要点二',
  '  - 嵌套',
  '',
  '3. 第三',
  '4. 第四',
  '',
  '- [ ] 待办',
  '- [x] 已办',
  '',
  '> 引用的话',
  '> 第二行',
  '',
  '| 列 A | 列 B |',
  '|---|:---:|',
  '| 1 | 2 |',
  '',
  '```ts',
  'const a = 1;',
  '```',
  '',
  '$$',
  'E = mc^2',
  '$$',
  '',
  ':::card',
  '卡片里的字',
  ':::',
  '',
  '```reading-module',
  'title: 小测验',
  '  ',
  '```',
  '',
  '<div>块级 HTML</div>',
  '',
  '---',
  '',
  '![图](./a.png)',
  '',
  '最后一段',
].join('\n');

const schema = wikiMarkdownSchema();
const toNode = (markdown: string): PMNode => schema.nodeFromJSON(markdownToDoc(markdown));
const expectSame = (doc: PMNode) => expect(docToMarkdownCached(doc)).toBe(docToMarkdown(doc.toJSON()));

describe('docToMarkdownCached', () => {
  it('与整篇 docToMarkdown 逐字节相同', () => {
    expectSame(toNode(SAMPLE));
    expectSame(toNode(''));
    expectSame(toNode('只有一段'));
  });

  it('改了一块、插入空段落、删掉一块之后仍然相同（缓存按前一块分开记）', () => {
    const doc = toNode(SAMPLE);
    expectSame(doc);
    // 改第二块的字
    const second = doc.child(1);
    const edited = EditorState.create({ doc }).tr.insertText('新', doc.child(0).nodeSize + 2).doc;
    expect(edited.child(1)).not.toBe(second);
    expectSame(edited);
    // 在开头插两个空段落：第二个空段落的前一块变成空段落，渲染不同
    const paragraph = schema.nodes.paragraph;
    const withEmpties = doc.copy(doc.content.addToStart(paragraph.create()).addToStart(paragraph.create()));
    expectSame(withEmpties);
    // 删掉第一块
    const without = doc.copy(doc.content.cut(doc.child(0).nodeSize));
    expectSame(without);
  });

  it('没改过的块直接用缓存', () => {
    const doc = toNode(SAMPLE);
    const first = docToMarkdownCached(doc);
    expect(docToMarkdownCached(doc)).toBe(first);
  });
});
