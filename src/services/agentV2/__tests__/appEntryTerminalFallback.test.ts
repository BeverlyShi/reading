/**
 * appEntryTerminalFallback.test.ts — 终态事件缺失兜底（发现1/3/6，
 * docs/reviews/agentv2-workflow-repairs-review.md）
 *
 * 场景：`terminalActor.ts` 的 `persistTerminalState` 在 `loadTask` 内命中残余错误路径时，
 * `workflowMachine.ts` 的 failing/cancelling onError 仍会把状态机送到 failed/cancelled 终态，
 * 但不会发出任何 `AgentRuntimeEvent`——事件驱动的 uiSink 永远收不到 task_failed/task_cancelled。
 * 本文件桩掉 `../controller`，让 `subscribe` 直接推送终态（模拟上述场景），全程不调用
 * `eventSink.emit`，断言 `sendMessageV2` 的 Promise 仍会 resolve，且 assistant 说明按与正常
 * 事件路径相同的口径落库（`persistThenSettle`）。
 *
 * 桩法同 appEntryTerminalPersistence.test.ts：只替换 startAgentTask 与 conversationStore，
 * 不装配真实生产 probe/answer/researcherLoop（未在本流程内被调用）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const conversationStoreMocks = vi.hoisted(() => ({
  createConversation: vi.fn(async () => {}),
  saveMessage: vi.fn(async (
    _conversationId: string,
    _role: 'user' | 'assistant',
    _content: string,
    id?: string,
  ) => id ?? 'generated-id'),
  // assistant 落库后要按提问消息上的冻结范围盖章（P0-2）：本文件不验范围，给一对空实现，
  // 缺了它整份 mock 就不完整，appEntry 一调用就报「mock 上没有这个导出」
  loadMessageScopes: vi.fn(async () => new Map()),
  setMessageScope: vi.fn(async () => {}),
}));

vi.mock('../persistence/conversationStore', () => conversationStoreMocks);

const controllerState = vi.hoisted(() => ({
  terminalState: 'failed' as 'failed' | 'cancelled',
}));

vi.mock('../controller', () => ({
  startAgentTask: vi.fn(async (_services: unknown, task: { taskId: string }) => ({
    taskId: task.taskId,
    getState: () => controllerState.terminalState,
    // 模拟「事件永不发出」的残余错误路径：subscribe 推送终态，但 eventSink.emit 全程不调用。
    subscribe: (listener: (state: string) => void) => {
      queueMicrotask(() => listener(controllerState.terminalState));
      return () => {};
    },
    resolveDecision: () => {},
    cancel: () => {},
    stop: () => {},
  })),
}));

import { sendMessageV2, TERMINAL_FALLBACK_FAILED_MESSAGE, CANCELLED_MESSAGE } from '../appEntry';
import type { BookContext, SendMessageCallbacks } from '../../aiChatService';

const bookCtx: BookContext = {
  bookId: 'b-1', title: '活着', author: '余华', currentChapter: '第一章',
};

function makeCallbacks(): SendMessageCallbacks & { done: string[]; errors: Error[] } {
  const done: string[] = [];
  const errors: Error[] = [];
  return {
    done,
    errors,
    onToolCall: () => {},
    onToken: () => {},
    onDone: (full) => { done.push(full); },
    onError: (err) => { errors.push(err); },
  };
}

beforeEach(() => {
  conversationStoreMocks.createConversation.mockClear();
  conversationStoreMocks.saveMessage.mockClear();
});

describe('appEntry 终态事件缺失兜底（发现1/3/6）', () => {
  it('failed：事件从未到达，仍靠 controller.subscribe 兜底 resolve，assistant 说明按同口径落库', async () => {
    controllerState.terminalState = 'failed';
    const callbacks = makeCallbacks();
    const send = sendMessageV2(bookCtx, [], '一个命中残余错误路径的问题', callbacks);
    await send;

    expect(callbacks.errors).toHaveLength(1);
    expect(callbacks.errors[0].message).toBe(TERMINAL_FALLBACK_FAILED_MESSAGE);

    const assistantCalls = conversationStoreMocks.saveMessage.mock.calls.filter(c => c[1] === 'assistant');
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][2]).toBe(TERMINAL_FALLBACK_FAILED_MESSAGE);
  });

  it('cancelled：事件从未到达，兜底交付与正常 task_cancelled 路径同一句取消文案', async () => {
    controllerState.terminalState = 'cancelled';
    const callbacks = makeCallbacks();
    const send = sendMessageV2(bookCtx, [], '一个命中残余错误路径的取消场景', callbacks);
    await send;

    expect(callbacks.done).toEqual([CANCELLED_MESSAGE]);

    const assistantCalls = conversationStoreMocks.saveMessage.mock.calls.filter(c => c[1] === 'assistant');
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][2]).toBe(CANCELLED_MESSAGE);
  });
});
