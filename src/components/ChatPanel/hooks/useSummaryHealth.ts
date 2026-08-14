import { useSyncExternalStore } from 'react';
import {
  getSummaryHealth,
  subscribeSummaryHealth,
  type SummaryHealthSnapshot,
} from '@/services/agentV2/summary';

/**
 * 订阅滚动摘要降级信号（P1-4）：conversationId 与 appEntry 摘要维护上报的键同源
 * （都是当前选中的 Session id，见 useActiveSessionId）。
 */
export function useSummaryHealth(conversationId: string): SummaryHealthSnapshot {
  return useSyncExternalStore(
    subscribeSummaryHealth,
    () => getSummaryHealth(conversationId),
  );
}
