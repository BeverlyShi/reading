/**
 * tableActions — 表格的整块操作（工具条、行列抓手、键盘共用一套）
 *
 * 加行加列删行删列的底层全是 Tiptap 免费表格插件（prosemirror-tables）现成的命令，
 * 这里只补三样它没管的：
 * - 选区口径：点抓手选整行 / 整列 / 整张表，按住 ⇧ 从上一次的起点连过去；
 * - 删到一行不剩时整张表一起删（底层的 deleteRow / deleteColumn 碰到「全选」会直接拒绝）；
 * - 删除后弹一条可撤销的提示，撤销就是编辑器自己的 undo，与 ⌘Z 同一条历史。
 *
 * 键盘口径（tableKeys）：选中整行 / 整列按 ⌫ 删掉这几行 / 几列，选中整张表按 ⌫ 删表；
 * 只拖选一片格子按 ⌫ 照旧只清空内容（交给底层），免得想清字时误删行列。
 */

import { Extension, type Editor } from '@tiptap/react';
import { NodeSelection, TextSelection, type EditorState } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { CellSelection, TableMap, deleteCellSelection, findTable, isInTable, selectedRect } from '@tiptap/pm/tables';
import { toast } from 'sonner';
import i18n from '@/i18n';

/** 当前选区落在哪张表上、是哪种选法 */
export type TableMode = 'cursor' | 'rows' | 'cols' | 'cells' | 'table';

export interface TableTarget {
  /** 表格节点的位置（节点前）；内容从 pos + 1 起 */
  pos: number;
  node: PMNode;
  mode: TableMode;
  /** 作用范围（行列下标，右 / 下边界不含）：整表选中时是全表 */
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 选区所在的表与选法；不在表里返回 null */
export function tableTarget(state: EditorState): TableTarget | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.type.name === 'table') {
    const map = TableMap.get(selection.node);
    return { pos: selection.from, node: selection.node, mode: 'table', top: 0, bottom: map.height, left: 0, right: map.width };
  }
  if (!isInTable(state)) return null;
  const found = findTable(selection.$head);
  if (!found) return null;
  const rect = selectedRect(state);
  let mode: TableMode = 'cursor';
  if (selection instanceof CellSelection) {
    const rows = selection.isRowSelection();
    const cols = selection.isColSelection();
    // 表格插件会把整表的节点选区规整成「所有格子都选中」，两种都算选中整张表
    mode = rows && cols ? 'table' : rows ? 'rows' : cols ? 'cols' : 'cells';
  }
  return { pos: found.pos, node: found.node, mode, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
}

/** 表里第 row 行第 col 列那个格子的位置（格子节点前） */
function cellPos(tablePos: number, table: PMNode, row: number, col: number): number {
  const map = TableMap.get(table);
  return tablePos + 1 + map.map[row * map.width + col];
}

/** 当前表格在最新文档里的样子（命令跑完表格节点会换新） */
function liveTable(editor: Editor, pos: number): PMNode | null {
  const node = editor.state.doc.nodeAt(pos);
  return node?.type.name === 'table' ? node : null;
}

/** 光标放进某一格的开头 */
function putCursor(editor: Editor, tablePos: number, row: number, col: number) {
  const table = liveTable(editor, tablePos);
  if (!table) return;
  const map = TableMap.get(table);
  const r = Math.min(Math.max(row, 0), map.height - 1);
  const c = Math.min(Math.max(col, 0), map.width - 1);
  const { tr, doc } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(cellPos(tablePos, table, r, c) + 1))));
}

// ── 选择 ─────────────────────────────────────────────────────────────────

/** 选中整行（extend：按住 ⇧ 时从上一次的起点连到这一行） */
export function selectRows(editor: Editor, tablePos: number, row: number, extend: boolean) {
  const table = liveTable(editor, tablePos);
  if (!table) return;
  const current = tableTarget(editor.state);
  let anchor = row;
  if (extend && current?.pos === tablePos) {
    const { selection } = editor.state;
    anchor = selection instanceof CellSelection
      ? TableMap.get(table).findCell(selection.$anchorCell.pos - tablePos - 1).top
      : current.top;
  }
  const { doc, tr } = editor.state;
  const selection = CellSelection.rowSelection(
    doc.resolve(cellPos(tablePos, table, anchor, 0)),
    doc.resolve(cellPos(tablePos, table, row, 0)),
  );
  editor.view.dispatch(tr.setSelection(selection));
  editor.view.focus();
}

/** 选中整列，口径同 selectRows */
export function selectCols(editor: Editor, tablePos: number, col: number, extend: boolean) {
  const table = liveTable(editor, tablePos);
  if (!table) return;
  const current = tableTarget(editor.state);
  let anchor = col;
  if (extend && current?.pos === tablePos) {
    const { selection } = editor.state;
    anchor = selection instanceof CellSelection
      ? TableMap.get(table).findCell(selection.$anchorCell.pos - tablePos - 1).left
      : current.left;
  }
  const { doc, tr } = editor.state;
  const selection = CellSelection.colSelection(
    doc.resolve(cellPos(tablePos, table, 0, anchor)),
    doc.resolve(cellPos(tablePos, table, 0, col)),
  );
  editor.view.dispatch(tr.setSelection(selection));
  editor.view.focus();
}

