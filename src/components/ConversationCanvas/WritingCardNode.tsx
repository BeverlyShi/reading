/**
 * WritingCardNode.tsx — 画布写作卡片（画布交互重构 · 批 1）
 *
 * 卡片 = 一个子主题一张卡，固定 380×460，内部是 Notion 式文档流（TipTap），内容超高向内滚。
 * 与岛 / 簇 / 结论卡共存：这是新增的一等公民，旧模型一行没动。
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
import { SlashMenu, createSlashMenuExtension, type SlashItem, type SlashMenuHandlers, type SlashMenuState } from './SlashMenu';

export const WRITING_CARD_WIDTH = 380;
export const WRITING_CARD_HEIGHT = 460;
/** 打字防抖落库间隔：够长到不把 SQLite 打满，够短到切走前多半已经存过 */
const SAVE_DEBOUNCE_MS = 800;

export interface WritingCardNodeData {
  cardId: string;
  /** 卡头 hover 出的删除入口（二次确认在画布层，同删簇口径） */
  onRequestDelete?: (cardId: string) => void;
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
    void saveCardContent(cardId, titleValueRef.current, JSON.stringify(editor.getJSON()));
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
      const target = e.target as HTMLElement | null;
      if (target && (root.contains(target) || target.closest('[data-slash-index]'))) return;
      setEditing(false);
      setTitleEditing(false);
      flushSave();
    };
    document.addEventListener('pointerdown', onDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onDown, { capture: true });
  }, [editing, titleEditing, flushSave]);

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
        if (item) cur.command(item);
        return true;
      }
      if (event.key === 'Escape') {
        setSlashState(null);
        return true;
      }
      return false;
    },
  };

  const handlePickSlashItem = useCallback((item: SlashItem) => {
    slashRef.current?.command(item);
  }, []);

  const handleTitleCommit = useCallback(() => {
    setTitleEditing(false);
    flushSave();
  }, [flushSave]);

  useEffect(() => {
    if (titleEditing) titleRef.current?.select();
  }, [titleEditing]);

  return (
    <div
      ref={rootRef}
      className={`writing-card group${editing ? ' writing-card-editing' : ''}`}
      style={{ width: WRITING_CARD_WIDTH, height: WRITING_CARD_HEIGHT }}
      data-testid="writing-card"
    >
      {/* 卡头：始终可拖动整张卡（不加 nodrag）。标题双击进编辑，与画布现有 EditableText 手感一致。 */}
      <div className="writing-card-head">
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

      {/* 内容区：编辑态才给 nowheel（滚轮滚卡内）+ nodrag（按住是选文字，不是拖卡） */}
      <div
        ref={bodyRef}
        className={`writing-card-body${editing ? ' nowheel nodrag writing-card-body-editing' : ''}`}
        onClick={() => { if (!editing) setEditing(true); }}
      >
        <EditorContent editor={editor} />
      </div>

      {/* 底部渐隐：只是「下面还有」的暗示，不接指针事件（否则挡住最后一行的点击） */}
      {overflowing && <div className="writing-card-fade" />}

      {slash && (
        <SlashMenu items={slash.items} index={slash.index} rect={slash.rect} onPick={handlePickSlashItem} />
      )}
    </div>
  );
}

export const WritingCardNodeComp = memo(WritingCardNodeInner, (a, b) => a.id === b.id && a.data === b.data);
