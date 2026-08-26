/**
 * WritingCardNode.tsx — 画布写作卡片（画布交互重构 · 批 1）
 *
 * 卡片 = 一个子主题一张卡，固定 380×460，内部是 Notion 式文档流（TipTap），内容超高向内滚。
 * 2026-08-23 起它是画布上唯一的内容载体（老的岛 / 簇 / 结论卡系统已整体退役）。
 *
 * 两态是这张卡的核心机制，全部围绕「滚轮归谁」与「拖动归谁」两个手势冲突：
 *   静止态：editable=false、内容区 overflow:hidden、不加 nowheel → 滚轮归画布缩放；
 *   编辑态：editable=true、overflow-y:auto、内容区加 nowheel + nodrag → 滚轮滚卡内、
 *           按住拖是选文字。
 * 拖动从批 4 起只认卡头（节点的 dragHandle 由画布层指到 .writing-card-head）：正文两态下
 * 都能直接划选文字，划完弹「关联卡片」；单击（位移 < 4px 且没划出选区）才进编辑态。
 * 进出：点正文进编辑，点卡外（含画布空白）出编辑并立刻存一次。
 */
import {
  memo, useCallback, useEffect, useRef, useState,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import { ArrowLeft, PanelRightClose, Pin, Trash2, X } from 'lucide-react';
import type { JsonObject } from '@reading/core/presentation';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useComponentLibraryStore } from '@/stores/componentLibraryStore';
import type { Reveal } from '@/services/canvas/templateEngine';
import { CARD_REF_MARK } from '@/services/canvas/cardRefs';
import { defaultsOf, type CanvasComponent } from '@/services/canvasService';
import { collectMediaIds, gcCardMedia } from '@/services/canvas/cardMedia';
import { SlashMenu, createSlashMenuExtension, type SlashItem, type SlashMenuHandlers, type SlashMenuState } from './SlashMenu';
import { COMP_BLOCK_NAME, createCompBlockExtension, type CompBlockHost } from './CompBlockNode';
import { createMediaBlockExtension } from './MediaBlockNode';
import { ComponentDataForm, type ComponentDataFormRequest } from './ComponentDataForm';
import { CardRefMark, cardRefRangeAt } from './CardRefMark';
import { SourceRefMark } from './SourceRefMark';
import { CardRefHoverTip, type CardRefTipState } from './CardRefHoverTip';
import { CardRefPicker, type CardRefPickRequest } from './CardRefPicker';
import { PresentationBlockMetadata } from './presentationBlockExtension';
import { PresentationLockMenu } from './PresentationLockMenu';

export const WRITING_CARD_WIDTH = 380;
export const WRITING_CARD_HEIGHT = 460;
/** 露出=title 时只剩卡头；=dot 时收成一个圆点（与引擎的 CARD_METRICS 同口径） */
export const WRITING_CARD_TITLE_HEIGHT = 48;
export const WRITING_CARD_DOT_SIZE = 24;
/** 打字防抖落库间隔：够长到不把 SQLite 打满，够短到切走前多半已经存过 */
const SAVE_DEBOUNCE_MS = 800;
/** 新建关联卡片时拿选中文字当标题，超过这个长度就截断（卡头一行放不下更多） */
const REF_TITLE_MAX = 40;
/** 平移到目标卡之后的高亮时长，与 canvas.css 的 writing-card-flash 动画对齐 */
const FLASH_MS = 1200;
/** 悬停引用文字多久出浮条 / 挪开多久收浮条（收得慢一点，够指针从文字走到按钮上） */
const REF_TIP_SHOW_MS = 300;
const REF_TIP_HIDE_MS = 200;
/** 按下到松手的位移在这个数以内才算「单击正文」（超了就是在划选文字，不进编辑态） */
const CLICK_SLOP = 4;

