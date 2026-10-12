/**
 * 代码块顶在最上面时：开头按 ⏎ 整块下挪一行、第一行按 ↑ 在上方开一行；上面有块时不接管。
 */

import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import { markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { CodeBlockAboveKeys, insertParagraphAbove } from '@/components/wiki/codeBlockAboveKeys';

function makeEditor(markdown: string) {
  return new Editor({ extensions: [...wikiMarkdownExtensions, CodeBlockAboveKeys], content: markdownToDoc(markdown) });
}

function press(editor: Editor, key: string) {
  const event = new KeyboardEvent('keydown', { key });
  return editor.view.someProp('handleKeyDown', f => f(editor.view, event)) ?? false;
}

const topTypes = (editor: Editor) => editor.state.doc.children.map(node => node.type.name);

describe('CodeBlockAboveKeys', () => {
  it('第一块是代码块，开头按 ⏎：上方插空段落，光标留在代码块开头', () => {
    const editor = makeEditor('```\nconst a = 1\n```\n\n正文');
    editor.commands.setTextSelection(1);
    expect(press(editor, 'Enter')).toBe(true);
    expect(topTypes(editor)).toEqual(['paragraph', 'codeBlock', 'paragraph']);
    expect(editor.state.selection.$from.parent.type.name).toBe('codeBlock');
    expect(editor.state.selection.$from.parentOffset).toBe(0);
  });

  it('空代码块顶在最上面也能下挪', () => {
    const editor = makeEditor('```\n```');
    editor.commands.setTextSelection(1);
    expect(press(editor, 'Enter')).toBe(true);
    expect(topTypes(editor)).toEqual(['paragraph', 'codeBlock']);
  });

  it('第一行按 ↑：上方插空段落，光标跳过去', () => {
    const editor = makeEditor('```\nabc\ndef\n```');
    editor.commands.setTextSelection(3);
    expect(press(editor, 'ArrowUp')).toBe(true);
    expect(topTypes(editor)).toEqual(['paragraph', 'codeBlock']);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
  });

  it('不在开头 / 不在第一行 / 上面已有块时不接管', () => {
    const top = makeEditor('```\nabc\ndef\n```');
    top.commands.setTextSelection(3);
    expect(insertParagraphAbove(top, 'enter')).toBe(false);
    top.commands.setTextSelection(7);
    expect(insertParagraphAbove(top, 'up')).toBe(false);

    const below = makeEditor('正文\n\n```\nabc\n```');
    below.commands.setTextSelection(below.state.doc.child(0).nodeSize + 1);
    expect(insertParagraphAbove(below, 'enter')).toBe(false);
    expect(insertParagraphAbove(below, 'up')).toBe(false);
    expect(topTypes(below)).toEqual(['paragraph', 'codeBlock']);
  });
});
