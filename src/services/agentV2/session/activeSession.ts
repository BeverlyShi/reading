/**
 * session/activeSession.ts — 当前选中的 Session（上下文架构 阶段 3）
 *
 * 状态刻意放在服务层而不是 React/Zustand：读它的不只有 UI——appEntry 组装 FrozenTask 时
 * 要拿会话键，把状态放进 store 会让服务层反向依赖 UI 层。UI 侧订阅走 useSyncExternalStore
 * （见 hooks/useActiveSessionId.ts），将来接会话列表时只需在切换处调一次 setActiveSessionId，
 * 链路其余部分一行不动。
 *
 * 默认 Session 的 id 也放在这里而不是 conversationKey.ts：那边要 import 本模块的读取口，
 * 常量若留在那边就是一个环（activeSession ⇄ conversationKey），只能靠延迟取值绕开。
 * 常量本就是 Session 层的概念，放对地方环自然消失；conversationKey 原样 re-export 它。
 */

/** 默认 Session 的 id：v68 归并出来的那条全局时间线，ai_conversations 与 agent_* 两层共用 */
export const DEFAULT_SESSION_ID = 'global:main';

let current = DEFAULT_SESSION_ID;
const listeners = new Set<(id: string) => void>();

/** 当前 Session id；没人切过时是默认 Session */
export function activeSessionId(): string {
  return current;
}

/** 切换 Session。空串忽略（切到一个空键等于让全链路失忆）；值没变不惊动订阅者 */
export function setActiveSessionId(id: string): void {
  if (!id || id === current) return;
  current = id;
  for (const listener of listeners) listener(id);
}

export function subscribeActiveSession(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 仅供测试恢复默认值：模块级状态跨用例残留会让「切换」类用例互相污染 */
export function resetActiveSession(): void {
  current = DEFAULT_SESSION_ID;
}
