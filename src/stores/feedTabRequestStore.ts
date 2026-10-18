/**
 * feedTabRequestStore — 「在订阅 › 动态 的标签栏里打开这条原文」的请求（信息速递 · 批 2）。
 *
 * 出处角标 `[[feed:<id>]]` 可能在任何编辑器里被点（速递本身、复制过去的主题总结），条目视图点一行也走它。
 * 发请求的一方不知道订阅页在不在屏上：App 盯着它，不在订阅页就切过去、视图换成「动态」；
 * 订阅页的速递工作区（DigestWorkspace）挂着时消费它，开标签后清掉。seq 让同一条连点两次也算两次。
 * listSeq：侧栏点「全部条目」或分类时加一，条目工作区（FeedItemsWorkspace）据此切回列表（开着的原文标签留着）。
 * digest：「打开某一天的速递」（助手写完速递的页面卡片、别处点到 digests/<日期>.md）：App 切到订阅 › 每日速递，
 * 速递工作区开那一天的标签后清掉。
 */

import { create } from 'zustand';

export interface FeedTabRequest {
  itemId: string;
  /** ⌘ 点：后台开，不切过去 */
  background: boolean;
  seq: number;
}

export interface DigestTabRequest {
  /** YYYY-MM-DD */
  date: string;
  seq: number;
}

interface FeedTabRequestState {
  request: FeedTabRequest | null;
  digest: DigestTabRequest | null;
  listSeq: number;
  showList: () => void;
  open: (itemId: string, opts?: { background?: boolean }) => void;
  /** 消费完清掉；只清自己看到的那一单，免得把刚来的新请求一起抹掉 */
  clear: (seq: number) => void;
  openDigest: (date: string) => void;
  clearDigest: (seq: number) => void;
}

let seq = 0;

export const useFeedTabRequestStore = create<FeedTabRequestState>((set, get) => ({
  request: null,
  digest: null,
  listSeq: 0,
  showList: () => set(state => ({ listSeq: state.listSeq + 1 })),
  open: (itemId, opts) => set({ request: { itemId, background: !!opts?.background, seq: ++seq } }),
  clear: done => { if (get().request?.seq === done) set({ request: null }); },
  openDigest: date => set({ digest: { date, seq: ++seq } }),
  clearDigest: done => { if (get().digest?.seq === done) set({ digest: null }); },
}));

const DIGEST_FILE_RE = /^digests\/(\d{4}-\d{2}-\d{2})\.md$/;

/** wiki 根下的速递文件 digests/<日期>.md → 日期；别的路径返回 null */
export function digestDateOfRel(rel: string): string | null {
  return DIGEST_FILE_RE.exec(rel)?.[1] ?? null;
}

/** 出处角标与条目列表的统一入口 */
export function openFeedItemTab(itemId: string, opts?: { background?: boolean }): void {
  useFeedTabRequestStore.getState().open(itemId, opts);
}

/** 打开某一天的速递：切到订阅 › 每日速递，开成那一天的标签 */
export function openDigestDateTab(date: string): void {
  useFeedTabRequestStore.getState().openDigest(date);
}

/** 侧栏点「全部条目」或分类：条目工作区回到列表 */
export function showFeedList(): void {
  useFeedTabRequestStore.getState().showList();
}
