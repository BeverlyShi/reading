import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { AIChatMessage } from '@/services/aiChatService';
import {
  registerOpenConversation,
  subscribeResumeDeliveries,
  type ResumeDelivery,
} from '@/services/agentV2/resumeDelivery';

/**
 * 订阅断点恢复结果原地上屏（P1-5）：面板挂载期间登记为「开着」（appResume 落库后据此判断
 * 要不要弹 toast），并把命中本会话的 delivery 按 messageId 去重追加进消息列表——
 * 防 loadHistory 已含该条时重复追加（例如面板先加载完历史，恢复后才落库完成）。
 *
 * 返回 resumedIds：仅本会话期存在的续跑标记集合（answer 类记入，notice 不记——notice 本就
 * 是终态说明文案，不是「答案」，不需要续跑标记）供消息渲染层显示提示，刷新后自然消失。
 */
export function useResumeDelivery(
  convKey: string,
  setMessages: Dispatch<SetStateAction<AIChatMessage[]>>,
): Set<string> {
  const [resumedIds, setResumedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const unregister = registerOpenConversation(convKey);
    const unsubscribe = subscribeResumeDeliveries((d: ResumeDelivery) => {
      if (d.conversationId !== convKey) return;
      setMessages(prev => (
        prev.some(m => m.id === d.messageId)
          ? prev
          : [...prev, { id: d.messageId, role: 'assistant', content: d.content, createdAt: Date.now() }]
      ));
      if (d.kind === 'answer') {
        setResumedIds(prev => {
          if (prev.has(d.messageId)) return prev;
          const next = new Set(prev);
          next.add(d.messageId);
          return next;
        });
      }
    });
    return () => {
      unregister();
      unsubscribe();
    };
  }, [convKey, setMessages]);

  return resumedIds;
}
