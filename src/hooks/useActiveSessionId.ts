import { useSyncExternalStore } from 'react';
import {
  activeSessionId,
  subscribeActiveSession,
} from '@/services/agentV2/session/activeSession';

/**
 * 当前选中的 Session id（= 会话键）。状态在服务层（见 activeSession.ts 头注释），
 * UI 只订阅不持有；切换 Session 后所有用它取历史/记忆的地方一起重取。
 */
export function useActiveSessionId(): string {
  return useSyncExternalStore(subscribeActiveSession, activeSessionId, activeSessionId);
}