/** 选中整张表（落地后被表格插件规整成全选格子，⌫ 直接删表，⌘Z 撤销） */
export function selectTable(editor: Editor, tablePos: number) {
  if (!liveTable(editor, tablePos)) return;
  const { doc, tr } = editor.state;
  editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, tablePos)));
  editor.view.focus();
}

// ── 加行加列 ─────────────────────────────────────────────────────────────

/** 整表选中时底层命令找不到「当前格」，先把光标放进最后一格 */
function ensureCellCursor(editor: Editor, target: TableTarget) {
  if (target.mode !== 'table') return;
  putCursor(editor, target.pos, target.bottom - 1, target.right - 1);
}

/** 加一行，光标落进新行（与原型一致：加完就能接着打字） */
export function addRow(editor: Editor, below: boolean) {
  const target = tableTarget(editor.state);
  if (!target) return;
  ensureCellCursor(editor, target);
  const ok = below ? editor.chain().focus().addRowAfter().run() : editor.chain().focus().addRowBefore().run();
  if (ok) putCursor(editor, target.pos, below ? target.bottom : target.top, target.left);
}

export function addColumn(editor: Editor, right: boolean) {
  const target = tableTarget(editor.state);
  if (!target) return;
  ensureCellCursor(editor, target);
  const ok = right ? editor.chain().focus().addColumnAfter().run() : editor.chain().focus().addColumnBefore().run();
  if (ok) putCursor(editor, target.pos, target.top, right ? target.right : target.left);
}

/** 表格下沿的「新增一行」：总是加在最后 */
export function appendRow(editor: Editor, tablePos: number) {
  const table = liveTable(editor, tablePos);
  if (!table) return;
  const map = TableMap.get(table);
  putCursor(editor, tablePos, map.height - 1, 0);
  if (editor.chain().focus().addRowAfter().run()) putCursor(editor, tablePos, map.height, 0);
}

// ── 删除与清空 ───────────────────────────────────────────────────────────

/** 删除都弹这一条：撤销就是编辑器自己的 undo，与 ⌘Z 同一条历史 */
function undoToast(editor: Editor, message: string) {
  toast(message, {
    action: { label: i18n.t('editor:common.undo'), onClick: () => { if (!editor.isDestroyed) editor.chain().focus().undo().run(); } },
  });
}

export function deleteTable(editor: Editor) {
  const target = tableTarget(editor.state);
  if (!target) return false;
  // 万一是没被规整的整表节点选区，底层 deleteTable 找不到表，直接删选区
  const ok = editor.state.selection instanceof NodeSelection
    ? editor.chain().focus().deleteSelection().run()
    : editor.chain().focus().deleteTable().run();
  if (ok) undoToast(editor, i18n.t('editor:table.tableDeleted'));
  return ok;
}

/** 删所在的行；一行不剩时整张表一起删 */
export function deleteRows(editor: Editor) {
  const target = tableTarget(editor.state);
  if (!target) return false;
  const map = TableMap.get(target.node);
  if (target.mode === 'table' || (target.top === 0 && target.bottom === map.height)) return deleteTable(editor);
  const ok = editor.chain().focus().deleteRow().run();
  if (!ok) return false;
  putCursor(editor, target.pos, target.top, target.left);
  undoToast(editor, i18n.t('editor:table.rowDeleted'));
  return true;
}

export function deleteColumns(editor: Editor) {
  const target = tableTarget(editor.state);
  if (!target) return false;
  const map = TableMap.get(target.node);
  if (target.mode === 'table' || (target.left === 0 && target.right === map.width)) return deleteTable(editor);
  const ok = editor.chain().focus().deleteColumn().run();
  if (!ok) return false;
  putCursor(editor, target.pos, target.top, target.left);
  undoToast(editor, i18n.t('editor:table.columnDeleted'));
  return true;
}

/** 清空选中格子里的字，格子保留 */
export function clearCells(editor: Editor) {
  return editor.chain().focus().command(({ state, dispatch }) => deleteCellSelection(state, dispatch)).run();
}

// ── 键盘 ─────────────────────────────────────────────────────────────────

function deleteBySelection(editor: Editor): boolean {
  const target = tableTarget(editor.state);
  if (!target) return false;
  if (target.mode === 'table') return deleteTable(editor);
  if (target.mode === 'rows') return deleteRows(editor);
  if (target.mode === 'cols') return deleteColumns(editor);
  // 一片格子 / 光标：交给底层（清空内容 / 正常删字）
  return false;
}

/**
 * 优先级要压过表格插件自己的 Backspace（它只认「所有格子都选中」才删表），
 * 不是整行 / 整列 / 整表选区时一律放行，不影响正常删字与补全菜单的按键。
 *
 * 失焦时把格子选区收回成光标：工具条只在编辑器有焦点时出，而格子的选中底色是装饰、失焦也留着，
 * 不收就会剩下「格子蓝着、工具条没了」的半截状态。点工具条与抓手都拦了 mousedown，不会触发失焦。
 */
export const TableKeys = Extension.create({
  name: 'tableKeys',
  priority: 1000,
  onBlur() {
    const target = tableTarget(this.editor.state);
    if (target && target.mode !== 'cursor') putCursor(this.editor, target.pos, target.top, target.left);
  },
  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => deleteBySelection(editor),
      Delete: ({ editor }) => deleteBySelection(editor),
      Escape: ({ editor }) => {
        const target = tableTarget(editor.state);
        if (!target || target.mode === 'cursor') return false;
        putCursor(editor, target.pos, target.top, target.left);
        return true;
      },
    };
  },
});
