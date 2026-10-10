/**
 * TableControls — 表格的工具条与行列抓手（wiki 编辑器 · 输出文档共用）
 *
 * 选中了表格的一部分（整行 / 整列 / 一片格子 / 整张表）时，表格上方浮出工具条；光标只是落在格子里打字
 * 不出，免得挡字。鼠标移到表格上时，
 * 每行左边出竖抓手、每列上方出横抓手、左上角出整表抓手。点抓手选中，按住 ⇧ 再点连选。
 * 操作本身都在 tableActions，这里只管画在哪、什么时候出。
 *
 * 不用 NodeView：表格的 DOM 归插件的 TableView 管，往里塞按钮会搅乱它的列宽与选区。
 * 改成在编辑器外层（定位容器）上叠一层绝对定位的浮层，位置每次事务 / 尺寸变化时现量。
 * 行列边界按 TableMap 从格子上量，合并格（下一批）进来也对得上。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { TableMap, findTable } from '@tiptap/pm/tables';
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Eraser,
  GripHorizontal,
  GripVertical,
  Minus,
  Plus,
  Table2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import {
  addColumn,
  addRow,
  appendRow,
  clearCells,
  deleteColumns,
  deleteRows,
  deleteTable,
  selectCols,
  selectRows,
  selectTable,
  tableTarget,
  type TableMode,
} from './tableActions';

/** 量出来的表格几何（相对定位容器） */
interface TableLayout {
  pos: number;
  top: number;
  left: number;
  width: number;
  height: number;
  /** 每一行 / 每一列的起点与长度 */
  rows: { start: number; size: number }[];
  cols: { start: number; size: number }[];
}

/** 抓手、工具条与表格之间的距离 */
const COL_GRIP_GAP = 20;
const ROW_GRIP_GAP = 22;
/** 鼠标从表格挪到抓手要穿过一道缝：离开后缓一下再收，不然抓手够不着 */
const HOVER_GRACE_MS = 200;

/** 从 DOM 量一张表：行列边界按 TableMap 记，合并格跨几行几列都量得准 */
function measure(editor: Editor, pos: number, container: HTMLElement): TableLayout | null {
  const table = editor.state.doc.nodeAt(pos);
  if (!table || table.type.name !== 'table') return null;
  const wrapper = editor.view.nodeDOM(pos);
  if (!(wrapper instanceof HTMLElement)) return null;
  const tableEl = wrapper.tagName === 'TABLE' ? wrapper : wrapper.querySelector('table');
  if (!tableEl) return null;

  const origin = container.getBoundingClientRect();
  const box = tableEl.getBoundingClientRect();
  const map = TableMap.get(table);
  const xs: number[] = new Array(map.width + 1);
  const ys: number[] = new Array(map.height + 1);
  const seen = new Set<number>();
  for (const offset of map.map) {
    if (seen.has(offset)) continue;
    seen.add(offset);
    const dom = editor.view.nodeDOM(pos + 1 + offset);
    if (!(dom instanceof HTMLElement)) continue;
    const rect = map.findCell(offset);
    const r = dom.getBoundingClientRect();
    xs[rect.left] ??= r.left;
    xs[rect.right] ??= r.right;
    ys[rect.top] ??= r.top;
    ys[rect.bottom] ??= r.bottom;
  }
  // 量不到的边（理论上不会）按表格外框兜底
  xs[0] ??= box.left;
  xs[map.width] ??= box.right;
  ys[0] ??= box.top;
  ys[map.height] ??= box.bottom;
  for (let i = 1; i < map.width; i++) xs[i] ??= xs[i - 1];
  for (let i = 1; i < map.height; i++) ys[i] ??= ys[i - 1];

  return {
    pos,
    top: box.top - origin.top,
    left: box.left - origin.left,
    width: box.width,
    height: box.height,
    rows: Array.from({ length: map.height }, (_, i) => ({ start: ys[i] - origin.top, size: ys[i + 1] - ys[i] })),
    cols: Array.from({ length: map.width }, (_, i) => ({ start: xs[i] - origin.left, size: xs[i + 1] - xs[i] })),
  };
}

/** 鼠标所在的表格 DOM → 它在文档里的位置 */
function tablePosFromDom(editor: Editor, el: Element): number | null {
  const cell = el.querySelector('td, th');
  if (!cell) return null;
  try {
    const found = findTable(editor.state.doc.resolve(editor.view.posAtDOM(cell, 0)));
    return found ? found.pos : null;
  } catch {
    return null;
  }
}

interface ToolItem {
  id: string;
  label: string;
  icon: LucideIcon;
  run: (editor: Editor) => unknown;
  danger?: boolean;
  disabled?: boolean;
}