export interface WritingCardNodeData {
  cardId: string;
  /** 卡头 hover 出的删除入口（点了就删，不弹窗；撤销由画布层的删除栈兜底） */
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
  /**
   * 点了正文里的一处卡片引用（卡片引用与关联卡 · 批 2）：卡片只负责认出「点的是引用」并把
   * 两端的 id 报上去，是弹出还是平移过去由画布层裁决（批 3）。悬空引用不会走到这里。
   */
  onRefClick?: (targetCardId: string, sourceCardId: string) => void;
  /**
   * 这张卡此刻是从引用弹出来的临时卡（批 3）：卡头换成「← 返回 / 钉到画布 / 关闭」三件套、
   * 不给拖也不给删。没这个字段就是画布上一张正经卡片。
   */
  popup?: {
    side: 'right' | 'left';
    canBack: boolean;
    onBack: () => void;
    onPin: () => void;
    onClose: () => void;
  };
  /** 有别的卡引用这张卡（画布层按反向索引算），才给「收起」入口——没有入引用收起就找不回来了 */
  collapsible?: boolean;
  onRequestCollapse?: (cardId: string) => void;
  /**
   * 悬停浮条上点了「取消关联」（批 4）：卡片这边已经把 mark 去掉并存过盘，画布层据此决定
   * 目标卡要不要放回画布（它是收起卡且这是最后一条入引用时）。
   */
  onUnlinkRef?: (targetCardId: string, sourceCardId: string) => void;
  /**
   * 刚从编辑态退出并存过盘（批 3）：孤儿卡的判定要等这一刻——引用是打字打出来的，
   * 打到一半就弹窗会把输入打断。
   */
  onAfterEditExit?: (cardId: string) => void;
  /** 旧画布数据兼容字段；生成卡现已允许用户编辑，不再用它拦截正文或标题。 */
  readOnly?: boolean;
  /**
   * 此刻这批样式预设覆盖的签名（画布资产 V2.1 · 批 3）：所在区域的覆盖值写在节点的 style 上
   * （RF 的节点 DOM 平铺，卡片继承不到区域节点），这个字段只给画布层判断节点要不要重建。
   */
  styleSignature?: string;
  presentationLocks?: { layout?: boolean; presentation?: boolean };
  onPresentationLockChange?: (
    cardId: string,
    aspect: import('@/services/presentation/locks').PresentationLockAspect,
    expected: boolean,
    locked: boolean,
  ) => void | Promise<void>;
  /**
   * 点了正文里的一处材料出处（`sourceRef` mark）：卡片只认出「点的是出处」并把 chunk 报上去，
   * 打开哪本书、跳到哪一句由画布层裁决（chunk 失效时提示，不跳）。
   */
  onSourceRefClick?: (chunkId: string) => void;
  [key: string]: unknown;
}

/**
 * 两个藏起来的连接点：RF 没有 handle 就不渲染边，而引用连线的端点其实是按两张卡的矩形
 * 现算的（见 RefEdge），handle 摆哪儿都不影响画面——所以缩成 1px、全透明、不接指针。
 */
const HIDDEN_HANDLE_STYLE = {
  opacity: 0,
  width: 1,
  height: 1,
  minWidth: 0,
  minHeight: 0,
  border: 0,
  left: '50%',
  top: '50%',
  pointerEvents: 'none' as const,
};

