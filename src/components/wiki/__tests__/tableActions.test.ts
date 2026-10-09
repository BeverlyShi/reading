/**
 * 表格整块操作：抓手选整行 / 整列 / 整表、工具条加删行列、⌫ 的口径、删完能撤销。
 * 底层命令是插件现成的，这里钉住我们补的那几样：⇧ 连选、删光了连表一起删、⌫ 分情况、光标落点。
 */

import { describe, it, expect, vi } from 'vitest';
import { Editor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import {
  TableKeys,
  addColumn,
  addRow,
  appendRow,
  clearCells,
  deleteColumns,
  deleteRows,
  selectCols,
  selectRows,
  selectTable,
  tableTarget,
} from '@/components/wiki/tableActions';

vi.mock('sonner', () => ({ toast: vi.fn() }));

const TABLE = [
  '| 模型 | 题目 | 评分 |',
  '| --- | --- | --- |',
  '| A | 物理 | 1 |',
  '| B | 镜头 | 2 |',
].join('\n');

function makeEditor(markdown = `前文\n\n${TABLE}\n\n后文`) {
  return new Editor({ extensions: [...wikiMarkdownExtensions, TableKeys], content: markdownToDoc(markdown) });
}

function tablePos(editor: Editor): number {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (node.type.name === 'table' && pos < 0) pos = at;
    return pos < 0;
  });
  expect(pos).toBeGreaterThan(-1);
  return pos;
}

/** 光标放进写着 text 的那一格 */
function cursorIn(editor: Editor, text: string) {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (node.isText && node.text === text) pos = at;
  });
  expect(pos).toBeGreaterThan(-1);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
}

function press(editor: Editor, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true });
  return editor.view.someProp('handleKeyDown', f => f(editor.view, event)) ?? false;
}

function rowsOf(editor: Editor): string[] {
  return docToMarkdown(editor.getJSON()).split('\n').filter(line => line.startsWith('|') && !line.includes('---'));
}

/** 光标所在格的文字 */
function cursorCellText(editor: Editor): string {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') return node.textContent;
  }
  return '<不在格子里>';
}

describe('tableActions · 选择', () => {
  it('点行抓手选整行，⇧ 再点连到另一行', () => {
    const editor = makeEditor();
    const pos = tablePos(editor);
    selectRows(editor, pos, 1, false);
    expect(tableTarget(editor.state)).toMatchObject({ mode: 'rows', top: 1, bottom: 2 });
    selectRows(editor, pos, 2, true);
    expect(tableTarget(editor.state)).toMatchObject({ mode: 'rows', top: 1, bottom: 3, left: 0, right: 3 });
  });

  it('点列抓手选整列；光标在格子里时 ⇧ 点列从光标所在列连过去', () => {
    const editor = makeEditor();
    const pos = tablePos(editor);
    cursorIn(editor, '物理');
    selectCols(editor, pos, 2, true);
    expect(tableTarget(editor.state)).toMatchObject({ mode: 'cols', left: 1, right: 3, top: 0 });
  });

  it('整表抓手选中整张表', () => {
    const editor = makeEditor();
    selectTable(editor, tablePos(editor));
    expect(tableTarget(editor.state)?.mode).toBe('table');
  });
});

describe('tableActions · 加行加列', () => {
  it('下方加行后光标落进新行同一列', () => {
    const editor = makeEditor();
    cursorIn(editor, '物理');
    addRow(editor, true);
    expect(rowsOf(editor)).toHaveLength(4);
    expect(tableTarget(editor.state)).toMatchObject({ mode: 'cursor', top: 2, left: 1 });
    expect(cursorCellText(editor)).toBe('');
  });

  it('选中整张表时加行加在最后', () => {
    const editor = makeEditor();
    selectTable(editor, tablePos(editor));
    addRow(editor, true);
    const rows = rowsOf(editor);
    expect(rows[rows.length - 1]).toMatch(/^\|\s*\|\s*\|\s*\|$/);
  });

  it('右侧加列、表格下沿的「新增一行」', () => {
    const editor = makeEditor();
    cursorIn(editor, 'A');
    addColumn(editor, true);
    expect(rowsOf(editor)[0].split('|')).toHaveLength(6);
    appendRow(editor, tablePos(editor));
    expect(rowsOf(editor)).toHaveLength(4);
    expect(tableTarget(editor.state)).toMatchObject({ top: 3, left: 0 });
  });
});

