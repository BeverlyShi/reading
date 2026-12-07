/**
 * 正文图片的编辑态：独占一行居中、选中蓝框、左右把手调宽（松手吸附小 / 中 / 大）、⋮⋮ 把手拖到段落之间。
 *
 * 节点本身仍是行内的 image（老页面、原生主题 JSON 不迁移），只是显示成块；拖放也只落在顶层块之间，
 * 不会插进一句话中间——落点线由下面的插件自己画，Dropcursor 那根插在字里的竖线拖图片时藏掉（App.css）。
 */

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { GripVertical } from '@/components/ui/icons';
import { IMAGE_SIZE_PERCENT, isImageSize, nearestImageSize } from '@/services/wiki/imageSize';
import { cn } from '@/lib/utils';
import { WikiInlineImage } from './WikiInlineImage';
import { useWikiEditorContext } from './wikiEditorContext';

/** 调宽时最窄压到多少（%），再窄把手和图就挤在一起了 */
const MIN_PERCENT = 15;

type Resize = { x: number; percent: number; column: number; side: 'left' | 'right' };

export function ImageView({ node, selected, editor, getPos, updateAttributes }: NodeViewProps) {
  const { t } = useTranslation('editor');
  const { rel } = useWikiEditorContext();
  const size = isImageSize(node.attrs.size) ? node.attrs.size : null;
  const [livePercent, setLivePercent] = useState<number | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const resize = useRef<Resize | null>(null);
  const editable = editor.isEditable;
  const percent = livePercent ?? (size ? IMAGE_SIZE_PERCENT[size] : null);

  const startResize = (side: Resize['side']) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !box.current) return;
    event.preventDefault();
    event.stopPropagation();
    // 宽度按所在块（段落、列表项……）算，图片的 % 也是相对它
    const column = (box.current.closest('p, li, blockquote, td, th') ?? box.current.parentElement)?.getBoundingClientRect().width ?? 0;
    if (column <= 0) return;
    const start = percent ?? (box.current.getBoundingClientRect().width / column) * 100;
    resize.current = { x: event.clientX, percent: start, column, side };
    event.currentTarget.setPointerCapture(event.pointerId);
    setLivePercent(start);
    const pos = getPos();
    if (typeof pos === 'number') editor.commands.setNodeSelection(pos);
  };

  const moveResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const r = resize.current;
    if (!r) return;
    const dx = (event.clientX - r.x) * (r.side === 'left' ? -1 : 1);
    // 居中摆放，拖一边两边一起长，所以按两倍算
    setLivePercent(Math.max(MIN_PERCENT, Math.min(100, r.percent + (2 * dx / r.column) * 100)));
  };

  const endResize = () => {
    if (!resize.current) return;
    resize.current = null;
    const next = livePercent == null ? size : nearestImageSize(livePercent);
    setLivePercent(null);
    if (next && next !== size) updateAttributes({ size: next });
  };

  const handle = (side: Resize['side']) => (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      data-image-resize={side}
      onPointerDown={startResize(side)}
      onPointerMove={moveResize}
      onPointerUp={endResize}
      onPointerCancel={endResize}
      className={cn(
        'absolute top-1/2 z-10 flex h-16 w-5 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center transition-opacity',
        side === 'left' ? 'left-1' : 'right-1',
        selected || livePercent != null ? 'opacity-100' : 'opacity-0 group-hover/image:opacity-100',
      )}
    >
      <span className="block h-11 w-1.5 rounded-full border border-black/25 bg-white/95 shadow-sm" />
    </button>
  );

  return (
    <NodeViewWrapper
      as="span"
      ref={box}
      data-image-size={size ?? undefined}
      className="group/image relative mx-auto my-2 block max-w-full select-none"
      style={{ width: percent != null ? `${percent}%` : 'fit-content' }}
    >
      <span contentEditable={false} className="block">
        <WikiInlineImage
          src={String(node.attrs.src ?? '')}
          alt={node.attrs.alt == null ? undefined : String(node.attrs.alt)}
          pageRel={rel}
          draggable={false}
          className={cn('block rounded-lg', percent != null ? 'w-full' : 'max-w-full')}
        />
        {selected && <span aria-hidden className="pointer-events-none absolute inset-0 rounded-lg bg-link/5 ring-2 ring-link" />}
        {editable && (
          <>
            {handle('left')}
            {handle('right')}
            {livePercent == null && (
              <span
                data-drag-handle
                title={t('media.dragImage')}
                className={cn(
                  'absolute -left-7 top-1 flex h-6 w-5 cursor-grab items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:bg-muted',
                  selected ? 'opacity-100' : 'opacity-0 group-hover/image:opacity-100',
                )}
              >
                <GripVertical className="size-3.5" />
              </span>
            )}
            {livePercent != null && (
              <span className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/85 px-2.5 py-1 text-meta text-white">
                {t('media.snapTo', { size: t(`media.size.${nearestImageSize(livePercent)}`) })}
              </span>
            )}
          </>
        )}
      </span>
    </NodeViewWrapper>
  );
}

// ── 拖到段落之间 ──────────────────────────────────────────────────────────

