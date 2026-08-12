/**
 * appEntryTerminalPersistence.test.ts — 问题4：终态非 completed/partial 时记忆不落库（BEV-366 后续修复）
 *
 * 桩掉 './controller'（startAgentTask）与 './persistence/conversationStore'，让测试直接控制
 * eventSink 触发 task_blocked/task_failed/task_cancelled，断言 saveMessage 在 settle 之前
 * 以「交付给 UI 的同源文案」落一条 assistant turn，且 sendMessageV2 的 Promise 仍恰好 resolve 一次。
 *
 * 未桩：SqlAgentRepository（真实类，构造与本测试路径中未被调用的方法均无副作用）、
 * probe/answer/appEntryV2Assembly 的生产装配（构造期无网络/DB 调用，均未在本流程中被执行）。
 * appEntry 全量装配桩起来成本高、收益低——真正要盯的是「同源文案落库」与「settle 恰好一次」，
 * 这两点在此粒度已能验证到。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentRuntimeEvent } from '../protocol';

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
  emit: null as ((event: AgentRuntimeEvent) => void) | null,
}));

vi.mock('../controller', () => ({
  startAgentTask: vi.fn(async (services: { eventSink: { emit: (e: AgentRuntimeEvent) => void } }, task: { taskId: string }) => {
    controllerState.emit = services.eventSink.emit.bind(services.eventSink);
    return {
      taskId: task.taskId,
      getState: () => 'running',
      subscribe: () => () => {},
      resolveDecision: () => {},
      cancel: () => {},
      stop: () => {},
    };
  }),
}));

import { sendMessageV2 } from '../appEntry';
import type { BookContext, SendMessageCallbacks } from '../../aiChatService';

const bookCtx: BookContext = {
  bookId: 'b-1', title: '活着', author: '余华', currentChapter: '第一章',
};

function baseEvent(taskId: string, runId: string) {
  return { schemaVersion: 1 as const, taskId, runId, timestamp: '2026-07-28T00:00:00.000Z' };
}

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
  controllerState.emit = null;
});

describe('appEntry 终态 assistant turn 落库（问题4）', () => {
  it('task_blocked：落库文案与 UI 交付文案同源，settle 后 Promise resolve', async () => {
    const callbacks = makeCallbacks();
    const send = sendMessageV2(bookCtx, [], '一个会受阻的问题', callbacks);
    // 等 startAgentTask 完成装配、拿到 eventSink
    await vi.waitFor(() => expect(controllerState.emit).not.toBeNull());
    const emit = controllerState.emit!;
    emit({
      ...baseEvent('t1', 'r1'),
      type: 'task_blocked',
      terminalKind: 'blocked',
      blocked: { reasonCode: 'source_unavailable', message: '未检索到可靠依据', retryable: true },
    });
    await send;

    expect(callbacks.done).toHaveLength(1);
    const uiText = callbacks.done[0];
    expect(uiText).toContain('未检索到可靠依据');

    const assistantCalls = conversationStoreMocks.saveMessage.mock.calls.filter(c => c[1] === 'assistant');
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][2]).toBe(uiText);
  });

  it('task_failed：落库「本次回答失败」如实说明，onError 收到原始 message', async () => {
    const callbacks = makeCallbacks();
    const send = sendMessageV2(bookCtx, [], '一个会失败的问题', callbacks);
    await vi.waitFor(() => expect(controllerState.emit).not.toBeNull());
    const emit = controllerState.emit!;
    emit({
      ...baseEvent('t2', 'r2'),
      type: 'task_failed',
      failure: {
        schemaVersion: 1, code: 'phase_failed', message: '探测阶段超时', retryable: true,
      },
    });
    await send;

    expect(callbacks.errors).toHaveLength(1);
    expect(callbacks.errors[0].message).toBe('探测阶段超时');

    const assistantCalls = conversationStoreMocks.saveMessage.mock.calls.filter(c => c[1] === 'assistant');
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][2]).toBe('本次回答失败：探测阶段超时');
  });

  it('task_cancelled：落库与 onDone 同一句取消文案', async () => {
    const callbacks = makeCallbacks();
    const send = sendMessageV2(bookCtx, [], '一个会被取消的问题', callbacks);
    await vi.waitFor(() => expect(controllerState.emit).not.toBeNull());
    const emit = controllerState.emit!;
    emit({ ...baseEvent('t3', 'r3'), type: 'task_cancelled', terminalKind: 'cancelled' });
    await send;

    expect(callbacks.done).toEqual(['本次任务已取消。']);
    const assistantCalls = conversationStoreMocks.saveMessage.mock.calls.filter(c => c[1] === 'assistant');
    expect(assistantCalls).toHaveLength(1);
    expect(assistantCalls[0][2]).toBe('本次任务已取消。');
  });

  it('persistTurns=false 时不落库，但仍正常交付', async () => {
    const callbacks = makeCallbacks();
    const send = sendMessageV2(bookCtx, [], '评测隔离场景', callbacks, { persistTurns: false });
    await vi.waitFor(() => expect(controllerState.emit).not.toBeNull());
    const emit = controllerState.emit!;
    emit({ ...baseEvent('t4', 'r4'), type: 'task_cancelled', terminalKind: 'cancelled' });
    await send;

    expect(callbacks.done).toEqual(['本次任务已取消。']);
    expect(conversationStoreMocks.saveMessage).not.toHaveBeenCalled();
  });
});
