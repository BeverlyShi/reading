import type { Editor } from '@tiptap/react';
import { create } from 'zustand';

/**
 * 模块库弹窗归 App 根部挂一份，任何编辑器的「/」菜单都只发一声请求：
 * 记下是哪只编辑器要插，插入时落在它当时的光标处。
 */
interface ModuleLibraryState {
  editor: Editor | null;
  openFor: (editor: Editor) => void;
  close: () => void;
}

export const useModuleLibraryStore = create<ModuleLibraryState>(set => ({
  editor: null,
  openFor: editor => set({ editor }),
  close: () => set({ editor: null }),
}));
