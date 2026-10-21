/**
 * topicsHomeRequestStore — 别处请主题首页做一件事（目前只有侧栏「置顶主题」旁的「+」= 新建主题）。
 *
 * 侧栏先把页面切到主题首页，再在这里挂一个待办；主题首页挂载或请求到达时打开新建弹窗并把请求消费掉。
 * 只在内存里，不落盘。
 */
import { create } from 'zustand';

interface TopicsHomeRequestStore {
  newTopicPending: boolean;
  requestNewTopic: () => void;
  consumeNewTopic: () => void;
}

export const useTopicsHomeRequestStore = create<TopicsHomeRequestStore>(set => ({
  newTopicPending: false,
  requestNewTopic: () => set({ newTopicPending: true }),
  consumeNewTopic: () => set({ newTopicPending: false }),
}));
