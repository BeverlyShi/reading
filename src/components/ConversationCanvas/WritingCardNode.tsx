/**
 * WritingCardNode.tsx — 画布写作卡片（画布交互重构 · 批 1）
 *
 * 卡片 = 一个子主题一张卡，固定 380×460，内部是 Notion 式文档流（TipTap），内容超高向内滚。
 * 2026-08-23 起它是画布上唯一的内容载体（老的岛 / 簇 / 结论卡系统已整体退役）。
 *
 * 两态是这张卡的核心机制，全部围绕「滚轮归谁」与「拖动归谁」两个手势冲突：
 *   静止态：editable=false、内容区 overflow:hidden、不加 nowheel → 滚轮归画布缩放，拖哪都是拖卡；
 *   编辑态：editable=true、overflow-y:auto、内容区加 nowheel + nodrag → 滚轮滚卡内、
 *           按住拖是选文字（不再拖走整张卡）。卡头永远不加 nodrag，任何时候都能拖着卡走。
 * 进出：点内容区进编辑，点卡外（含画布空白）出编辑并立刻存一次。
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import { Trash2 } from 'lucide-react';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useComponentLibraryStore } from '@/stores/componentLibraryStore';
import type { Reveal } from '@/services/canvas/templateEngine';
import { defaultsOf, type CanvasComponent } from '@/services/canvasService';
import { collectMediaIds, gcCardMedia } from '@/services/canvas/cardMedia';
import { SlashMenu, createSlashMenuExtension, type SlashItem, type SlashMenuHandlers, type SlashMenuState } from './SlashMenu';
import { COMP_BLOCK_NAME, createCompBlockExtension, type CompBlockHost } from './CompBlockNode';
import { createMediaBlockExtension } from './MediaBlockNode';
import { ComponentDataForm, type ComponentDataFormRequest } from './ComponentDataForm';

export const WRITING_CARD_WIDTH = 380;
export const WRITING_CARD_HEIGHT = 460;
/** 露出=title 时只剩卡头；=dot 时收成一个圆点（与引擎的 CARD_METRICS 同口径） */
export const WRITING_CARD_TITLE_HEIGHT = 48;
export const WRITING_CARD_DOT_SIZE = 24;
/** 打字防抖落库间隔：够长到不把 SQLite 打满，够短到切走前多半已经存过 */
const SAVE_DEBOUNCE_MS = 800;

export interface WritingCardNodeData {
  cardId: string;
  /** 卡头 hover 出的删除入口（二次确认在画布层，同删簇口径） */
  onRequestDelete?: (cardId: string) => void;
  /**
   * 露出程度（模板区域的槽位说了算，自由卡片恒 full）：
   * title 只渲卡头、dot 收成一个圆点，点一下就回到 full（写回 slots_json 的 reveal）。
   */
  reveal?: Reveal;
  /** 这张卡此刻在某个槽位里（拖动 / 删除的裁决口径与自由卡片不同） */
  inSlot?: boolean;
  onRequestReveal?: (cardId: string, reveal: Reveal) => void;
  /**
   * 指针进出这张卡（只有槽内卡才接）：区域节点与卡片是两个 RF 节点，CSS :hover 隔着
   * DOM 够不着——槽位工具条要跟着卡片 hover 走，只能由卡片把这一下报回画布再转给区域。
   */
  onHoverChange?: (cardId: string, hovering: boolean) => void;
  [key: string]: unknown;
}
export type WritingCardRFNode = Node<WritingCardNodeData, 'writingCard'>;

/** 存进库的是 JSON 字符串；空串 / 坏值一律当空文档（同画布层「坏值当没有」的容错纪律）。 */
function parseDoc(docJson: string): JSONContent | undefined {
  if (!docJson) return undefined;
  try {
    return JSON.parse(docJson) as JSONContent;
  } catch {
    return undefined;
  }
}

