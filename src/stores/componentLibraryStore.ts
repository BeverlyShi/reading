/**
 * componentLibraryStore.ts — 画布组件库（画布交互重构 · 批 2）的内存层
 *
 * 库是全局的（不分 scope），所以没有 canvasCardStore 那套 loadedScopeKey 防串场：
 * 加载一次就能一直用，切书 / 切主题不必重来。
 *
 * 两个消费方共用这一份内存：组件库面板（增删改看）与卡片里的 / 菜单（列出可插入的组件）。
 * / 菜单在 suggestion 插件回调里读 getState()（不在 React 里），所以内存那份必须是即时的。
 */
import { create } from 'zustand';
import {
  addComponent, deleteComponent, listComponents, type CanvasComponent,
} from '@/services/canvas/componentLibrary';

interface ComponentLibraryStore {
  components: CanvasComponent[];
  /** 是否已从库里读过一次（false 时 / 菜单的空态提示可能只是「还没加载」） */
  loaded: boolean;
  loadComponents: () => Promise<void>;
  addFromSource: (source: string) => Promise<CanvasComponent>;
  removeComponent: (id: string) => Promise<void>;
}

/** 在途的加载：多个入口（面板 + 每张卡片挂载）会同时要求加载，合并成一次读库。 */
let inflight: Promise<void> | null = null;

export const useComponentLibraryStore = create<ComponentLibraryStore>(set => ({
  components: [],
  loaded: false,

  loadComponents: () => {
    if (inflight) return inflight;
    inflight = listComponents()
      .then(components => { set({ components, loaded: true }); })
      .finally(() => { inflight = null; });
    return inflight;
  },

  addFromSource: async (source) => {
    // 解析失败在 service 层抛错，这里不接——调用方（面板）要把原话显示给用户
    const comp = await addComponent(source);
    set(s => ({ components: [...s.components, comp], loaded: true }));
    return comp;
  },

  removeComponent: async (id) => {
    set(s => ({ components: s.components.filter(c => c.id !== id) }));
    await deleteComponent(id);
  },
}));