const dropKey = new PluginKey<number | null>('imageBlockDrop');

/** 正在拖的是不是一张图片：tiptap 的拖动把手会先把它设成节点选区 */
function draggedImage(view: EditorView): NodeSelection | null {
  if (!view.dragging) return null;
  const sel = view.state.selection;
  return sel instanceof NodeSelection && sel.node.type.name === 'image' ? sel : null;
}

/** 图片独占的顶层段落：整段一起搬（段落上的块 id 跟着走），否则只摘图片 */
function soleTopParagraph(state: EditorState, sel: NodeSelection) {
  const $from = state.doc.resolve(sel.from);
  const parent = $from.parent;
  return $from.depth === 1 && parent.type.name === 'paragraph' && parent.childCount === 1
    ? { from: $from.before(1), to: $from.after(1), node: parent }
    : null;
}

/** 指针下方最近的顶层块缝：落在某块上半截就是它前面，下半截就是它后面 */
function boundaryAt(view: EditorView, clientY: number): number {
  const { doc } = view.state;
  let pos = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const dom = view.nodeDOM(pos);
    if (dom instanceof HTMLElement) {
      const rect = dom.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return pos;
    }
    pos += doc.child(i).nodeSize;
  }
  return doc.content.size;
}

/** 落点等于原位（图片独占的段落紧前 / 紧后）就不算挪动 */
function dropTarget(view: EditorView, sel: NodeSelection, clientY: number): number | null {
  const at = boundaryAt(view, clientY);
  const sole = soleTopParagraph(view.state, sel);
  return sole && (at === sole.from || at === sole.to) ? null : at;
}

function setDrop(view: EditorView, pos: number | null) {
  if (dropKey.getState(view.state) !== pos) view.dispatch(view.state.tr.setMeta(dropKey, pos));
}

function dropLine(): HTMLElement {
  const line = document.createElement('div');
  line.setAttribute('aria-hidden', 'true');
  line.contentEditable = 'false';
  line.style.cssText = 'position:relative;height:0;pointer-events:none;';
  line.innerHTML = '<div style="position:absolute;left:0;right:0;top:-1px;height:2px;border-radius:2px;background:var(--link)">'
    + '<div style="position:absolute;left:-4px;top:-3px;width:8px;height:8px;box-sizing:border-box;border-radius:50%;border:2px solid var(--link);background:var(--background)"></div></div>';
  return line;
}

/**
 * 拖图片期间在根元素上挂个标记，CSS 据此藏掉 Dropcursor 那根插在字里的竖线（它直接监听 DOM，拦不住）。
 * 标记打在根元素上、不打在编辑器上再用 `body:has(...)` 去找：根上的 :has() 会让页面每插一个节点都整页重算样式
 */
function markDragging(view: EditorView, on: boolean) {
  const root = view.dom.ownerDocument.documentElement;
  if (on) root.setAttribute('data-image-dragging', '');
  else root.removeAttribute('data-image-dragging');
}

function clearDrop(view: EditorView) {
  markDragging(view, false);
  setDrop(view, null);
}

/** 挂在 image 节点上（不另加扩展，免得编辑器扩展表和转换层的名单对不上） */
export function imageBlockDropPlugin() {
  return new Plugin<number | null>({
    key: dropKey,
    state: {
      init: () => null,
      apply: (tr, value) => {
        const meta = tr.getMeta(dropKey) as number | null | undefined;
        if (meta !== undefined) return meta;
        return value == null || !tr.docChanged ? value : tr.mapping.map(value);
      },
    },
    props: {
      decorations: state => {
        const pos = dropKey.getState(state);
        return pos == null ? null : DecorationSet.create(state.doc, [
          Decoration.widget(pos, dropLine, { key: 'image-drop-line', side: -1, ignoreSelection: true }),
        ]);
      },
      handleDOMEvents: {
        dragover: (view, event) => {
          const sel = draggedImage(view);
          if (!sel) return false;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          markDragging(view, true);
          setDrop(view, dropTarget(view, sel, event.clientY));
          return true;
        },
        dragleave: (view, event) => {
          const next = event.relatedTarget;
          if (!(next instanceof Node) || !view.dom.contains(next)) clearDrop(view);
          return false;
        },
        dragend: view => {
          clearDrop(view);
          return false;
        },
      },
      handleDrop: (view, event) => {
        const sel = draggedImage(view);
        if (!sel) return false;
        const at = dropTarget(view, sel, event.clientY);
        markDragging(view, false);
        const { state } = view;
        const tr = state.tr.setMeta(dropKey, null);
        if (at == null) {
          view.dispatch(tr);
          return true;
        }
        const sole = soleTopParagraph(state, sel);
        const paragraph = sole ? sole.node : state.schema.nodes.paragraph.create(null, sel.node);
        if (sole) tr.delete(sole.from, sole.to);
        else tr.delete(sel.from, sel.to);
        const insertAt = tr.mapping.map(at);
        tr.insert(insertAt, paragraph);
        tr.setSelection(NodeSelection.create(tr.doc, insertAt + 1));
        view.dispatch(tr.scrollIntoView());
        view.focus();
        return true;
      },
    },
  });
}