function WritingCardNodeInner({ data }: NodeProps<WritingCardRFNode>) {
  const cardId = data.cardId;
  const reveal: Reveal = data.reveal ?? 'full';
  const saveCardContent = useCanvasCardStore(s => s.saveCardContent);
  const pendingEditCardId = useCanvasCardStore(s => s.pendingEditCardId);
  const consumePendingEdit = useCanvasCardStore(s => s.consumePendingEdit);

  // 初始内容只在挂载时读一次：之后事实源是编辑器自己。跟着 store 走会在每次防抖落库后
  // 把内容再灌回编辑器，光标当场跳回开头。
  const [initial] = useState(() => useCanvasCardStore.getState().cards.find(c => c.id === cardId));
  const [title, setTitle] = useState(initial?.title ?? '');
  const [editing, setEditing] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  // 内容超出卡高 → 底部出渐隐，暗示「下面还有」
  const [overflowing, setOverflowing] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 存盘取的是「此刻」的标题，不能吃 effect 闭包里的旧值
  const titleValueRef = useRef(title);
  titleValueRef.current = title;

  // / 菜单：状态给渲染，ref 给插件回调（插件只在挂载时拿一次 handlers，见 createSlashMenuExtension）
  const [slash, setSlash] = useState<(SlashMenuState & { index: number }) | null>(null);
  const slashRef = useRef<(SlashMenuState & { index: number }) | null>(null);
  const setSlashState = useCallback((next: (SlashMenuState & { index: number }) | null) => {
    slashRef.current = next;
    setSlash(next);
  }, []);
  const handlersRef = useRef<SlashMenuHandlers | null>(null);
  const slashExtRef = useRef(createSlashMenuExtension(handlersRef));

  // 组件方块（批 2）：方块里的「编辑数据」要弹表单，而表单是 Dialog，活在编辑器之外，
  // 所以方块经 hostRef 把请求交回卡片。表单打开期间用 compFormRef 拦住「点卡外退出编辑」——
  // 否则填到一半编辑器就被收走，插入落不回原来的光标处。
  const compHostRef = useRef<CompBlockHost | null>(null);
  const compBlockExtRef = useRef(createCompBlockExtension(compHostRef));
  // 媒体方块：去重范围是「单张卡」，cardId 在建扩展时就钉死（编辑器只创建一次）
  const mediaBlockExtRef = useRef(createMediaBlockExtension({ cardId }));
  const [compForm, setCompForm] = useState<ComponentDataFormRequest | null>(null);
  const compFormRef = useRef<ComponentDataFormRequest | null>(null);
  const openCompForm = useCallback((req: ComponentDataFormRequest | null) => {
    compFormRef.current = req;
    setCompForm(req);
  }, []);

  // 组件库是全局的、加载一次就够（store 内部合并在途请求），卡片挂载时顺手要一次：
  // / 菜单读的是内存那份，没加载过就只能显示空态。
  useEffect(() => { void useComponentLibraryStore.getState().loadComponents(); }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        // 只留两级标题：卡片是子主题里的一篇短文，三级以上的层级在这个尺寸里没有意义
        heading: { levels: [2, 3] },
      }),
      Placeholder.configure({ placeholder: '输入 / 唤起方块菜单' }),
      TaskList,
      TaskItem.configure({ nested: false }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      slashExtRef.current,
      compBlockExtRef.current,
      mediaBlockExtRef.current,
    ],
    content: parseDoc(initial?.docJson ?? ''),
    editable: false,
    // 静止态点一下就进编辑：这一层由外层容器的 onClick 管，编辑器自身不抢焦点
    editorProps: { attributes: { class: 'writing-card-prose' } },
  });

  const flushSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!editor) return;
    const json = JSON.stringify(editor.getJSON());
    // 落库成功才回收媒体：正文里删掉的媒体块过了宽限期就连文件一起清（撤销还能救回来的那段时间不动）
    void saveCardContent(cardId, titleValueRef.current, json)
      .then(() => gcCardMedia(cardId, collectMediaIds(json)))
      .catch(() => {});
  }, [editor, cardId, saveCardContent]);

  /** 量一次内容是否溢出（挂载后 + 每次改动后）：卡高固定，超了才有渐隐 */
  const measureOverflow = useCallback(() => {
    const el = bodyRef.current;
    if (el) setOverflowing(el.scrollHeight - el.clientHeight > 4);
  }, []);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      flushSave();
    }, SAVE_DEBOUNCE_MS);
  }, [flushSave]);

  // onUpdate 用订阅而不是 useEditor 的 onUpdate 选项：后者也会被闭包钉死在首帧
  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => { scheduleSave(); measureOverflow(); };
    editor.on('update', onUpdate);
    measureOverflow();
    return () => { editor.off('update', onUpdate); };
  }, [editor, scheduleSave, measureOverflow]);

  // 卸载兜底：切范围 / 删卡时把没到点的那次防抖补上
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  useEffect(() => {
    editor?.setEditable(editing);
    if (editing) editor?.commands.focus('end');
  }, [editor, editing]);

  // 编辑只在 full 态发生：被槽位收成标题 / 圆点时，先把没到点的那次防抖补上再退出
  useEffect(() => {
    if (reveal === 'full' || !editing) return;
    setEditing(false);
    setTitleEditing(false);
    flushSave();
  }, [reveal, editing, flushSave]);

  // 新建的卡挂载即进编辑（双击空白建卡 = 就地开始写），一次性信号用后即清
  useEffect(() => {
    if (pendingEditCardId !== cardId) return;
    consumePendingEdit();
    setEditing(true);
  }, [pendingEditCardId, cardId, consumePendingEdit]);

  // 点卡外（画布空白 / 别的卡）退出编辑态并立刻存一次。用 pointerdown 捕获阶段：
  // 画布的 pane click 会先被 React Flow 拿去平移，等到 click 冒泡回来已经晚了一拍。
  useEffect(() => {
    if (!editing && !titleEditing) return;
    const onDown = (e: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      // 数据表单开着时一律不退：表单是 portal 弹窗，点它就是「点卡外」，退了插入就没处落
      if (compFormRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target && (root.contains(target) || target.closest('[data-slash-index]'))) return;
      setEditing(false);
      setTitleEditing(false);
      flushSave();
    };
    document.addEventListener('pointerdown', onDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onDown, { capture: true });
  }, [editing, titleEditing, flushSave]);

  /** 把组件插进文档：body / height / fields 全文进 attrs = 插入即快照（见 CompBlockNode）。 */
  const insertCompBlock = useCallback((pos: number, comp: CanvasComponent, data: Record<string, string>) => {
    if (!editor) return;
    editor.chain().focus().insertContentAt(pos, {
      type: COMP_BLOCK_NAME,
      attrs: { compName: comp.name, height: comp.height, fields: comp.fields, body: comp.body, data },
    }).run();
  }, [editor]);

  // 方块里的「编辑数据」：请求原样转给表单（onConfirm 就是方块自己的 updateAttributes）
  compHostRef.current = { requestEditData: req => openCompForm(req) };

  // / 菜单的四个回调：↑↓ 移动选中、Enter 确认、Esc 关闭，其余按键放行给编辑器
  handlersRef.current = {
    onOpen: state => setSlashState({ ...state, index: 0 }),
    onUpdate: state => setSlashState({
      ...state,
      index: Math.min(slashRef.current?.index ?? 0, Math.max(0, state.items.length - 1)),
    }),
    onClose: () => setSlashState(null),
    onKeyDown: event => {
      const cur = slashRef.current;
      if (!cur) return false;
      if (event.key === 'ArrowDown') {
        setSlashState({ ...cur, index: (cur.index + 1) % Math.max(1, cur.items.length) });
        return true;
      }
      if (event.key === 'ArrowUp') {
        const n = Math.max(1, cur.items.length);
        setSlashState({ ...cur, index: (cur.index - 1 + n) % n });
        return true;
      }
      if (event.key === 'Enter') {
        const item = cur.items[cur.index];
        // 置灰的提示项（组件库为空）选中了也不做事，但按键照样吃掉：别让 Enter 漏成换行
        if (item && !item.disabled) cur.command(item);
        return true;
      }
      if (event.key === 'Escape') {
        setSlashState(null);
        return true;
      }
      return false;
    },
    // 选中组件项：先把触发文本（含 /）删掉，记下此刻的光标位置，再弹表单。
    // 位置必须当场记：表单一开编辑器就失焦，等确认时读 selection 只会插到文末。
    onPickComponent: (ed, range, comp) => {
      ed.chain().focus().deleteRange(range).run();
      const pos = ed.state.selection.from;
      if (comp.fields.length === 0) {
        insertCompBlock(pos, comp, {});
        return;
      }
      openCompForm({
        compName: comp.name,
        fields: comp.fields,
        data: defaultsOf(comp.fields),
        onConfirm: data => insertCompBlock(pos, comp, data),
      });
    },
  };

  const handlePickSlashItem = useCallback((item: SlashItem) => {
    if (item.disabled) return;
    slashRef.current?.command(item);
  }, []);

  const handleTitleCommit = useCallback(() => {
    setTitleEditing(false);
    flushSave();
  }, [flushSave]);

  useEffect(() => {
    if (titleEditing) titleRef.current?.select();
  }, [titleEditing]);

  const onHoverChange = data.onHoverChange;
  const hoverProps = onHoverChange
    ? {
      onMouseEnter: () => onHoverChange(cardId, true),
      onMouseLeave: () => onHoverChange(cardId, false),
    }
    : {};

  // 露出=dot：整张卡收成一个圆点，hover 出标题，点一下回到 full（槽位的 reveal 随之写回）
  if (reveal === 'dot') {
    return (
      <div
        ref={rootRef}
        className="writing-card-dot"
        style={{ width: WRITING_CARD_DOT_SIZE, height: WRITING_CARD_DOT_SIZE }}
        data-testid="writing-card-dot"
        onClick={() => data.onRequestReveal?.(cardId, 'full')}
        {...hoverProps}
      >
        <span className="writing-card-dot-label">{title || '未命名卡片'}</span>
      </div>
    );
  }

  const collapsed = reveal === 'title';

  return (
    <div
      ref={rootRef}
      className={`writing-card group${editing ? ' writing-card-editing' : ''}${collapsed ? ' writing-card-collapsed' : ''}`}
      style={{ width: WRITING_CARD_WIDTH, height: collapsed ? WRITING_CARD_TITLE_HEIGHT : WRITING_CARD_HEIGHT }}
      data-testid="writing-card"
      {...hoverProps}
    >
      {/* 卡头：始终可拖动整张卡（不加 nodrag）。标题双击进编辑，与画布现有 EditableText 手感一致。
          露出=title 时点卡头的空白处（标题与删除之外）= 把卡展回 full。 */}
      <div
        className="writing-card-head"
        onClick={e => {
          if (!collapsed) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('.writing-card-title, .writing-card-title-input, .writing-card-delete')) return;
          data.onRequestReveal?.(cardId, 'full');
        }}
      >
        {titleEditing ? (
          <input
            ref={titleRef}
            className="writing-card-title-input nodrag nowheel"
            value={title}
            placeholder="未命名卡片"
            onChange={e => setTitle(e.target.value)}
            onBlur={handleTitleCommit}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter') handleTitleCommit();
              if (e.key === 'Escape') { setTitle(initial?.title ?? ''); setTitleEditing(false); }
            }}
            onPointerDown={e => e.stopPropagation()}
          />
        ) : (
          <div
            className="writing-card-title"
            onDoubleClick={() => setTitleEditing(true)}
            title="双击改标题"
          >
            {title || <span className="writing-card-title-empty">未命名卡片</span>}
          </div>
        )}
        {data.onRequestDelete && (
          <button
            type="button"
            className="writing-card-delete nodrag"
            title="删除这张卡片"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); data.onRequestDelete?.(cardId); }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* 内容区：编辑态才给 nowheel（滚轮滚卡内）+ nodrag（按住是选文字，不是拖卡）。
          露出=title 时整块不渲——卡只剩 48px 的卡头，正文没有地方放。 */}
      {!collapsed && (
        <div
          ref={bodyRef}
          className={`writing-card-body${editing ? ' nowheel nodrag writing-card-body-editing' : ''}`}
          onClick={() => { if (!editing) setEditing(true); }}
        >
          <EditorContent editor={editor} />
        </div>
      )}

      {/* 底部渐隐：只是「下面还有」的暗示，不接指针事件（否则挡住最后一行的点击） */}
      {overflowing && !collapsed && <div className="writing-card-fade" />}

      {slash && (
        <SlashMenu items={slash.items} index={slash.index} rect={slash.rect} onPick={handlePickSlashItem} />
      )}

      {/* 组件方块的数据表单：插入前填一次，事后还能改（弹窗期间卡片不退编辑态，见上方 compFormRef） */}
      <ComponentDataForm
        request={compForm}
        onClose={() => { openCompForm(null); editor?.commands.focus(); }}
      />
    </div>
  );
}

export const WritingCardNodeComp = memo(WritingCardNodeInner, (a, b) => a.id === b.id && a.data === b.data);
