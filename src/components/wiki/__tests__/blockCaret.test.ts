/**
 * 块前光标：代码块 / 表格这类整块前面能停光标，⏎ 整块下挪、⌫ 收回空行、方向键进出。
 * 方向键交回默认时会走到 GapCursor 插件，它要量排版（jsdom 量不了），所以只断言接管的那些情况。
 */

import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { BlockCaret, blockCaretAt, isBoxBlock } from '@/components/wiki/blockCaret';

function makeEditor(markdown: string) {
  return new Editor({ extensions: [...wikiMarkdownExtensions, BlockCaret], content: markdownToDoc(markdown) });
}

function press(editor: Editor, key: string) {
  const event = new KeyboardEvent('keydown', { key });
  return editor.view.someProp('handleKeyDown', f => f(editor.view, event)) ?? false;
}

function caretBefore(editor: Editor, pos: number) {
  editor.view.dispatch(editor.state.tr.setSelection(blockCaretAt(editor.state, pos)));
}

const topTypes = (editor: Editor) => editor.state.doc.children.map(node => node.type.name);
const isCaretBefore = (editor: Editor, type: string) =>
  editor.state.selection instanceof GapCursor && editor.state.selection.$head.nodeAfter?.type.name === type;

describe('isBoxBlock', () => {
  it('代码块、表格、公式块算整块，段落与标题不算', () => {
    const editor = makeEditor('```\nx\n```\n\n| a |\n| - |\n| 1 |\n\n$$\nx\n$$\n\n## 标题\n\n正文');
    const kinds = editor.state.doc.children.map(node => [node.type.name, isBoxBlock(node)]);
    expect(kinds).toEqual([['codeBlock', true], ['table', true], ['mathBlock', true], ['heading', false], ['paragraph', false]]);
  });
});

describe('BlockCaret', () => {
  it('停在块前连按 ⏎：每次上方多一个空段落，光标仍停在块前', () => {
    const editor = makeEditor('```\n```\n\n正文');
    caretBefore(editor, 0);
    expect(press(editor, 'Enter')).toBe(true);
    expect(press(editor, 'Enter')).toBe(true);
    expect(topTypes(editor)).toEqual(['paragraph', 'paragraph', 'codeBlock', 'paragraph']);
    expect(isCaretBefore(editor, 'codeBlock')).toBe(true);
  });

  it('表格前同样能下挪', () => {
    const editor = makeEditor('| a |\n| - |\n| 1 |');
    caretBefore(editor, 0);
    press(editor, 'Enter');
    expect(topTypes(editor)).toEqual(['paragraph', 'table']);
    expect(isCaretBefore(editor, 'table')).toBe(true);
  });

  it('停在块前按 ⌫：上面是空段落就删掉，块上挪；已在最顶上则不动', () => {
    const editor = makeEditor('```\nx\n```');
    caretBefore(editor, 0);
    press(editor, 'Enter');
    expect(press(editor, 'Backspace')).toBe(true);
    expect(topTypes(editor)).toEqual(['codeBlock']);
    expect(isCaretBefore(editor, 'codeBlock')).toBe(true);
    expect(press(editor, 'Backspace')).toBe(true);
    expect(topTypes(editor)).toEqual(['codeBlock']);
  });

  it('停在块前按 ⌫，上面是文字：回到那段末尾', () => {
    const editor = makeEditor('正文\n\n```\nx\n```');
    const at = editor.state.doc.child(0).nodeSize;
    caretBefore(editor, at);
    press(editor, 'Backspace');
    expect(editor.state.selection.$head.parent.textContent).toBe('正文');
    expect(editor.state.selection.$head.parentOffset).toBe(2);
  });

  it('代码块是第一块：第一行按 ↑、开头按 ← 停到它前面；按 ↓ 回到代码里', () => {
    const editor = makeEditor('```\nabc\ndef\n```');
    editor.commands.setTextSelection(3);
    expect(press(editor, 'ArrowUp')).toBe(true);
    expect(isCaretBefore(editor, 'codeBlock')).toBe(true);
    expect(press(editor, 'ArrowDown')).toBe(true);
    expect(editor.state.selection.$head.parent.type.name).toBe('codeBlock');

    editor.commands.setTextSelection(1);
    expect(press(editor, 'ArrowLeft')).toBe(true);
    expect(isCaretBefore(editor, 'codeBlock')).toBe(true);
  });

  it('光标在代码块最开头按 ⏎：上方腾一行，光标留在代码里', () => {
    const editor = makeEditor('```\nabc\n```');
    editor.commands.setTextSelection(1);
    expect(press(editor, 'Enter')).toBe(true);
    expect(topTypes(editor)).toEqual(['paragraph', 'codeBlock']);
    expect(editor.state.selection.$head.parent.type.name).toBe('codeBlock');
    expect(editor.state.selection.$head.parentOffset).toBe(0);
  });
});
