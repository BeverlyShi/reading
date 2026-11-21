/**
 * peekContext — 把「开标签」从 WikiPageShell 下发给标签区子树
 *
 * 正文平时是 WikiPage 那边构造的常驻编辑器，它的 onOpenPage 在那一层拿不到外壳的开标签函数，
 * 于是同一个 `[[链接]]` 在编辑器里点会整页跳走、在只读态点却开新标签。用 context 抹平：
 * 外壳（宽屏启用标签页时）提供开标签函数，编辑器那一侧就近消费。
 *
 * 窄屏回退版面不提供 provider——那时本来就该整页跳转，fallback 直接接管。
 */

import { createContext, useContext } from 'react';
import type { ReaderFrom } from '@/types/navigation';

/** 开标签时可以顺带定位：blockId 有值就滚到那一段并高亮（出处角标的「打开来源」） */
export interface PeekOpenOptions {
  blockId?: string;
  /** 开的是原文标签时的阅读位置（`para:N` / `page:N` / `epubcfi(…)`）：阅读器就绪后滚过去 */
  position?: string;
  /** 资料栏打开的侧预览只读；正式 wiki 页与关系图预览仍可编辑。 */
  readOnly?: boolean;
  /** 左栏单击：开预览标签，下一次单击把它换掉，双击才固定 */
  preview?: boolean;
  /** ⌘/Ctrl 点链接：开后台标签，当前看的这一页不换。 */
  background?: boolean;
  /** ⇧ 点链接：在另一栏打开（单栏就在右边分出一栏），对照着看 */
  beside?: boolean;
  /** 新建的概念 / 实体页打开时直接进编辑态（免点「编辑」）；只生效一次，不随标签持久化 */
  editing?: boolean;
  /** 打开后聚焦标题框并全选（新建的文档、「⋯ → 重命名」）；只生效一次，不随标签持久化 */
  focusTitle?: boolean;
}

export type OpenPeek = (rel: string, opts?: PeekOpenOptions) => void;

/** 外壳提供的「开一个新标签」；不在标签区子树里就是 null */
export const PeekContext = createContext<OpenPeek | null>(null);

/**
 * 正文里点 wiki 链接该干什么：在标签区子树里就交给外壳（开新标签或标签内跳转），否则退回传入的跳转函数。
 * fallback 一定生效——没 provider 不等于什么都不做（整页跳转接不住定位，忽略 opts）。
 */
export function useOpenPeekOrNavigate(fallback: (rel: string) => void): OpenPeek {
  return useContext(PeekContext) ?? fallback;
}

/** 点书链接时可以顺带定位：position 有值就把阅读器滚到那一处（摘录页的「原文位置」） */
export interface OpenBookOptions {
  position?: string;
  /** 从哪进的阅读屏（主题页给自己的 rel）：阅读屏面包屑第二段与返回都跟着它走 */
  from?: ReaderFrom;
}

/** 打开一本书的原文：不带 opts 就是照旧「从上次读到的地方打开」 */
export type OpenBook = (bookId: string, opts?: OpenBookOptions) => void;