/** 工具条按选法给项（原型口径）：选行出行的操作，选列出列的操作，一片格子多一个「清空内容」 */
function toolGroups(mode: TableMode, top: number): ToolItem[][] {
  const rowAdd: ToolItem[] = [
    { id: 'addRowBefore', label: i18n.t('editor:table.addRowBefore'), icon: ArrowUpToLine, run: e => addRow(e, false), disabled: top === 0 },
    { id: 'addRowAfter', label: i18n.t('editor:table.addRowAfter'), icon: ArrowDownToLine, run: e => addRow(e, true) },
  ];
  const colAdd: ToolItem[] = [
    { id: 'addColumnBefore', label: i18n.t('editor:table.addColumnBefore'), icon: ArrowLeftToLine, run: e => addColumn(e, false) },
    { id: 'addColumnAfter', label: i18n.t('editor:table.addColumnAfter'), icon: ArrowRightToLine, run: e => addColumn(e, true) },
  ];
  const clear: ToolItem = { id: 'clearCells', label: i18n.t('editor:table.clearCells'), icon: Eraser, run: clearCells };
  const delRow: ToolItem = { id: 'deleteRow', label: i18n.t('editor:table.deleteRow'), icon: Minus, run: deleteRows, danger: mode === 'rows' };
  const delCol: ToolItem = { id: 'deleteColumn', label: i18n.t('editor:table.deleteColumn'), icon: Minus, run: deleteColumns, danger: mode === 'cols' };
  const delTable: ToolItem = { id: 'deleteTable', label: i18n.t('editor:table.deleteTable'), icon: Trash2, run: deleteTable, danger: true };

  if (mode === 'rows') return [rowAdd, [clear], [delRow], [delTable]];
  if (mode === 'cols') return [colAdd, [clear], [delCol], [delTable]];
  if (mode === 'cells') return [rowAdd, colAdd, [clear], [delRow, delCol], [delTable]];
  // 整张表选中
  return [rowAdd, colAdd, [delRow, delCol], [delTable]];
}

