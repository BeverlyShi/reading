/**
 * materialsViewStore — 资料列表的搜索、筛选与排序。
 *
 * 放在 store 里而不是页面 state：从资料列表点进整屏阅读、再返回时条件还在。只活在这次运行里，不落盘。
 * 勾选不在这里——离开页面就该清掉。
 */

import { create } from 'zustand';
import type { MaterialsSort } from '@/services/library/materialsFilter';
import type { Book } from '@/types/book';

interface MaterialsViewState {
  query: string;
  formats: Book['format'][];
  /** 主题 rel，或 UNCLASSIFIED */
  topics: string[];
  sort: MaterialsSort;
  setQuery: (query: string) => void;
  setFormats: (formats: Book['format'][]) => void;
  setTopics: (topics: string[]) => void;
  setSort: (sort: MaterialsSort) => void;
  clearFilters: () => void;
}

export const useMaterialsViewStore = create<MaterialsViewState>(set => ({
  query: '',
  formats: [],
  topics: [],
  sort: 'newest',
  setQuery: query => set({ query }),
  setFormats: formats => set({ formats }),
  setTopics: topics => set({ topics }),
  setSort: sort => set({ sort }),
  clearFilters: () => set({ formats: [], topics: [] }),
}));
