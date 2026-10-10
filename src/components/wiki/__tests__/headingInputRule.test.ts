/**
 * 行首敲 `#` 出标题：一级标题归页头的页面名，`# ` 也只出二级；`##`–`######` 照常，正文里已有的一级标题读写不变。
 */

import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';

/** 逐字敲：走 handleTextInput 才会触发输入规则，没人接管的字符自己插进去 */
function typeAtStart(editor: Editor, text: string) {
  editor.commands.setTextSelection(1);
  for (const ch of text) {
    const from = editor.state.selection.from;
    const insert = () => editor.state.tr.insertText(ch, from);
    const handled = editor.view.someProp('handleTextInput', f => f(editor.view, from, from, ch, insert));
    if (!handled) editor.view.dispatch(insert());
  }
}

function typed(prefix: string): string {
  const editor = new Editor({ extensions: wikiMarkdownExtensions, content: markdownToDoc('正文') });
  typeAtStart(editor, prefix);
  return docToMarkdown(editor.getJSON());
}

describe('标题输入规则', () => {
  it('`# ` 出二级标题', () => {
    expect(typed('# ')).toBe('## 正文');
  });

  it('`## ` 到 `###### ` 各出对应级别', () => {
    expect(typed('## ')).toBe('## 正文');
    expect(typed('### ')).toBe('### 正文');
    expect(typed('###### ')).toBe('###### 正文');
  });

  it('正文中间已有的一级标题照常往返', () => {
    const markdown = '段落\n\n# 中间的一级\n\n段落';
    expect(docToMarkdown(markdownToDoc(markdown))).toBe(markdown);
  });
});
