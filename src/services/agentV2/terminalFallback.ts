/**
 * terminalFallback.ts — 终态事件缺失兜底（appEntry.ts / appResume.ts 共用，
 * docs/reviews/agentv2-workflow-repairs-review.md 发现1/3/6）
 *
 * 背景：`terminalActor.ts` 的 `persistTerminalState` 在 `saveTerminalState` 之前先
 * `services.repository.loadTask(input.taskId)`——若这一步抛错（残余错误路径），函数直接
 * throw，不会走到任何 `emitRuntimeEvent`。但 `workflowMachine.ts` 的 `failing`/`cancelling`
 * 状态的 `onError` 仍会把状态机送到 `failed`/`cancelled` 终态（必须总能到达 final，不能卡住）。
 * 结果：纯靠事件驱动 settle 的调用方（appEntry.ts 的 uiSink、appResume.ts 的 terminalSink）
 * 永远收不到对应事件，对应的 Promise/terminalPromise 会永久挂起。
 *
 * 本函数订阅 controller 的状态变化，终态到达但仍未 settle 时兜底触发对应回调——用
 * `setTimeout` 排到宏任务，给正常事件路径（微任务级）先跑完的机会，仍未 settled 才真正
 * 触发，避免和事件路径抢跑造成重复交付。
 *
 * 调用方的 onFailed/onCancelled 必须自身可安全重复调用（通常就是已有的 settle 逻辑，
 * 已带 settled 闸门）——事件路径与本兜底路径都可能触发，只允许生效一次。
 */
import type { AgentController, AgentWorkflowState } from './controller';

export interface TerminalFallbackHandlers {
  /** 兜底触发前再次确认——事件路径可能已在 setTimeout 排队期间抢先 settle */
  isSettled(): boolean;
  onFailed(): void;
  onCancelled(): void;
}

/** 返回退订函数，调用方可在自身 settle 后主动退订（非必须——助手内部已在触发后自行退订） */
export function attachTerminalFallback(
  controller: AgentController,
  handlers: TerminalFallbackHandlers,
): () => void {
  let fired = false;
  const unsubscribe = controller.subscribe((state: AgentWorkflowState) => {
    if (fired || handlers.isSettled() || (state !== 'failed' && state !== 'cancelled')) return;
    fired = true;
    setTimeout(() => {
      unsubscribe();
      if (handlers.isSettled()) return;
      if (state === 'failed') handlers.onFailed();
      else handlers.onCancelled();
    }, 0);
  });
  return unsubscribe;
}
