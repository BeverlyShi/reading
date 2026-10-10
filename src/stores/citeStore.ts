/**
 * citeStore — 「引用」的选取态（一次引用会话）
 *
 * 斜杠「引用」挑好来源后开一次会话：记下引到哪一篇（target）、来源在哪个标签（sourceRel），
 * 以及往那篇正文里插引用块的动作（insert，由发起的那只编辑器给，插在它的光标处、插完光标落到块后）。
 * 主题工作区看着它：会话开始就把来源开在另一栏（必要时分出右栏）、那一栏内缘亮光环、栏底浮
 * 「引用到〈总结〉| 完成」；「完成」结束会话，右栏若是这次会话开出来的就一并关掉。
 * 会话期间选区工具栏的「引用」直接插进 target；没有会话时弹「引用到…」菜单（见 CiteMenu）。
 */

import { create } from 'zustand';
import type { JSONContent } from '@tiptap/react';

export interface CiteSession {
  /** 每次会话一个号：外壳据此认出「新开了一次」 */
  id: number;
  /** 引到哪一篇（正在写的那篇总结） */
  targetRel: string;
  targetTitle: string;
  /** 来源开在哪个标签：wiki 页 rel 或 `book:<id>` */
  sourceRel: string;
  /** 往 target 正文里插一块；编辑器已经不在了返回 false */
  insert: (node: JSONContent) => boolean;
}

interface CiteStore {
  session: CiteSession | null;
  start: (session: Omit<CiteSession, 'id'>) => void;
  /** 结束会话（「完成」、发起的编辑器卸载） */
  finish: () => void;
}

let seq = 0;

export const useCiteStore = create<CiteStore>(set => ({
  session: null,
  start: session => set({ session: { ...session, id: ++seq } }),
  finish: () => set({ session: null }),
}));
