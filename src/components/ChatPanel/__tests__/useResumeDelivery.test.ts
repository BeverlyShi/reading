/**
 * useResumeDelivery.test.ts — 断点恢复结果原地上屏（P1-5）
 *
 * 用一个持有 messages state 的小型宿主 hook 包一层，观察 setMessages 被调用后的实际结果——
 * 直接断言「匹配会话追加 + 按 id 去重 + resumedIds 记录」，不 mock React state 本身。
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { useResumeDelivery } from '../hooks/useResumeDelivery';
import { publishResumeDelivery, __resetResumeDeliveryForTest } from '@/services/agentV2/resumeDelivery';
import { GLOBAL_CONVERSATION_KEY } from '@/services/conversationKey';
import type { AIChatMessage } from '@/services/aiChatService';

afterEach(() => {
  __resetResumeDeliveryForTest();
});

function useHarness(convKey: string) {
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  const resumedIds = useResumeDelivery(convKey, setMessages);
  return { messages, resumedIds };
}

describe('useResumeDelivery', () => {
  it('匹配会话追加 + 按 id 去重 + resumedIds 记录（answer 记，notice 不记）', () => {
    const { result, unmount } = renderHook(() => useHarness(GLOBAL_CONVERSATION_KEY));

    act(() => {
      publishResumeDelivery({ conversationId: GLOBAL_CONVERSATION_KEY, messageId: 'm1', content: '答案', kind: 'answer' });
    });
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0]).toMatchObject({ id: 'm1', role: 'assistant', content: '答案' });
    expect(result.current.resumedIds.has('m1')).toBe(true);

    // 同 id 重放（例如 loadHistory 恰好也含这条）：不重复追加
    act(() => {
      publishResumeDelivery({ conversationId: GLOBAL_CONVERSATION_KEY, messageId: 'm1', content: '答案（重放）', kind: 'answer' });
    });
    expect(result.current.messages).toHaveLength(1);

    // 别的会话（迁移前的旧分片键）：忽略
    act(() => {
      publishResumeDelivery({ conversationId: 'legacy:other', messageId: 'm2', content: '别的会话', kind: 'answer' });
    });
    expect(result.current.messages).toHaveLength(1);

    // notice：追加但不记入 resumedIds
    act(() => {
      publishResumeDelivery({ conversationId: GLOBAL_CONVERSATION_KEY, messageId: 'm3', content: '任务已取消', kind: 'notice' });
    });
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[1]).toMatchObject({ id: 'm3', role: 'assistant', content: '任务已取消' });
    expect(result.current.resumedIds.has('m3')).toBe(false);

    unmount();
  });
});
