/**
 * resumeDelivery.ts — 断点恢复结果分流上屏（P1-5）
 *
 * appResume.ts 恢复未终态任务，结果落库成功后经本模块分流：
 *  - 开着的会话面板（ChatPanel 挂载期间会 registerOpenConversation）→ 原地上屏，answer/notice
 *    都要，保持面板与库一致；
 *  - 没开的会话且是真实答案（kind === 'answer'）→ 交给 App.tsx 注册的 toast 处理器，可点击跳转。
 *
 * 无 React 依赖：面板订阅走 subscribeResumeDeliveries，toast 处理器由 App.tsx 单点注册
 * （nav 不是全局 store，只能回调注入，同 P1-4 summaryHealth 的连线方式）。
 * listener/handler 抛错一律 try/catch 空吞 + console.warn，绝不反噬恢复链路。
 */

export interface ResumeDelivery {
  conversationId: string;
  messageId: string;
  content: string;
  /** answer=completed/partial 的真实回答；notice=blocked/failed/cancelled/expired 的终态说明文案 */
  kind: 'answer' | 'notice';
}

/** 开面板注册表：Map<conversationId, 引用计数>，防御重复挂载/StrictMode 双挂 */
const openConversations = new Map<string, number>();
const listeners = new Set<(d: ResumeDelivery) => void>();
let toastHandler: ((d: ResumeDelivery) => void) | null = null;

export function registerOpenConversation(conversationId: string): () => void {
  openConversations.set(conversationId, (openConversations.get(conversationId) ?? 0) + 1);
  let unregistered = false;
  return () => {
    if (unregistered) return;
    unregistered = true;
    const count = openConversations.get(conversationId) ?? 0;
    if (count <= 1) openConversations.delete(conversationId);
    else openConversations.set(conversationId, count - 1);
  };
}

export function isConversationOpen(conversationId: string): boolean {
  return (openConversations.get(conversationId) ?? 0) > 0;
}

export function subscribeResumeDeliveries(listener: (d: ResumeDelivery) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setResumeToastHandler(handler: ((d: ResumeDelivery) => void) | null): void {
  toastHandler = handler;
}

export function publishResumeDelivery(d: ResumeDelivery): void {
  for (const listener of listeners) {
    try {
      listener(d);
    } catch (e) {
      console.warn('[agentV2] resumeDelivery: 面板订阅回调抛错:', e);
    }
  }

  if (d.kind === 'answer' && !isConversationOpen(d.conversationId)) {
    try {
      toastHandler?.(d);
    } catch (e) {
      console.warn('[agentV2] resumeDelivery: toast 处理器抛错:', e);
    }
  }
}

/** 重置全部状态（测试用）：跨用例互不污染，不为生产代码提供任何清空入口 */
export function __resetResumeDeliveryForTest(): void {
  openConversations.clear();
  listeners.clear();
  toastHandler = null;
}
