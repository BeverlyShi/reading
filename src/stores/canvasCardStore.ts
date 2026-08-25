/**
 * canvasCardStore.ts — 画布写作卡片（画布交互重构 · 批 1）的内存层
 *
 * 刻意不并入 canvasStore：卡片是这轮重构里新起的一条线，和簇/岛/节点那套（loadScope 一次
 * 拉四张表、互相牵动的落位与合并）没有共享状态；单独一个 store 意味着将来整体重构时，
 * 这条线可以整体搬走或整体删掉，不必在几千行的 canvasStore 里做外科手术。
 *
 * 落库委托 services/canvas/cardDocs，本层只管两件事：内存那份即时更新（打字要跟手），
 * 以及 loadedScopeKey 防串场（切主题 / 切书时旧范围的卡片不能留在画布上）。
 */
import { create } from 'zustand';
import {
  createCardDoc, deleteCardDoc, listCardDocs, restoreCardDoc, updateCardDocCollapsed,
  updateCardDocContent, updateCardDocPosition, type CardDoc,
} from '@/services/canvas/cardDocs';
import { scopeKey, type CanvasScope } from '@/services/canvasService';

/**
 * 引用弹出态：从某张卡（sourceCardId）里点开一张收起卡（cardId），在源卡左 / 右侧临时长出一张
 * 完整卡片。同一时刻只有一张——弹出卡里再点引用是「换一张」，被换掉的那张压进 stack 供「← 返回」。
 */
export interface RefPopupState {
  cardId: string;
  sourceCardId: string;
  side: 'right' | 'left';
  /** 返回栈：从旧到新，栈顶是上一张弹出卡 */
  stack: string[];
}

interface CanvasCardStore {
  cards: CardDoc[];
  /** 当前内存里这批卡属于哪个范围（scopeKey）；null = 还没加载过 */
  loadedScopeKey: string | null;
  /**
   * 刚新建、需挂载即进编辑态的卡片 id（一次性信号，被卡片消费后自行清空）。
   * 双击空白建卡的语义是「就地开始写」，不该让用户再点一下卡面。
   */
  pendingEditCardId: string | null;
  /** 当前从引用点开的弹出卡；null = 没开 */
  refPopup: RefPopupState | null;
  /**
   * 要闪一下高亮的卡片 id（一次性信号）：点引用时目标卡本来就在画布上，视口平移过去之后
   * 得让用户认出「就是这张」。卡片自己读到匹配就挂一下动画类，到点再清回 null。
   */
  flashCardId: string | null;
  loadCards: (scope: CanvasScope) => Promise<void>;
  addCardAt: (scope: CanvasScope, x: number, y: number, opts?: { collapsed?: boolean }) => Promise<CardDoc>;
  saveCardContent: (id: string, title: string, docJson: string) => Promise<void>;
  moveCard: (id: string, x: number, y: number) => Promise<void>;
  setCardCollapsed: (id: string, collapsed: boolean, pos?: { x: number; y: number }) => Promise<void>;
  removeCard: (id: string) => Promise<void>;
  /** 撤销删除：把整份文档按原 id 放回内存与库里（见 services/canvas/batchDelete） */
  restoreCards: (cards: CardDoc[]) => Promise<void>;
  /** 开一张弹出卡；对着已经开着的同一张卡再点 = 关掉（同一引用文字的 toggle） */
  openRefPopup: (input: { cardId: string; sourceCardId: string; side: 'right' | 'left' }) => void;
  /** 弹出卡里点了另一个引用：当前这张压栈，原地换成新的一张 */
  replaceRefPopup: (cardId: string) => void;
  /** 「← 返回」：出栈回到上一张；栈空则关闭 */
  popRefPopup: () => void;
  closeRefPopup: () => void;
  setFlashCardId: (id: string | null) => void;
  consumePendingEdit: () => void;
  reset: () => void;
}

/** 加载序号：只有最后一次发起的 loadCards 能写回结果（见下方注释） */
let loadSeq = 0;

