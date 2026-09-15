/**
 * 在列表项里敲 `- ` / `1. ` 换列表类型：只拆当前项、相邻同类型合并、不该接管的场合交回官方规则。
 */

import { describe, it, expect } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/react';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { listTypeInputRules } from '@/components/wiki/listTypeInputRules';

function makeEditor(content: JSONContent) {
  return new Editor({ extensions: [...wikiMarkdownExtensions, listTypeInputRules], content });
}

/** 逐字敲：走 handleTextInput 才会触发输入规则，没人接管的字符自己插进去 */
function typeAt(editor: Editor, pos: number, text: string) {
  editor.commands.setTextSelection(pos);
  for (const ch of text) {
    const from = editor.state.selection.from;
    const insert = () => editor.state.tr.insertText(ch, from);
    const handled = editor.view.someProp('handleTextInput', f => f(editor.view, from, from, ch, insert));
    if (!handled) editor.view.dispatch(insert());
  }
}

/** 某个文本节点的起始位置（= 它所在段落的段首） */
function posOfText(editor: Editor, text: string): number {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (node.isText && node.text === text) pos = at;
  });
  expect(pos).toBeGreaterThan(-1);
  return pos;
}

function typeBefore(editor: Editor, text: string, input: string) {
  typeAt(editor, posOfText(editor, text), input);
}

/** 顶层节点的类型序列 */
function topTypes(editor: Editor): string[] {
  return editor.state.doc.children.map(node => node.type.name);
}

describe('listTypeInputRules', () => {
  it('有序列表的子项敲 `- ` 变无序', () => {
    const editor = makeEditor(markdownToDoc('1. 一\n   1. 二'));
    typeBefore(editor, '二', '- ');
    expect(docToMarkdown(editor.getJSON())).toBe('1. 一\n   - 二');
  });

  it('无序列表的子项敲 `1. ` 变有序', () => {
    const editor = makeEditor(markdownToDoc('- 一\n  - 二'));
    typeBefore(editor, '二', '1. ');
    expect(docToMarkdown(editor.getJSON())).toBe('- 一\n  1. 二');
  });

  it('只拆当前一项，前后兄弟项留在原列表', () => {
    const editor = makeEditor(markdownToDoc('1. 一\n2. 二\n3. 三'));
    typeBefore(editor, '二', '- ');
    expect(topTypes(editor)).toEqual(['orderedList', 'bulletList', 'orderedList']);
    expect(editor.state.doc.children.map(node => node.childCount)).toEqual([1, 1, 1]);
    expect(editor.state.doc.children.map(node => node.textContent)).toEqual(['一', '二', '三']);
  });

  it('换完与相邻的同类型列表合并', () => {
    const editor = makeEditor(markdownToDoc('- 甲\n\n1. 二'));
    expect(topTypes(editor)).toEqual(['bulletList', 'orderedList']);
    typeBefore(editor, '二', '- ');
    expect(topTypes(editor)).toEqual(['bulletList']);
    expect(editor.state.doc.child(0).childCount).toBe(2);
    expect(editor.state.doc.child(0).textContent).toBe('甲二');
  });

  it('已经是目标类型时不吞输入', () => {
    const editor = makeEditor(markdownToDoc('- 一'));
    typeBefore(editor, '一', '- ');
    expect(topTypes(editor)).toEqual(['bulletList']);
    expect(editor.state.doc.textContent).toBe('- 一');
  });

  it('列表项的第二段仍由官方规则包成嵌套列表', () => {
    const editor = makeEditor({
      type: 'doc',
      content: [{
        type: 'bulletList',
        content: [{
          type: 'listItem',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '一' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '二' }] },
          ],
        }],
      }],
    });
    typeBefore(editor, '二', '- ');
    const item = editor.state.doc.child(0).child(0);
    expect(item.child(1).type.name).toBe('bulletList');
    expect(item.child(1).textContent).toBe('二');
  });
});
