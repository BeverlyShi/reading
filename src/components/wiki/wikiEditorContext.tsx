/**
 * wikiEditorContext — 编辑器 NodeView 要用的页面上下文（wiki 编辑器 · 批 2a）
 *
 * `[[链接]]` 要判断页面存不存在、点了往哪跳，图片要按当前页所在目录解析相对路径——
 * 这些都是页面级的信息，但转换层（markdownRoundtrip）必须保持纯净：它同时被往返测试
 * 用着，不能拖进 React 与 store。所以上下文走 React context，只喂给 NodeView。
 *
 * 没有 Provider 时给一份安全空值：纯转换场景（测试、序列化）不会因此崩。
 */

import { createContext, useContext } from 'react';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import type { OpenBook, OpenPeek } from './peekContext';

export interface WikiEditorContextValue {
  /** 页面名索引：判断 `[[名]]` 指向的页面存不存在 */
  names: WikiNameIndex;
  /** 当前页面 rel：正文里相对路径的图片按它所在目录解析 */
  rel: string;
  /** 当前页面类型：同名页按类型择优（与阅读态同口径） */
  fromType?: WikiPageType;
  /** 点 `[[链接]]` 跳过去；出处角标另带 blockId，要求打开后滚到那一段 */
  onOpenPage: OpenPeek;
  /** 点书链接读原文；链接带 `?pos=` 时连位置一起给（摘录页的「原文位置」） */
  onOpenBook?: OpenBook;
  books?: Array<{ id: string; title: string }>;
}

const EMPTY: WikiEditorContextValue = {
  names: new Map(),
  rel: '',
  onOpenPage: () => {},
};

const WikiEditorContext = createContext<WikiEditorContextValue>(EMPTY);

export const WikiEditorProvider = WikiEditorContext.Provider;

export function useWikiEditorContext(): WikiEditorContextValue {
  return useContext(WikiEditorContext);
}
