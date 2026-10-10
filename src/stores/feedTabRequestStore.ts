/**
 * feedTabRequestStore — 「在订阅 › 动态 的标签栏里打开这条原文」的请求（信息速递 · 批 2）。
 *
 * 出处角标 `[[feed:<id>]]` 可能在任何编辑器里被点（速递本身、复制过去的主题总结），条目视图点一行也走它。
 * 发请求的一方不知道订阅页在不在屏上：App 盯着它，不在订阅页就切过去、视图换成「动态」；
 * 订阅页的速递工作区（DigestWorkspace）挂着时消费它，开标签后清掉。seq 让同一条连点两次也算两次。
 */

import { create } from 'zustand';

export interface FeedTabRequest {
  itemId: string;
  /** ⌘ 点：后台开，不切过去 */
  background: boolean;
  seq: number;
}

interface FeedTabRequestState {
  request: FeedTabRequest | null;
  open: (itemId: string, opts?: { background?: boolean }) => void;
  /** 消费完清掉；只清自己看到的那一单，免得把刚来的新请求一起抹掉 */
  clear: (seq: number) => void;
}

let seq = 0;

export const useFeedTabRequestStore = create<FeedTabRequestState>((set, get) => ({
  request: null,
  open: (itemId, opts) => set({ request: { itemId, background: !!opts?.background, seq: ++seq } }),
  clear: done => { if (get().request?.seq === done) set({ request: null }); },
}));

/** 出处角标与条目列表的统一入口 */
export function openFeedItemTab(itemId: string, opts?: { background?: boolean }): void {
  useFeedTabRequestStore.getState().open(itemId, opts);
}
