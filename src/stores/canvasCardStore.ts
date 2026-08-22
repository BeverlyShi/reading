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
  createCardDoc, deleteCardDoc, listCardDocs, updateCardDocContent, updateCardDocPosition,
  type CardDoc,
} from '@/services/canvas/cardDocs';
import { scopeKey, type CanvasScope } from '@/services/canvasService';

interface CanvasCardStore {
  cards: CardDoc[];
  /** 当前内存里这批卡属于哪个范围（scopeKey）；null = 还没加载过 */
  loadedScopeKey: string | null;
  /**
   * 刚新建、需挂载即进编辑态的卡片 id（一次性信号，被卡片消费后自行清空）。
   * 双击空白建卡的语义是「就地开始写」，不该让用户再点一下卡面。
   */
  pendingEditCardId: string | null;
  loadCards: (scope: CanvasScope) => Promise<void>;
  addCardAt: (scope: CanvasScope, x: number, y: number) => Promise<CardDoc>;
  saveCardContent: (id: string, title: string, docJson: string) => Promise<void>;
  moveCard: (id: string, x: number, y: number) => Promise<void>;
  removeCard: (id: string) => Promise<void>;
  consumePendingEdit: () => void;
  reset: () => void;
}

/** 加载序号：只有最后一次发起的 loadCards 能写回结果（见下方注释） */
let loadSeq = 0;

export const useCanvasCardStore = create<CanvasCardStore>((set, get) => ({
  cards: [],
  loadedScopeKey: null,
  pendingEditCardId: null,

  loadCards: async (scope) => {
    const key = scopeKey(scope);
    const seq = ++loadSeq;
    const cards = await listCardDocs(scope);
    // 防止并发切换（切书 / 切主题）时旧数据盖住新范围：只有最后一次发起的加载才允许写入。
    // 比 scopeKey 更严——同一范围连发两次也只认后一次的结果。
    if (seq !== loadSeq) return;
    set({ cards, loadedScopeKey: key, pendingEditCardId: null });
  },

  addCardAt: async (scope, x, y) => {
    const card = await createCardDoc({ scope, x, y });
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

  removeCard: async (id) => {
    set(s => ({
      cards: s.cards.filter(c => c.id !== id),
      pendingEditCardId: s.pendingEditCardId === id ? null : s.pendingEditCardId,
    }));
    await deleteCardDoc(id);
  },

  consumePendingEdit: () => {
    if (get().pendingEditCardId == null) return;
    set({ pendingEditCardId: null });
  },

  reset: () => set({ cards: [], loadedScopeKey: null, pendingEditCardId: null }),
}));
