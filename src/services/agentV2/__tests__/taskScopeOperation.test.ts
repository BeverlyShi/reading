/**
 * taskScopeOperation.test.ts — 本轮沙箱随幂等 operation 落库（评审修复 A-2）
 *
 * 与 agentAnswerActor.test.ts 的分工：那边把沙箱冻结整个打了桩，这里反过来跑真的
 * taskScopeWiring，验两件事——沙箱恒等于全量书目索引（不是 prompt 里那份截断清单），
 * 以及重放时读回落库的那一份、范围与首跑逐字相同。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../db';

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../persistence/agentDb', async (orig) => {
  const actual = await orig<typeof import('../persistence/agentDb')>();
  return {
    ...actual,
    agentDb: async () => holder.db,
    requireAgentDb: async (operation: string) => {
      if (!holder.db) throw new actual.AgentPersistenceUnavailableError(operation);
      return holder.db;
    },
  };
});

import { conversationStore } from '../persistence';
import { createAgentAnswerActor } from '../agentAnswerActor';
import { operationId } from '../operation';
import type { AgentDriverInput, AgentWorkflowServices } from '../services';
import type { AgentRunResult } from '../agent/agentDriver';
import { InMemoryAgentRepository, frozenTask } from '../testing';

const TASK_ID = 'task-scope-operation';
const CONVERSATION_ID = 'conversation-1'; // frozenTask 夹具里的会话 id

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
}

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  await conversationStore.createConversation({ id: CONVERSATION_ID, scopeKind: 'book', scopeId: 'book-1' });
});

function driverResult(over: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    kind: 'answer',
    answerText: '答案。',
    evidence: [],
    exitCheck: { citedAliases: [], zeroCitation: true, invalidIds: [], mismatchedAliases: [] },
    rounds: 1,
    usageTotal: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    guardEvents: [],
    messages: [],
    ...over,
  };
}

/** 第一次驱动器报中断（模拟崩溃/失败），第二次正常作答——好让两次都拿得到冻结包 */
async function servicesWith(): Promise<{
  services: AgentWorkflowServices;
  repo: InMemoryAgentRepository;
  packets: AgentDriverInput[];
}> {
  const repo = new InMemoryAgentRepository();
  await repo.saveTask(frozenTask(TASK_ID));
  const packets: AgentDriverInput[] = [];
  return {
    repo,
    packets,
    services: {
      repository: repo,
      eventSink: { emit: () => undefined },
      now: () => 'now',
      agentDriver: {
        run: async input => {
          packets.push(input);
          return packets.length === 1
            ? driverResult({ kind: 'error', message: '检索中断：模型调用失败。' })
            : driverResult();
        },
      },
    },
  };
}

describe('沙箱冻结 operation', () => {
  it('首跑冻一次并落库，恢复时读回同一份；范围恒为全书架、无取材偏好', async () => {
    const { services, repo, packets } = await servicesWith();
    const actor = createAgentAnswerActor(services);

    await actor.agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal)
      .catch(() => undefined);
    const stored = (await repo.loadOperation(operationId(TASK_ID, 'scope')))?.result as {
      scope: unknown;
      grant: unknown;
    };
    expect(stored.scope).toEqual({ topicIds: [], bookIds: [], mode: 'library' });
    expect(stored.grant).toMatchObject({ preferredBookIds: [] });

    await actor.agentRun({ taskId: TASK_ID, recover: true }, new AbortController().signal);

    // 恢复不重冻：项目表不再查一遍（那一步在 resolveTaskScopeFor 里面）
    expect(packets).toHaveLength(2);
    expect(packets[1].packet.taskScope).toEqual(packets[0].packet.taskScope);
    expect(packets[1].packet.retrievalGrant).toEqual(packets[0].packet.retrievalGrant);
    expect(packets[1].packet.taskScope).toEqual(stored.scope);
    expect(packets[1].packet.retrievalGrant).toEqual(stored.grant);
    // 沙箱与全量书目索引同一把尺子：prompt 里那份展示清单截断与否都不影响它
    expect(packets[1].packet.searchableBookIds)
      .toEqual(packets[1].packet.libraryIndex.map(book => book.bookId));
  });
});