export function TableControls({ editor, container }: {
  editor: Editor | null;
  /** 定位容器：浮层按它的左上角摆，要求它是 position: relative 且随正文一起滚 */
  container: HTMLElement | null;
}) {
  const { t } = useTranslation('editor');
  // 选区落在哪张表、哪种选法
  const active = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      if (!instance || !instance.isEditable) return null;
      const target = tableTarget(instance.state);
      if (!target) return null;
      return {
        pos: target.pos,
        mode: target.mode,
        top: target.top,
        bottom: target.bottom,
        left: target.left,
        right: target.right,
        focused: instance.isFocused,
      };
    },
  });

  const [hoverPos, setHoverPos] = useState<number | null>(null);
  const graceRef = useRef(0);

  // 鼠标在哪张表上：挂在容器上做事件委托，挪到浮层自己身上（抓手、工具条）不算离开
  useEffect(() => {
    if (!container || !editor) return;
    const onMove = (event: MouseEvent) => {
      const el = event.target as Element | null;
      const tableEl = el?.closest?.('.ProseMirror table');
      if (tableEl) {
        window.clearTimeout(graceRef.current);
        setHoverPos(tablePosFromDom(editor, tableEl));
        return;
      }
      if (el?.closest?.('[data-table-controls]')) {
        window.clearTimeout(graceRef.current);
        return;
      }
      window.clearTimeout(graceRef.current);
      graceRef.current = window.setTimeout(() => setHoverPos(null), HOVER_GRACE_MS);
    };
    const onLeave = () => {
      window.clearTimeout(graceRef.current);
      graceRef.current = window.setTimeout(() => setHoverPos(null), HOVER_GRACE_MS);
    };
    container.addEventListener('mousemove', onMove);
    container.addEventListener('mouseleave', onLeave);
    return () => {
      container.removeEventListener('mousemove', onMove);
      container.removeEventListener('mouseleave', onLeave);
      window.clearTimeout(graceRef.current);
    };
  }, [container, editor]);

  // 正在操作的那张表优先；没有就是鼠标所在的那张
  const isActive = !!active && active.focused;
  const targetPos = isActive ? active.pos : hoverPos;

  const [layout, setLayout] = useState<TableLayout | null>(null);
  const frameRef = useRef(0);
  const remeasure = useCallback(() => {
    window.cancelAnimationFrame(frameRef.current);
    frameRef.current = window.requestAnimationFrame(() => {
      if (!editor || editor.isDestroyed || !container || targetPos == null) { setLayout(null); return; }
      setLayout(measure(editor, targetPos, container));
    });
  }, [editor, container, targetPos]);

  // 位置要跟着：每次事务（打字会撑高行）、容器尺寸变化、表格横向滚动
  useLayoutEffect(() => {
    remeasure();
    if (!editor || !container) return;
    editor.on('transaction', remeasure);
    const observer = new ResizeObserver(remeasure);
    observer.observe(container);
    container.addEventListener('scroll', remeasure, true);
    return () => {
      editor.off('transaction', remeasure);
      observer.disconnect();
      container.removeEventListener('scroll', remeasure, true);
      window.cancelAnimationFrame(frameRef.current);
    };
  }, [editor, container, remeasure]);

  if (!editor || !editor.isEditable || !layout || layout.pos !== targetPos) return null;

  const on = isActive && active.pos === layout.pos ? active : null;
  // 只认「选中」：光标在格子里（含格子里选中几个字，那归文字气泡菜单）不出
  const showBar = !!on && on.mode !== 'cursor';
  const keep = (event: ReactMouseEvent) => event.preventDefault();

  const gripClass = 'absolute flex items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground';
  const gripOn = 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground';

  return (
    <div data-table-controls="" className="contents">
      {showBar && (
        <div
          role="toolbar"
          aria-label={t('table.toolbar')}
          className="absolute z-20 flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg"
          style={{ left: layout.left, top: layout.top - COL_GRIP_GAP - 6, transform: 'translateY(-100%)' }}
        >
          {toolGroups(on.mode, on.top).map((group, gi) => (
            <div key={gi} className="flex items-center gap-0.5">
              {gi > 0 && <span className="mx-0.5 h-4 w-px bg-border" />}
              {group.map(item => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.label}
                    aria-label={item.label}
                    disabled={item.disabled}
                    onMouseDown={keep}
                    onClick={() => item.run(editor)}
                    className={cn(
                      'flex h-6 items-center gap-1 rounded-md px-2 text-xs transition-colors disabled:pointer-events-none disabled:text-muted-foreground/60',
                      item.danger ? 'text-danger hover:bg-danger/10' : 'text-foreground hover:bg-muted',
                    )}
                  >
                    <Icon className="size-3" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* 整表抓手：左上角 */}
      <button
        type="button"
        aria-label={t('table.selectTable')}
        title={t('table.selectTableTitle')}
        onMouseDown={keep}
        onClick={() => selectTable(editor, layout.pos)}
        className={cn(gripClass, 'z-10 size-4', on?.mode === 'table' && gripOn)}
        style={{ left: layout.left - ROW_GRIP_GAP, top: layout.top - COL_GRIP_GAP }}
      >
        <Table2 className="size-3" />
      </button>

      {/* 列抓手：每列上方 */}
      {layout.cols.map((col, i) => {
        const selected = !!on && (on.mode === 'cols' || on.mode === 'table') && i >= on.left && i < on.right;
        return (
          <button
            key={`c${i}`}
            type="button"
            aria-label={t('table.selectColumn', { n: i + 1 })}
            title={t('table.selectColumnTitle')}
            onMouseDown={keep}
            onClick={event => selectCols(editor, layout.pos, i, event.shiftKey)}
            className={cn(gripClass, 'z-10 h-4 w-8', selected && gripOn)}
            style={{ left: col.start + col.size / 2 - 16, top: layout.top - COL_GRIP_GAP } as CSSProperties}
          >
            <GripHorizontal className="size-3" />
          </button>
        );
      })}

      {/* 行抓手：每行左边 */}
      {layout.rows.map((row, i) => {
        const selected = !!on && (on.mode === 'rows' || on.mode === 'table') && i >= on.top && i < on.bottom;
        return (
          <button
            key={`r${i}`}
            type="button"
            aria-label={i === 0 ? t('table.selectFirstRow') : t('table.selectRow', { n: i + 1 })}
            title={t('table.selectRowTitle')}
            onMouseDown={keep}
            onClick={event => selectRows(editor, layout.pos, i, event.shiftKey)}
            className={cn(gripClass, 'z-10 h-7 w-4', selected && gripOn)}
            style={{ left: layout.left - ROW_GRIP_GAP, top: row.start + row.size / 2 - 14 }}
          >
            <GripVertical className="size-3" />
          </button>
        );
      })}

      {/* 表格下沿：新增一行 */}
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => appendRow(editor, layout.pos)}
        className="absolute z-10 flex h-6 items-center justify-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        style={{ left: layout.left, top: layout.top + layout.height + 4, width: layout.width }}
      >
        <Plus className="size-3" />
        {t('table.appendRow')}
      </button>
    </div>
  );
}
