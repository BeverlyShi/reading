/**
 * wikiEditorExtensions.test.ts — 富渲染层不许改变解析结果（wiki 编辑器 · 批 2a）
 *
 * 编辑器的扩展表 = 转换层那套 + NodeView。NodeView 只该管「长什么样」，
 * 一旦它顺手改了节点定义或注册顺序，markdown 的解析/序列化就会跟着变——
 * 而往返测试只覆盖转换层，那种回归它看不见。所以在这里钉住两件事：
 * 名字与顺序一致（marked 的 tokenizer 优先级依赖注册顺序），往返结果逐字一致。
 */
import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { wikiEditorExtensions } from '@/components/wiki/wikiEditorExtensions';

/** 覆盖批 2a 全部富渲染语法的一页 */
const SAMPLE = [
  '# 标题',
  '',
  '正文里有 [[某页面]]、别名 [[某页面|别称]] 和行内公式 $E=mc^2$。',
  '',
  ':::note',
  '提示块里嵌一张图 ![图](img/a.png)',
  ':::',
  '',
  ':::grid{cols=2}',
  ':::card',
  '甲',
  ':::',
  '',
  ':::card',
  '乙',
  ':::',
  ':::',
  '',
  '$$',
  '\\int_0^1 x\\,\\mathrm{d}x',
  '$$',
].join('\n');

describe('编辑器扩展表', () => {
  it.each(['', '\n  \n'])('空正文 %j 打开时有可输入的段落，未输入仍序列化为空', body => {
    const editor = new Editor({ extensions: wikiEditorExtensions, content: markdownToDoc(body) });
    try {
      expect(editor.state.doc.firstChild?.type.name).toBe('paragraph');
      expect(editor.state.selection.$from.parent.isTextblock).toBe(true);
      expect(docToMarkdown(editor.getJSON())).toBe('');
      editor.commands.insertContent('新页面正文');
      expect(docToMarkdown(editor.getJSON())).toBe('新页面正文');
    } finally {
      editor.destroy();
    }
  });

  it('与转换层的节点名字和顺序完全一致', () => {
    expect(wikiEditorExtensions.map(e => e.name)).toEqual(wikiMarkdownExtensions.map(e => e.name));
  });

  it('装进真编辑器再取出来，还是原文', () => {
    // 与 WikiEditor 打开页面时同一条路径：markdown → doc → 编辑器 → doc → markdown
    const editor = new Editor({ extensions: wikiEditorExtensions, content: markdownToDoc(SAMPLE) });
    try {
      expect(docToMarkdown(editor.getJSON())).toBe(SAMPLE);
    } finally {
      editor.destroy();
    }
  });
});