function RefHandles() {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} style={HIDDEN_HANDLE_STYLE} />
      <Handle type="source" position={Position.Right} isConnectable={false} style={HIDDEN_HANDLE_STYLE} />
    </>
  );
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
  const flashCardId = useCanvasCardStore(s => s.flashCardId);

  // 初始内容只在挂载时读一次：之后事实源是编辑器自己。跟着 store 走会在每次防抖落库后
  // 把内容再灌回编辑器，光标当场跳回开头。
  const [initial] = useState(() => useCanvasCardStore.getState().cards.find(c => c.id === cardId));
  const [title, setTitle] = useState(initial?.title ?? '');
  const [editing, setEditing] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  // 内容超出卡高 → 底部出渐隐，暗示「下面还有」
  const [overflowing, setOverflowing] = useState(false);
  // 点引用平移过来之后闪一下：一次性信号，读到即消费（同 pendingEditCardId 的口径）
  const [flashing, setFlashing] = useState(false);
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

  // 弹窗守卫：组件数据表单 / 关联卡片选卡器都是 Dialog（portal 到编辑器之外），点它们就是
  // 「点卡外」。任一开着期间都不许退编辑态——否则填 / 挑到一半编辑器就被收走，插入与 mark
  // 都落不回原来的位置。用 ref 而不是 state：pointerdown 监听读的必须是此刻的值。
  const modalOpenRef = useRef({ compForm: false, refPicker: false });
  const anyModalOpen = () => modalOpenRef.current.compForm || modalOpenRef.current.refPicker;

  // 组件方块（批 2）：方块里的「编辑数据」要弹表单，而表单是 Dialog，活在编辑器之外，
  // 所以方块经 hostRef 把请求交回卡片。
  const compHostRef = useRef<CompBlockHost | null>(null);
  const compBlockExtRef = useRef(createCompBlockExtension(compHostRef));
  // 媒体方块：去重范围是「单张卡」，cardId 在建扩展时就钉死（编辑器只创建一次）
  const mediaBlockExtRef = useRef(createMediaBlockExtension({ cardId }));
  const [compForm, setCompForm] = useState<ComponentDataFormRequest | null>(null);
  const openCompForm = useCallback((req: ComponentDataFormRequest | null) => {
    modalOpenRef.current.compForm = req !== null;
    setCompForm(req);
  }, []);

  // 关联卡片选卡器 + 选区工具条（卡片引用 · 批 2）
  const [refPicker, setRefPicker] = useState<CardRefPickRequest | null>(null);
  const openRefPicker = useCallback((req: CardRefPickRequest | null) => {
    modalOpenRef.current.refPicker = req !== null;
    setRefPicker(req);
  }, []);
  // 选区工具条：两态通用，位置与文档范围都在这里（范围当场记下——选卡器一开选区就没了）
  const [refToolbar, setRefToolbar] = useState<{ left: number; top: number; from: number; to: number } | null>(null);
  // 悬停浮条（批 4）：显示的是哪一处引用由 tipSpanRef 记着，取消关联要靠它定位到文档位置
  const [refTip, setRefTip] = useState<CardRefTipState | null>(null);
  const tipSpanRef = useRef<HTMLElement | null>(null);
  const tipShowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 正文上一次按下的屏幕坐标：松手时位移超过 CLICK_SLOP 就是划选，不进编辑态
  const pressPointRef = useRef<{ x: number; y: number } | null>(null);

  // 组件库是全局的、加载一次就够（store 内部合并在途请求），卡片挂载时顺手要一次：
  // / 菜单读的是内存那份，没加载过就只能显示空态。
  useEffect(() => { void useComponentLibraryStore.getState().loadComponents(); }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        // 只留两级标题：卡片是子主题里的一篇短文，三级以上的层级在这个尺寸里没有意义
        heading: { levels: [2, 3] },
      }),
      PresentationBlockMetadata,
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
      CardRefMark,
      SourceRefMark,
    ],
    content: parseDoc(initial?.docJson ?? ''),
    editable: false,
    // 静止态点一下就进编辑：这一层由外层容器的 onClick 管，编辑器自身不抢焦点
    editorProps: { attributes: { class: 'writing-card-prose' } },
  });

  const onAfterEditExit = data.onAfterEditExit;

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

  /**
   * 悬空引用（指向已被删掉的卡）退回普通文字：只改 DOM 上的一个类，**不改写文档**——
   * 卡有可能是误删后又找回来的，把 mark 抹掉就再也回不来了。
   */
  const markDanglingRefs = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const alive = new Set(useCanvasCardStore.getState().cards.map(c => c.id));
    el.querySelectorAll<HTMLElement>('[data-card-ref]').forEach(span => {
      const id = span.getAttribute('data-card-ref');
      span.classList.toggle('card-ref-dangling', !id || !alive.has(id));
    });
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
    const onUpdate = () => { scheduleSave(); measureOverflow(); markDanglingRefs(); };
    editor.on('update', onUpdate);
    measureOverflow();
    markDanglingRefs();
    return () => { editor.off('update', onUpdate); };
  }, [editor, scheduleSave, measureOverflow, markDanglingRefs]);

  // 别处删了卡：只订阅张数（订阅整个 cards 数组会让每次打字落库都重渲染这张卡），
  // 张数一变就重扫一遍——被指向的卡刚被删掉，引用要当场退成普通文字。
  const cardCount = useCanvasCardStore(s => s.cards.length);
  useEffect(() => { markDanglingRefs(); }, [cardCount, markDanglingRefs]);

  // 卸载时只撤掉没到点的那次防抖，**不在这里补存**：useEffect 的 cleanup 顺序不保证，
  // useEditor 自己的销毁可能先跑，这时候读 editor.getJSON() 拿到的是一具空壳。存盘的责任
  // 因此前移到会导致卸载的那几条路径上（弹出卡的返回 / 钉住 / 关闭、点引用换卡），它们在
  // 调回调之前先 flushSave 一次。
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (tipShowTimerRef.current) clearTimeout(tipShowTimerRef.current);
    if (tipHideTimerRef.current) clearTimeout(tipHideTimerRef.current);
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

  // 视口平移到这张卡之后闪一下描边：信号当场消费掉，动画时长由本地计时器管
  useEffect(() => {
    if (flashCardId !== cardId) return;
    useCanvasCardStore.getState().setFlashCardId(null);
    setFlashing(true);
    const timer = setTimeout(() => setFlashing(false), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashCardId, cardId]);

  // 点卡外（画布空白 / 别的卡）退出编辑态并立刻存一次。用 pointerdown 捕获阶段：
  // 画布的 pane click 会先被 React Flow 拿去平移，等到 click 冒泡回来已经晚了一拍。
  useEffect(() => {
    if (!editing && !titleEditing) return;
    const onDown = (e: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      // 弹窗开着时一律不退（见 modalOpenRef）
      if (anyModalOpen()) return;
      const target = e.target as HTMLElement | null;
      // / 菜单与选区工具条都 portal 在 body 上，点它们算「还在卡里」
      if (target && (root.contains(target)
        || target.closest('[data-slash-index], [data-card-ref-toolbar], [data-card-ref-tip]'))) return;
      const wasEditing = editing;
      setEditing(false);
      setTitleEditing(false);
      flushSave();
      // 存过盘才报：画布层要拿这一刻的文档去判「有没有卡片成了孤儿」
      if (wasEditing) onAfterEditExit?.(cardId);
    };
    document.addEventListener('pointerdown', onDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onDown, { capture: true });
  }, [editing, titleEditing, flushSave, onAfterEditExit, cardId]);

  /** 把组件插进文档：body / height / fields 全文进 attrs = 插入即快照（见 CompBlockNode）。 */
  const insertCompBlock = useCallback((pos: number, comp: CanvasComponent, data: JsonObject) => {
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

  // ── 卡片引用（卡片引用与关联卡 · 批 2 / 批 4）────────────────────────────────
  const onRefClick = data.onRefClick;
  const onUnlinkRef = data.onUnlinkRef;
  const onSourceRefClick = data.onSourceRefClick;

  /**
   * 内容区点击：点的是一处引用就打开目标卡。引用即链接——静止态点它是打开（**不进编辑态**），
   * 编辑态点它同样是打开。悬空引用（目标卡已被删）此刻长得就是普通文字，当普通文字处理。
   * 材料出处（sourceRef）同样在这里认出来，交画布层跳回原书那一处。
   * 「点正文进编辑」不在这里：划选完松手也会冒一次 click，得按位移与选区判（见下方 pointerup）。
   */
  const handleBodyClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const sourceEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-source-ref]');
    if (sourceEl) {
      const chunkId = sourceEl.getAttribute('data-source-ref');
      if (chunkId) {
        e.stopPropagation();
        onSourceRefClick?.(chunkId);
        return;
      }
    }
    const refEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-card-ref]');
    if (!refEl || refEl.classList.contains('card-ref-dangling')) return;
    e.stopPropagation();
    const targetId = refEl.getAttribute('data-card-ref');
    if (!targetId || !useCanvasCardStore.getState().cards.some(c => c.id === targetId)) return;
    // 这一下可能把本卡整个换掉（弹出卡里点引用 = 原地换一张），先把防抖里那口气存了
    flushSave();
    onRefClick?.(targetId, cardId);
  }, [cardId, onRefClick, onSourceRefClick, flushSave]);

  const handleBodyPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    pressPointRef.current = { x: e.clientX, y: e.clientY };
  }, []);

  /**
   * 单击正文才进编辑（批 4）：卡片从这一批起只有卡头能拖，正文两态下都能划选文字——
   * 松手时位移超过 CLICK_SLOP 或手上还留着一段选区，就是在选字，不该把编辑态一并打开
   * （进编辑会 focus('end')，选区当场没了）。点引用同理不进。
   */
  const handleBodyPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const start = pressPointRef.current;
    pressPointRef.current = null;
    if (editing || !start) return;
    const refEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-card-ref]');
    if (refEl && !refEl.classList.contains('card-ref-dangling')) return;
    if (Math.abs(e.clientX - start.x) > CLICK_SLOP || Math.abs(e.clientY - start.y) > CLICK_SLOP) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    setEditing(true);
  }, [editing]);

  // 悬停浮条的三个计时器动作：出（300ms）、收（200ms）、留住（指针从文字挪进浮条的路上）
  const cancelTipShow = useCallback(() => {
    if (!tipShowTimerRef.current) return;
    clearTimeout(tipShowTimerRef.current);
    tipShowTimerRef.current = null;
  }, []);
  const keepRefTip = useCallback(() => {
    if (!tipHideTimerRef.current) return;
    clearTimeout(tipHideTimerRef.current);
    tipHideTimerRef.current = null;
  }, []);
  const hideRefTip = useCallback(() => {
    cancelTipShow();
    keepRefTip();
    tipSpanRef.current = null;
    setRefTip(null);
  }, [cancelTipShow, keepRefTip]);
  const scheduleHideRefTip = useCallback(() => {
    cancelTipShow();
    if (tipHideTimerRef.current) return;
    tipHideTimerRef.current = setTimeout(() => {
      tipHideTimerRef.current = null;
      tipSpanRef.current = null;
      setRefTip(null);
    }, REF_TIP_HIDE_MS);
  }, [cancelTipShow]);

  /**
   * 指针在正文里挪：停在一处（非悬空）引用上 300ms 就浮出 `[目标卡标题] 打开 取消关联`，
   * 挪到别处排队收。用 pointerover 而不是给每个 span 挂监听——引用是编辑器现渲的 DOM，
   * 挂不上也留不住，只能在容器这一层按 closest 认。
   */
  const handleBodyPointerOver = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const span = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-card-ref]');
    const targetId = span?.getAttribute('data-card-ref') ?? null;
    if (!span || !targetId || span.classList.contains('card-ref-dangling')) {
      cancelTipShow();
      if (tipSpanRef.current) scheduleHideRefTip();
      return;
    }
    if (span === tipSpanRef.current) { keepRefTip(); return; }
    cancelTipShow();
    keepRefTip();
    tipShowTimerRef.current = setTimeout(() => {
      tipShowTimerRef.current = null;
      const target = useCanvasCardStore.getState().cards.find(c => c.id === targetId);
      if (!target) return;
      const rect = span.getBoundingClientRect();
      tipSpanRef.current = span;
      setRefTip({ targetCardId: targetId, title: target.title, left: Math.max(8, rect.left), top: rect.top });
    }, REF_TIP_SHOW_MS);
  }, [cancelTipShow, keepRefTip, scheduleHideRefTip]);

  const handleTipOpen = useCallback(() => {
    const tip = refTip;
    hideRefTip();
    if (!tip) return;
    flushSave();
    onRefClick?.(tip.targetCardId, cardId);
  }, [refTip, hideRefTip, flushSave, onRefClick, cardId]);

  /**
   * 取消关联：只拆掉手指底下这一处 mark（同一张卡可能在本卡里被引用好几回，范围由
   * cardRefRangeAt 从 posAtDOM 的位置左右扩出来）。**先落库再通知画布层**——画布层要按
   * 「这条引用已经没了」的文档去数目标卡还剩几个入口，早一步喊它还能扫到这条。
   */
  const handleTipUnlink = useCallback(() => {
    const tip = refTip;
    const span = tipSpanRef.current;
    hideRefTip();
    if (!editor || !tip || !span) return;
    let pos: number;
    try {
      pos = editor.view.posAtDOM(span, 0);
    } catch {
      return;
    }
    const range = cardRefRangeAt(editor.state.doc, pos, tip.targetCardId);
    if (!range) return;
    editor.chain().setTextSelection(range).unsetMark(CARD_REF_MARK).run();
    flushSave();
    onUnlinkRef?.(tip.targetCardId, cardId);
  }, [refTip, editor, hideRefTip, flushSave, onUnlinkRef, cardId]);

  /**
   * 选区工具条：两态通用（批 4 起静止态也能直接划选正文）。选区一律从 DOM 上读、再用
   * posAtDOM 换算成文档位置——editable=false 时 ProseMirror 自己那份 selection 不跟着 DOM
   * 走，只信编辑器就永远看不到静止态的划选。位置取选区矩形并 portal 到 body，同 SlashMenu
   * 的理由：浮层不能跟着画布 transform 一起缩。
   */
  const syncRefToolbar = useCallback(() => {
    const body = bodyRef.current;
    if (!editor || !body || reveal !== 'full') { setRefToolbar(null); return; }
    // 方块被整块选中（NodeSelection）不是「选了一段文字」，没有可关联的对象
    if (editor.state.selection instanceof NodeSelection) { setRefToolbar(null); return; }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) { setRefToolbar(null); return; }
    const range = sel.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) { setRefToolbar(null); return; }
    let from: number;
    let to: number;
    try {
      from = editor.view.posAtDOM(range.startContainer, range.startOffset);
      to = editor.view.posAtDOM(range.endContainer, range.endOffset);
    } catch {
      setRefToolbar(null);
      return;
    }
    if (from === to) { setRefToolbar(null); return; }
    const rect = range.getBoundingClientRect();
    setRefToolbar({
      left: Math.max(8, rect.left),
      top: rect.top,
      from: Math.min(from, to),
      to: Math.max(from, to),
    });
  }, [editor, reveal]);

  useEffect(() => {
    if (!editor) return;
    const sync = () => syncRefToolbar();
    // selectionchange 是 document 级的：静止态没有编辑器事件可听，只有它能报到划选
    document.addEventListener('selectionchange', sync);
    editor.on('selectionUpdate', sync);
    return () => {
      document.removeEventListener('selectionchange', sync);
      editor.off('selectionUpdate', sync);
    };
  }, [editor, syncRefToolbar]);

  const closeRefPicker = useCallback(() => {
    openRefPicker(null);
    // 静止态的编辑器 editable=false，focus 不是它该管的事
    if (editing) editor?.commands.focus();
  }, [openRefPicker, editor, editing]);

  /** 「关联卡片」：选区已经在 refToolbar 里记着了（选卡器一开 DOM 选区就没了）。 */
  const handleRefToolbarClick = useCallback(() => {
    if (!editor || !refToolbar) return;
    const { from, to } = refToolbar;
    const selectedText = editor.state.doc.textBetween(from, to, ' ');
    setRefToolbar(null);
    const applyRef = (targetId: string) => {
      // 目标卡状态不变：本来在画布上的仍在画布上（立刻多一根线），收起的仍收起
      const chain = editor.chain();
      if (editing) chain.focus();
      chain.setTextSelection({ from, to }).setMark(CARD_REF_MARK, { cardId: targetId }).run();
      // 连线与反向索引都从 store 里的 docJson 现算，别让它们等那 800ms 的防抖
      flushSave();
    };
    openRefPicker({
      sourceCardId: cardId,
      selectedText,
      onPick: targetId => {
        applyRef(targetId);
        closeRefPicker();
      },
      onCreate: async () => {
        const store = useCanvasCardStore.getState();
        const src = store.cards.find(c => c.id === cardId);
        if (!src) { closeRefPicker(); return; }
        // 新卡默认收起：它是这段文字的注脚，不该一建出来就占画布位置（坐标先随源卡，钉回画布时重写）
        const card = await store.addCardAt(src.scope, src.x, src.y, { collapsed: true });
        await store.saveCardContent(card.id, selectedText.trim().slice(0, REF_TITLE_MAX), '');
        // 源卡自己就是弹出卡时，下一句会把它换走，applyRef 里那次 flushSave 正好兜住
        applyRef(card.id);
        closeRefPicker();
        // addCardAt 已经把 pendingEditCardId 指向新卡：画布层弹出来即是编辑态，接着写
        onRefClick?.(card.id, cardId);
      },
    });
  }, [editor, editing, refToolbar, cardId, openRefPicker, closeRefPicker, onRefClick, flushSave]);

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
        <RefHandles />
      </div>
    );
  }

  const collapsed = reveal === 'title';
  const popup = data.popup;

  // nokey：框选（Shift+拖拽）不从卡片身上起手——那儿的 Shift+拖是「把选区拉长几个字」，归编辑器。
  // 框要从画布空白处开始拉（框住卡片照旧算数，几何判定不看这个类）。
  return (
    <div
      ref={rootRef}
      className={`writing-card group nokey${editing ? ' writing-card-editing' : ''}${collapsed ? ' writing-card-collapsed' : ''}${popup ? ' writing-card-popup nodrag' : ''}${flashing ? ' writing-card-flash' : ''}`}
      style={{ width: WRITING_CARD_WIDTH, height: collapsed ? WRITING_CARD_TITLE_HEIGHT : WRITING_CARD_HEIGHT }}
      data-testid="writing-card"
      {...(popup ? { 'data-card-popup': '' } : {})}
      {...hoverProps}
    >
      {/* 卡头：始终可拖动整张卡（不加 nodrag）。标题双击进编辑，与画布现有 EditableText 手感一致。
          露出=title 时点卡头的空白处（标题与按钮之外）= 把卡展回 full。
          弹出卡例外：它的位置由源卡算出来，拖走了下一次弹出又回到原处，索性不给拖。 */}
      <div
        className={`writing-card-head${popup ? ' nodrag' : ''}`}
        onClick={e => {
          if (!collapsed) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('.writing-card-title, .writing-card-title-input, .writing-card-head-btn')) return;
          data.onRequestReveal?.(cardId, 'full');
        }}
      >
        {popup?.canBack && (
          <button
            type="button"
            className="writing-card-head-btn writing-card-pop-btn nodrag"
            title="返回上一张"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); flushSave(); popup.onBack(); }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
        )}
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
        {popup ? (
          <>
            <button
              type="button"
              className="writing-card-head-btn writing-card-pop-btn nodrag"
              title="钉到画布"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); flushSave(); popup.onPin(); }}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="writing-card-head-btn writing-card-pop-btn nodrag"
              title="关闭"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); flushSave(); popup.onClose(); }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <>
            {data.presentationLocks && data.onPresentationLockChange && (
              <PresentationLockMenu
                {...data.presentationLocks}
                onChange={(aspect, expected, locked) =>
                  data.onPresentationLockChange?.(cardId, aspect, expected, locked)}
              />
            )}
            {data.collapsible && data.onRequestCollapse && (
              <button
                type="button"
                className="writing-card-head-btn nodrag"
                title="收起这张卡片（之后从引用处点开）"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); data.onRequestCollapse?.(cardId); }}
              >
                <PanelRightClose className="h-3.5 w-3.5" />
              </button>
            )}
            {data.onRequestDelete && (
              <button
                type="button"
                className="writing-card-head-btn writing-card-delete nodrag"
                title="删除这张卡片"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); data.onRequestDelete?.(cardId); }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>

      {/* 内容区：编辑态才给 nowheel（滚轮滚卡内）+ nodrag（按住是选文字，不是拖卡）。
          静止态的「不拖卡」由节点的 dragHandle 兜住（只有卡头能起拖，见 CanvasInner）。
          露出=title 时整块不渲——卡只剩 48px 的卡头，正文没有地方放。 */}
      {!collapsed && (
        <div
          ref={bodyRef}
          className={`writing-card-body${editing ? ' nowheel nodrag writing-card-body-editing' : ''}`}
          onClick={handleBodyClick}
          onPointerDown={handleBodyPointerDown}
          onPointerUp={handleBodyPointerUp}
          onPointerOver={handleBodyPointerOver}
          onPointerLeave={scheduleHideRefTip}
        >
          <EditorContent editor={editor} />
        </div>
      )}

      {/* 底部渐隐：只是「下面还有」的暗示，不接指针事件（否则挡住最后一行的点击） */}
      {overflowing && !collapsed && <div className="writing-card-fade" />}

      {slash && (
        <SlashMenu items={slash.items} index={slash.index} rect={slash.rect} onPick={handlePickSlashItem} />
      )}

      {/* 选区工具条：两态下划选正文都弹，只剩「关联卡片」一件事（打开 / 取消关联都挪到了
          悬停浮条上）。portal 到 body 免得跟着画布缩放；mousedown 不能让选区没了，否则
          按钮点了个空。data-card-ref-toolbar 让「点卡外退编辑」放它一马。 */}
      {refToolbar && !collapsed && createPortal(
        <div
          className="card-ref-toolbar"
          data-card-ref-toolbar
          style={{ left: refToolbar.left, top: refToolbar.top }}
          onMouseDown={e => e.preventDefault()}
        >
          <button type="button" className="card-ref-toolbar-btn" onClick={handleRefToolbarClick}>
            关联卡片
          </button>
        </div>,
        document.body,
      )}

      {/* 悬停引用文字出的浮条：看是哪张卡、打开它、或者就地拆掉这条引用（批 4） */}
      {!collapsed && (
        <CardRefHoverTip
          tip={refTip}
          onOpen={handleTipOpen}
          onUnlink={handleTipUnlink}
          onEnter={keepRefTip}
          onLeave={scheduleHideRefTip}
        />
      )}

      {/* 组件方块的数据表单：插入前填一次，事后还能改（弹窗期间卡片不退编辑态，见上方 modalOpenRef） */}
      <ComponentDataForm
        request={compForm}
        onClose={() => { openCompForm(null); editor?.commands.focus(); }}
      />

      {/* 关联卡片选卡器：挑一张已有的卡，或就地新建一张收起的关联卡 */}
      <CardRefPicker request={refPicker} onClose={closeRefPicker} />

      <RefHandles />
    </div>
  );
}

export const WritingCardNodeComp = memo(WritingCardNodeInner, (a, b) => a.id === b.id && a.data === b.data);
