/**
 * topicTabRequestStore — 「进这个主题，并在它的标签栏里打开那一篇」的请求（信息速递 · 批 2，PRD 定案 E）。
 *
 * 速递里「与《总结名》说法不同」点进去，要落在那篇所属主题的工作区里、开着那篇的标签，而不是单开一张总结页。
 * 发起方先记下请求再跳主题页；主题工作区（WikiPageShell）标签恢复完后看到是给自己的，就开标签并清掉。
 */

import { create } from 'zustand';

interface TopicTabRequestState {
  request: { topicRel: string; rel: string } | null;
  open: (topicRel: string, rel: string) => void;
  clear: () => void;
}

export const useTopicTabRequestStore = create<TopicTabRequestState>(set => ({
  request: null,
  open: (topicRel, rel) => set({ request: { topicRel, rel } }),
  clear: () => set({ request: null }),
}));
