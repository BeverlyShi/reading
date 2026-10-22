/**
 * feedTabRequestStore — 别处请 App 打开订阅原文 / 某一天速递的请求（信息速递 · 批 2；2026-10-22 速递挪进概览后改口径）。
 *
 * request：出处角标 `[[feed:<id>]]` 可能在任何编辑器里被点（速递本身、复制过去的主题总结）。发请求的一方不知道
 * 自己在哪一屏：App 盯着它，消费掉后守门、整页读这条原文（feedItem，返回回来时那一屏）。seq 让同一条连点两次也算两次。
 * `background`（⌘ 点）还记着，但 App 现在不看它：整页读没有「后台开」这一说。
 * listSeq：侧栏点「订阅」（或速递末尾「在条目里看这一天」）时加一，条目工作区（FeedItemsWorkspace）据此切回列表（开着的原文标签留着）。
 * digest：「打开某一天的速递」（助手写完速递的页面卡片、别处点到 digests/<日期>.md）：App 切到概览，
 * 概览的速递卡片（DigestBrief）换到那一天后清掉。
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

/** 打开某一天的速递：切到概览，速递卡片换到那一天 */
export function openDigestDateTab(date: string): void {
  useFeedTabRequestStore.getState().openDigest(date);
}

/** 侧栏点「订阅」等回到条目列表那一层：条目工作区回到列表 */
export function showFeedList(): void {
  useFeedTabRequestStore.getState().showList();
}
