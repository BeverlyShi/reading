/**
 * appEntryScope.test.ts — 范围投影在生产链路上的两处接线（P0-1 / P0-2）
 *
 * 都是「解析得再对，也没投影到消息上」这一类缺陷，只在入口层才看得出来，故走 sendMessageV2：
 *  - P0-1：工作台入口冻结的 currentTopic.ref 里必须是**研究主题 id**（projects.id），不是展示名——
 *    ref 里塞名字时 taskScopeResolver 拿它去 id 取值域里比恒不命中，主题范围解析永远走不到；
 *  - P0-2：assistant 消息要带上与 user 消息**同一份**冻结范围，否则摘要里以 assistant 为来源的
 *    条目（priorAnswer 的 messageRef 就是它）查不到范围，落进全局桶每轮跨主题注入。
 *
 * 桩法同 appEntryTerminalPersistence.test.ts：桩掉 controller 与 conversationStore，
 * 由测试直接触发终态事件。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentRuntimeEvent, FrozenTask, MemoryScope } from '../protocol';

const USER_SCOPE: MemoryScope = { topicIds: ['proj_7'], bookIds: [] };

const conversationStoreMocks = vi.hoisted(() => ({
  createConversation: vi.fn(async () => {}),
  saveMessage: vi.fn(async (
    _conversationId: string,
    _role: 'user' | 'assistant',
    _content: string,
    id?: string,
  ) => id ?? 'generated-id'),
  setMessageScope: vi.fn(async (
    _conversationId: string,
    _messageId: string,
    _scope: { topicIds: string[]; bookIds: string[] },
  ) => {}),
  loadMessageScopes: vi.fn(async (_conversationId: string, ids: string[]) =>
    new Map(ids.map(id => [id, { topicIds: ['proj_7'], bookIds: [] }]))),
  loadRecentTurns: vi.fn(async () => []),
}));

vi.mock('../persistence/conversationStore', () => conversationStoreMocks);

const controllerState = vi.hoisted(() => ({
  emit: null as ((event: AgentRuntimeEvent) => void) | null,
  task: null as FrozenTask | null,
}));

vi.mock('../controller', () => ({
  startAgentTask: vi.fn(async (
    services: { eventSink: { emit: (e: AgentRuntimeEvent) => void } },
    task: FrozenTask,
  ) => {
    controllerState.emit = services.eventSink.emit.bind(services.eventSink);
    controllerState.task = task;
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

/** 主题工作台入口：有 scope，锚点书是代码兜底选出来的，不代表用户在读它 */
const workspaceCtx: BookContext = {
  bookId: 'b-1',
  title: '货币简史',
  author: '某某',
  currentChapter: '',
  scope: {
    topicName: '货币史',
    projectId: 'proj_7',
    books: [
      { id: 'b-1', title: '货币简史', author: '某某' },
      { id: 'b-2', title: '白银帝国', author: '徐某' },
    ],
    focusBookId: null,
  },
};

function callbacksOf(): SendMessageCallbacks {
  return { onToolCall: () => {}, onToken: () => {}, onDone: () => {}, onError: () => {} };
}

beforeEach(() => {
  for (const mock of Object.values(conversationStoreMocks)) mock.mockClear();
  controllerState.emit = null;
  controllerState.task = null;
});

async function sendAndCancel(opts: Parameters<typeof sendMessageV2>[4] = {}): Promise<void> {
  const send = sendMessageV2(workspaceCtx, [], '这个主题里怎么说的？', callbacksOf(), opts);
  await vi.waitFor(() => expect(controllerState.emit).not.toBeNull());
  controllerState.emit!({
    schemaVersion: 1,
    taskId: controllerState.task!.taskId,
    runId: controllerState.task!.runId,
    timestamp: '2026-08-12T00:00:00.000Z',
    type: 'task_cancelled',
    terminalKind: 'cancelled',
  });
  await send;
}

describe('P0-1：工作台入口冻结的主题 ref 带的是研究主题 id', () => {
  it('currentTopic.ref = topic:<projects.id>，展示名只进 label', async () => {
    await sendAndCancel();
    expect(controllerState.task!.request.focus?.currentTopic).toEqual({
      ref: 'topic:proj_7',
      label: '货币史',
    });
    // 成员书照旧按 bookId 冻结；工作台入口不冻结 currentBook（锚点书不是真信号）
    expect(controllerState.task!.request.focus?.mentionedResources?.map(r => r.ref))
      .toEqual(['book:b-1', 'book:b-2']);
    expect(controllerState.task!.request.focus?.currentBook).toBeUndefined();
  });
});

describe('P0-2：assistant 消息与 user 消息带同一份冻结范围', () => {
  it('assistant 落库后按提问消息上的冻结范围盖章，不重新解析', async () => {
    await sendAndCancel({ turnIds: { user: 'u-1', assistant: 'a-1' } });

    // 范围读回来的就是提问消息那一份
    expect(conversationStoreMocks.loadMessageScopes).toHaveBeenCalledWith(expect.any(String), ['u-1']);
    const stamped = conversationStoreMocks.setMessageScope.mock.calls;
    expect(stamped).toHaveLength(1);
    expect(stamped[0][1]).toBe('a-1');
    expect(stamped[0][2]).toEqual(USER_SCOPE);
  });

  it('提问消息上还没有范围（解析失败/留痕丢了）→ 不盖章，也不因此报错', async () => {
    conversationStoreMocks.loadMessageScopes.mockResolvedValueOnce(new Map());
    await sendAndCancel({ turnIds: { user: 'u-2', assistant: 'a-2' } });
    expect(conversationStoreMocks.setMessageScope).not.toHaveBeenCalled();
  });

  it('盖章失败只 warn，不影响本轮交付', async () => {
    conversationStoreMocks.setMessageScope.mockRejectedValueOnce(new Error('库锁住了'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const done: string[] = [];
    const send = sendMessageV2(
      workspaceCtx, [], '这个主题里怎么说的？',
      { ...callbacksOf(), onDone: text => { done.push(text); } },
      { turnIds: { user: 'u-3', assistant: 'a-3' } },
    );
    await vi.waitFor(() => expect(controllerState.emit).not.toBeNull());
    controllerState.emit!({
      schemaVersion: 1,
      taskId: controllerState.task!.taskId,
      runId: controllerState.task!.runId,
      timestamp: '2026-08-12T00:00:00.000Z',
      type: 'task_cancelled',
      terminalKind: 'cancelled',
    });
    await send;

    expect(done).toEqual(['本次任务已取消。']);
    expect(warn.mock.calls.some(call => String(call[0]).includes('范围盖章失败'))).toBe(true);
    warn.mockRestore();
  });
});
