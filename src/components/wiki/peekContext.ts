/**
 * peekContext — 把「开预览栏」从 WikiPageShell 下发给栏区子树
 *
 * 正文平时是 WikiPage 那边构造的常驻编辑器，它的 onOpenPage 在那一层拿不到外壳的开栏函数，
 * 于是同一个 `[[链接]]` 在编辑器里点会整页跳走、在只读态点却开新栏。用 context 抹平：
 * 外壳（宽屏启用多栏时）提供开栏函数，编辑器那一侧就近消费。
 *
 * 窄屏回退版面不提供 provider——那时本来就该整页跳转，fallback 直接接管。
 */

import { createContext, useContext } from 'react';

/** 开栏时可以顺带定位：blockId 有值就滚到那一段并高亮（出处角标的「打开来源」） */
export interface PeekOpenOptions {
  blockId?: string;
  /** 资料栏打开的侧预览只读；正式 wiki 页与关系图预览仍可编辑。 */
  readOnly?: boolean;
}

export type OpenPeek = (rel: string, opts?: PeekOpenOptions) => void;

/** 外壳提供的「在右侧追加一栏」；不在栏区子树里就是 null */
export const PeekContext = createContext<OpenPeek | null>(null);

/**
 * 正文里点 wiki 链接该干什么：在栏区子树里就开新栏，否则退回传入的跳转函数。
 * fallback 一定生效——没 provider 不等于什么都不做（整页跳转接不住定位，忽略 opts）。
 */
export function useOpenPeekOrNavigate(fallback: (rel: string) => void): OpenPeek {
  return useContext(PeekContext) ?? fallback;
}