describe('tableActions · 删除', () => {
  it('删除选中的几行，光标落回原位置', () => {
    const editor = makeEditor();
    const pos = tablePos(editor);
    selectRows(editor, pos, 1, false);
    selectRows(editor, pos, 2, true);
    deleteRows(editor);
    expect(rowsOf(editor)).toEqual(['| 模型 | 题目 | 评分 |']);
    expect(tableTarget(editor.state)?.mode).toBe('cursor');
  });

  it('行删光了整张表一起删（底层命令碰到全选会拒绝）', () => {
    const editor = makeEditor();
    const pos = tablePos(editor);
    selectRows(editor, pos, 0, false);
    selectRows(editor, pos, 2, true);
    deleteRows(editor);
    expect(docToMarkdown(editor.getJSON())).toBe('前文\n\n后文');
  });

  it('删除列；列删光同理连表删', () => {
    const editor = makeEditor();
    const pos = tablePos(editor);
    selectCols(editor, pos, 0, false);
    deleteColumns(editor);
    expect(rowsOf(editor)[0]).toBe('| 题目 | 评分 |');
    selectCols(editor, tablePos(editor), 0, false);
    selectCols(editor, tablePos(editor), 1, true);
    deleteColumns(editor);
    expect(docToMarkdown(editor.getJSON())).toBe('前文\n\n后文');
  });

  it('清空内容只清字、格子留着', () => {
    const editor = makeEditor();
    const pos = tablePos(editor);
    selectRows(editor, pos, 1, false);
    clearCells(editor);
    expect(rowsOf(editor)).toHaveLength(3);
    expect(rowsOf(editor)[1]).toMatch(/^\|\s*\|\s*\|\s*\|$/);
  });
});

describe('tableActions · ⌫ 的口径', () => {
  it('选中整行按 ⌫ 删行，⌘Z 撤回来', () => {
    const editor = makeEditor();
    const before = docToMarkdown(editor.getJSON());
    selectRows(editor, tablePos(editor), 1, false);
    expect(press(editor, 'Backspace')).toBe(true);
    expect(rowsOf(editor)).toHaveLength(2);
    editor.commands.undo();
    expect(docToMarkdown(editor.getJSON())).toBe(before);
  });

  it('选中整列按 Delete 删列', () => {
    const editor = makeEditor();
    selectCols(editor, tablePos(editor), 2, false);
    expect(press(editor, 'Delete')).toBe(true);
    expect(rowsOf(editor)[0]).toBe('| 模型 | 题目 |');
  });

  it('选中整张表按 ⌫ 删表，撤销后原样回来', () => {
    const editor = makeEditor();
    const before = docToMarkdown(editor.getJSON());
    selectTable(editor, tablePos(editor));
    expect(press(editor, 'Backspace')).toBe(true);
    expect(docToMarkdown(editor.getJSON())).toBe('前文\n\n后文');
    editor.commands.undo();
    expect(docToMarkdown(editor.getJSON())).toBe(before);
  });

  it('光标在格子里按 ⌫ 不归我们管（正常删字）', () => {
    const editor = makeEditor();
    cursorIn(editor, '物理');
    const view = editor.view;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.from + 2)));
    const handled = editor.extensionManager.extensions.find(e => e.name === 'tableKeys');
    expect(handled).toBeTruthy();
    // 光标选区：tableKeys 放行，交给后面的默认删字
    expect(tableTarget(editor.state)?.mode).toBe('cursor');
    press(editor, 'Backspace');
    expect(rowsOf(editor)).toHaveLength(3);
  });

  it('Esc 把整行选区收回成光标', () => {
    const editor = makeEditor();
    selectRows(editor, tablePos(editor), 2, false);
    expect(press(editor, 'Escape')).toBe(true);
    expect(tableTarget(editor.state)).toMatchObject({ mode: 'cursor', top: 2, left: 0 });
  });
});