export const useCanvasCardStore = create<CanvasCardStore>((set, get) => ({
  cards: [],
  loadedScopeKey: null,
  pendingEditCardId: null,
  refPopup: null,
  flashCardId: null,

  loadCards: async (scope) => {
    const key = scopeKey(scope);
    const seq = ++loadSeq;
    const cards = await listCardDocs(scope);
    // 防止并发切换（切书 / 切主题）时旧数据盖住新范围：只有最后一次发起的加载才允许写入。
    // 比 scopeKey 更严——同一范围连发两次也只认后一次的结果。
    if (seq !== loadSeq) return;
    set({ cards, loadedScopeKey: key, pendingEditCardId: null, refPopup: null, flashCardId: null });
  },

  addCardAt: async (scope, x, y, opts) => {
    const card = await createCardDoc({ scope, x, y, collapsed: opts?.collapsed });
    set(s => ({ cards: [...s.cards, card], pendingEditCardId: card.id }));
    return card;
  },

  saveCardContent: async (id, title, docJson) => {
    const now = Date.now();
    set(s => ({
      cards: s.cards.map(c => (c.id === id ? { ...c, title, docJson, updatedAt: now } : c)),
    }));
    await updateCardDocContent(id, title, docJson);
  },

  moveCard: async (id, x, y) => {
    set(s => ({ cards: s.cards.map(c => (c.id === id ? { ...c, x, y } : c)) }));
    await updateCardDocPosition(id, x, y);
  },

  setCardCollapsed: async (id, collapsed, pos) => {
    set(s => ({
      cards: s.cards.map(c => (c.id === id
        ? { ...c, collapsed, ...(pos ? { x: pos.x, y: pos.y } : {}) }
        : c)),
    }));
    await updateCardDocCollapsed(id, collapsed, pos);
  },

  removeCard: async (id) => {
    set(s => ({
      cards: s.cards.filter(c => c.id !== id),
      pendingEditCardId: s.pendingEditCardId === id ? null : s.pendingEditCardId,
      // 弹出卡本身、它的源卡、或返回栈里任何一张被删了，这条弹出链就不成立了，整个关掉
      refPopup: s.refPopup
        && (s.refPopup.cardId === id || s.refPopup.sourceCardId === id || s.refPopup.stack.includes(id))
        ? null
        : s.refPopup,
    }));
    await deleteCardDoc(id);
  },

  restoreCards: async (cards) => {
    const known = new Set(get().cards.map(c => c.id));
    const back = cards.filter(c => !known.has(c.id));
    if (back.length === 0) return;
    // 按 createdAt 排回原位：内存这份的次序对齐库里的 ORDER BY created_at
    set(s => ({ cards: [...s.cards, ...back].sort((a, b) => a.createdAt - b.createdAt) }));
    for (const card of back) await restoreCardDoc(card);
  },

  openRefPopup: ({ cardId, sourceCardId, side }) => {
    const open = get().refPopup;
    if (open && open.cardId === cardId) {
      set({ refPopup: null });
      return;
    }
    // 换一条引用链（从别的卡点开）：返回栈不跨链保留
    set({ refPopup: { cardId, sourceCardId, side, stack: [] } });
  },

  replaceRefPopup: (cardId) => {
    const open = get().refPopup;
    if (!open || open.cardId === cardId) return;
    set({ refPopup: { ...open, cardId, stack: [...open.stack, open.cardId] } });
  },

  popRefPopup: () => {
    const open = get().refPopup;
    if (!open) return;
    const prev = open.stack[open.stack.length - 1];
    if (prev == null) {
      set({ refPopup: null });
      return;
    }
    set({ refPopup: { ...open, cardId: prev, stack: open.stack.slice(0, -1) } });
  },

  closeRefPopup: () => {
    if (get().refPopup == null) return;
    set({ refPopup: null });
  },

  setFlashCardId: (id) => {
    if (get().flashCardId === id) return;
    set({ flashCardId: id });
  },

  consumePendingEdit: () => {
    if (get().pendingEditCardId == null) return;
    set({ pendingEditCardId: null });
  },

  reset: () => set({
    cards: [], loadedScopeKey: null, pendingEditCardId: null, refPopup: null, flashCardId: null,
  }),
}));
