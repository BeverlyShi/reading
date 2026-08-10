/**
 * acquisitionAction.test.ts — 取证动作的结构化 origin、稳定 actionKey 与已消费判定（WP-10）
 *
 * 覆盖方案 §3.6 的 AcquisitionAction 契约在**持久化边界**上的三件事：
 *  1. origin 三值随 TranscriptToolCall.acquisition 落库并原样读回；旧行（无该字段）读出安全；
 *  2. actionKey 由 research/actionId.ts 确定性派生——同输入跨实例、跨进程恒同值；
 *  3. 「已消费」只从持久化事实判定：该动作在 transcript 里有对应 tool_result 行。
 *
 * 持久层用 node:sqlite 跑真实迁移（手法同 loopDriver.test.ts / crashMatrix.test.ts），
 * 因为「旧行读出为 undefined」这条兼容性只有走真实的 JSON payload 往返才算钉住。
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

import { conversationStore, registryStore, transcriptStore } from '../persistence';
import {
  AGENT_V2_SCHEMA_VERSION,
  assertTranscriptEntry,
  type AcquisitionOrigin,
  type TaskContract,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../protocol';
import { acquisitionActionKey } from '../research/actionId';
import { acquisitionActionOf, acquisitionToolCall } from '../research/loopTypes';
import { consumedActionKeysOf } from '../research/loopPhases';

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
});

const SESSION_ID = 'research:task-origin';
const CONVERSATION_ID = 'conv-origin';
const CONTRACT: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: 'q',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};

async function createSession(): Promise<void> {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  await registryStore.createResearchSessionV2({
    researchSessionId: SESSION_ID,
    taskId: 'task-origin',
    conversationId: CONVERSATION_ID,
    contract: CONTRACT,
    budgetLimits: { searchCalls: 10, pageReads: 5 },
  });
}

// ── actionKey：确定性派生 ───────────────────────────────────────────────────

describe('acquisitionActionKey', () => {
  it('同输入跨实例同值；键顺序与逐轮变化的自评都不改变动作身份', () => {
    const a = acquisitionActionKey('search_books', {
      gapId: 'd1', query: 'q1', targetRefs: ['book:b1'], assessment: { verdict: 'insufficient' },
    });
    // 另一个"实例"：字段顺序不同、自评换了一份——仍是同一个动作
    const b = acquisitionActionKey('search_books', {
      targetRefs: ['book:b1'], assessment: { verdict: 'partial', extra: 1 }, query: 'q1', gapId: 'd1',
    });
    expect(a).toBe(b);
    // 跨进程同值的硬约束：算法一旦漂移，恢复就认不出"同一个未消费动作"，故钉死字面量。
    expect(a).toBe('search_books:9fb4c33c');
  });

  it('工具、query、目标任一不同即不同动作', () => {
    const base = { gapId: 'd1', query: 'q1' };
    expect(acquisitionActionKey('search_books', base)).not.toBe(acquisitionActionKey('search_web', base));
    expect(acquisitionActionKey('search_books', base))
      .not.toBe(acquisitionActionKey('search_books', { ...base, query: 'q2' }));
    expect(acquisitionActionKey('search_books', base))
      .not.toBe(acquisitionActionKey('search_books', { ...base, targetRefs: ['book:b1'] }));
  });

  it('acquisitionActionOf 的 actionKey 与直接派生一致，gapId 缺省时不落空串', () => {
    const withGap = acquisitionActionOf({
      origin: 'gate_policy', gapId: 'd1', tool: 'read_page', input: { alias: 'src_2' },
    });
    expect(withGap.actionKey).toBe(acquisitionActionKey('read_page', { alias: 'src_2' }));
    const bootstrap = acquisitionActionOf({
      origin: 'initial_bootstrap', tool: 'search_books', input: { query: '', targetRefs: ['book:b1'] },
    });
    expect(bootstrap.gapId).toBeUndefined();
    // gapId 不进 input：动作身份必须与模型自己发同一条调用时逐字相同
    expect(withGap.input).toEqual({ alias: 'src_2' });
  });
});

// ── origin：落库与读回 ──────────────────────────────────────────────────────

describe('AcquisitionOrigin 落库与读取', () => {
  const ORIGINS: AcquisitionOrigin[] = ['initial_bootstrap', 'gate_policy', 'action_resolver'];

  it.each(ORIGINS)('origin=%s 随 transcript 原样往返', async (origin) => {
    await createSession();
    const call = acquisitionToolCall(
      acquisitionActionOf({ origin, gapId: 'd1', tool: 'search_books', input: { query: 'q1', gapId: 'd1' } }),
      `tu-${origin}`,
    );
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [call],
    });

    const [entry] = await transcriptStore.loadTranscript(SESSION_ID);
    if (entry.kind !== 'assistant') throw new Error('应读回 assistant 记录');
    expect(entry.toolCalls[0].acquisition).toEqual({
      origin,
      gapId: 'd1',
      actionKey: acquisitionActionKey('search_books', { query: 'q1', gapId: 'd1' }),
    });
  });

  it('旧行（无 acquisition 字段）读出为 undefined，不炸也不被误判成合成动作', async () => {
    await createSession();
    // 逐字模拟 WP-10 之前落库的形状：payload 里根本没有 acquisition 这一键
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant',
      turnIndex: 0,
      ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-legacy', tool: 'search_books', input: { query: 'q1' } }],
    });

    const [entry] = await transcriptStore.loadTranscript(SESSION_ID);
    if (entry.kind !== 'assistant') throw new Error('应读回 assistant 记录');
    expect(entry.toolCalls[0].acquisition).toBeUndefined();
    expect('acquisition' in entry.toolCalls[0]).toBe(false);
  });

  it('协议校验：三个 origin 均通过，未收录的 origin / 缺 actionKey 一律拒绝', () => {
    const withMeta = (acquisition: unknown): unknown => ({
      kind: 'assistant',
      turnIndex: 0,
      ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: {}, acquisition }],
    });
    for (const origin of ORIGINS) {
      expect(() => assertTranscriptEntry(withMeta({ origin, actionKey: 'k' }))).not.toThrow();
    }
    expect(() => assertTranscriptEntry(withMeta({ origin: 'researcher', actionKey: 'k' })))
      .toThrow(/acquisition.origin/);
    expect(() => assertTranscriptEntry(withMeta({ origin: 'gate_policy' })))
      .toThrow(/acquisition.actionKey/);
    // 旧行形状（无 acquisition）依旧合法
    expect(() => assertTranscriptEntry({
      kind: 'assistant', turnIndex: 0, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: {} }],
    })).not.toThrow();
  });
});

// ── consumed：持久化事实驱动 ────────────────────────────────────────────────

describe('consumedActionKeysOf 与合成动作的 actionKey 对齐', () => {
  function assistant(turnIndex: number, toolCalls: TranscriptToolCall[]): TranscriptEntry {
    return { kind: 'assistant', turnIndex, ordinal: 0, toolCalls };
  }
  function toolResult(turnIndex: number, toolUseId: string): TranscriptEntry {
    return { kind: 'tool_result', turnIndex, ordinal: 1, toolUseId, content: 'status: empty' };
  }

  const action = acquisitionActionOf({
    origin: 'gate_policy', gapId: 'd1', tool: 'search_books', input: { gapId: 'd1', query: 'q2' },
  });
  const call = acquisitionToolCall(action, 'sufficiency-rev_1-1-abc');

  it('结果未落库 → 未消费；落库后 → 消费，键就是动作自己带的 actionKey', () => {
    expect(consumedActionKeysOf([assistant(1, [call])])).toEqual([]);
    expect(consumedActionKeysOf([assistant(1, [call]), toolResult(1, call.toolUseId)]))
      .toEqual([action.actionKey]);
  });

  it('模型自主发的同一条调用（无 acquisition）算同一个动作：合成侧不会重放它', () => {
    const modelCall: TranscriptToolCall = {
      toolUseId: 'tu-model',
      tool: 'search_books',
      // 模型轮的自评逐轮变化，且不参与动作身份
      input: { gapId: 'd1', query: 'q2', assessment: { verdict: 'insufficient' } },
    };
    expect(consumedActionKeysOf([assistant(1, [modelCall]), toolResult(1, 'tu-model')]))
      .toEqual([action.actionKey]);
  });

  it('被拒绝/空结果同样算已消费——动作已经有过结论，重发只会得到同一结论', () => {
    const rejected: TranscriptEntry = {
      kind: 'tool_result', turnIndex: 1, ordinal: 1, toolUseId: call.toolUseId,
      content: 'status: rejected', isError: true, errorCode: 'duplicate_query',
    };
    expect(consumedActionKeysOf([assistant(1, [call]), rejected])).toEqual([action.actionKey]);
  });
});
