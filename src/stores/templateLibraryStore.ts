/**
 * templateLibraryStore.ts — 画布模板库（画布布局模板 · 批 1）的内存层
 *
 * 形状同 componentLibraryStore：库是全局的（不分 scope），加载一次就能一直用，
 * 切书 / 切主题不必重来。消费方是模板库面板（增删看）与批 2 的「插到画布」。
 */
import { create } from 'zustand';
import {
  addTemplate, deleteTemplate, listTemplates, type CanvasTemplate,
} from '@/services/canvas/templateLibrary';

interface TemplateLibraryStore {
  templates: CanvasTemplate[];
  /** 是否已从库里读过一次（false 时的空态可能只是「还没加载」） */
  loaded: boolean;
  loadTemplates: () => Promise<void>;
  addFromSource: (source: string) => Promise<CanvasTemplate>;
  removeTemplate: (id: string) => Promise<void>;
}

/** 在途的加载：多个入口可能同时要求加载，合并成一次读库。 */
let inflight: Promise<void> | null = null;

export const useTemplateLibraryStore = create<TemplateLibraryStore>(set => ({
  templates: [],
  loaded: false,

  loadTemplates: () => {
    if (inflight) return inflight;
    inflight = listTemplates()
      .then(templates => { set({ templates, loaded: true }); })
      .finally(() => { inflight = null; });
    return inflight;
  },

  addFromSource: async (source) => {
    // 求值失败在 service 层抛错，这里不接——调用方（面板）要把原话显示给用户
    const tpl = await addTemplate(source);
    set(s => ({ templates: [...s.templates, tpl], loaded: true }));
    return tpl;
  },

  removeTemplate: async (id) => {
    set(s => ({ templates: s.templates.filter(t => t.id !== id) }));
    await deleteTemplate(id);
  },
}));
