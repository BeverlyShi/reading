/**
 * openBookRequestStore — 「打开这份资料」的请求，给不在页面树里的发起方用（全局 toast 的「打开 / 查看」）。
 *
 * 发起方只记下 bookId；App 看到请求就走它统一的打开入口（归了主题的落进那个主题的标签，未归类的进阅读壳），处理完清掉。
 * seq 让连着两次打开同一份资料也能各算一次。
 */

import { create } from 'zustand';

interface OpenBookRequestState {
  request: { bookId: string; seq: number } | null;
  open: (bookId: string) => void;
  clear: () => void;
}

let seq = 0;

export const useOpenBookRequestStore = create<OpenBookRequestState>(set => ({
  request: null,
  open: bookId => set({ request: { bookId, seq: ++seq } }),
  clear: () => set({ request: null }),
}));
