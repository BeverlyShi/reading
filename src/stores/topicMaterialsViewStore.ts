/**
 * topicMaterialsViewStore — 主题工作区「资料」标签里那张表的筛选、搜索与排序，按主题分开记。
 *
 * 首页分类卡的「查看全部」先把筛选写到这里，再开 / 切到「资料」标签——标签已开着就只换筛选。
 * 只活在这次运行里，不落盘；勾选不在这里（离开标签就该清掉）。
 */

import { create } from 'zustand';
import type { TopicMaterialCategory } from '@/components/wiki/topicMaterials';

export type TopicMaterialsFilter = TopicMaterialCategory | 'all';
export type TopicMaterialsSortKey = 'name' | 'added' | 'edited';
export type TopicMaterialsSort = { key: TopicMaterialsSortKey; dir: 'asc' | 'desc' };

/** 默认：编辑时间新的在前 */
export const DEFAULT_TOPIC_MATERIALS_SORT: TopicMaterialsSort = { key: 'edited', dir: 'desc' };

interface TopicMaterialsViewState {
  /** 主题 rel → 分类筛选 */
  filterByTopic: Record<string, TopicMaterialsFilter>;
  queryByTopic: Record<string, string>;
  sortByTopic: Record<string, TopicMaterialsSort>;
  setFilter: (topicRel: string, filter: TopicMaterialsFilter) => void;
  setQuery: (topicRel: string, query: string) => void;
  setSort: (topicRel: string, sort: TopicMaterialsSort) => void;
}

export const useTopicMaterialsViewStore = create<TopicMaterialsViewState>(set => ({
  filterByTopic: {},
  queryByTopic: {},
  sortByTopic: {},
  setFilter: (topicRel, filter) => set(state => ({ filterByTopic: { ...state.filterByTopic, [topicRel]: filter } })),
  setQuery: (topicRel, query) => set(state => ({ queryByTopic: { ...state.queryByTopic, [topicRel]: query } })),
  setSort: (topicRel, sort) => set(state => ({ sortByTopic: { ...state.sortByTopic, [topicRel]: sort } })),
}));
