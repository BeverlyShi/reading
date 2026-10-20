// @vitest-environment node
/**
 * 单独一行的图片要包进段落：否则文档不合 schema，正文这一层回车分段、插空行都会报错。
 */

import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/react';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';

const schema = getSchema(wikiMarkdownExtensions);
const check = (markdown: string) => schema.nodeFromJSON(markdownToDoc(markdown)).check();

describe('markdownToDoc · 落单的行内节点', () => {
  it('单独一行的图片包进段落，文档合 schema，写回 markdown 不变', () => {
    const markdown = '![图](a.png)\n\n正文';
    const doc = markdownToDoc(markdown);
    expect(doc.content?.map(node => node.type)).toEqual(['paragraph', 'paragraph']);
    expect(doc.content?.[0].content?.[0].type).toBe('image');
    expect(() => check(markdown)).not.toThrow();
    expect(docToMarkdown(doc)).toBe(markdown);
  });

  it('引用块、列表项里的单张图片同样包好', () => {
    expect(() => check('> ![](a.png)')).not.toThrow();
    expect(() => check('- ![](a.png)')).not.toThrow();
  });

  it('本来就在段落里的图片不动', () => {
    const doc = markdownToDoc('文字 ![](a.png)');
    expect(doc.content).toHaveLength(1);
    expect(doc.content?.[0].content?.map(node => node.type)).toEqual(['text', 'image']);
  });
});
