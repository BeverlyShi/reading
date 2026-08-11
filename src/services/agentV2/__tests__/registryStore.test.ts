/**
 * registryStore.test.ts — v2 证据登记簿 / transcript 持久化 round-trip + 幂等（BEV-370）
 *
 * mock 手法同 persistence.test.ts：把 agentDb() 换成 node:sqlite 后端跑真实迁移，
 * 覆盖 registryStore（会话生命周期 + 检索认领 + 候选证据别名）与 transcriptStore
 * （逐轮 upsert 幂等）。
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

import { registryStore, transcriptStore, conversationStore } from '../persistence';
import type {
  SearchAttemptRecord,
  SearchCandidateRecord,
  TranscriptEntry,
  TranscriptToolCall,
} from '../protocol';
import { frozenTask } from '../testing';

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

const BUDGET_LIMITS = { searchCalls: 10, pageReads: 5 };

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
});

async function seedSession(sessionId = 'rs-1', taskId = 'task-1') {
  await conversationStore.createConversation({ id: 'conv-1' });
  await registryStore.createResearchSessionV2({
    researchSessionId: sessionId,
    taskId,
    conversationId: 'conv-1',
    contract: frozenTask(taskId).contract,
    budgetLimits: BUDGET_LIMITS,
  });
}

const assistantEntry = (turnIndex: number, toolCalls: TranscriptToolCall[] = []): TranscriptEntry => ({
  kind: 'assistant', turnIndex, ordinal: 0, text: 'thinking', toolCalls,
});

describe('registryStore · 会话生命周期', () => {
  it('创建 round-trip：contract/budgetLimits/elapsedMs 存取一致', async () => {
    await seedSession();
    const loaded = await registryStore.loadResearchSessionV2('rs-1');
    expect(loaded?.status).toBe('active');
    expect(loaded?.budgetLimits).toEqual(BUDGET_LIMITS);
    expect(loaded?.elapsedMs).toBe(0);
    expect(loaded?.contract.resolvedQuestion).toBeNull();
  });

  it('单活动 session：同 task 第二个 active 会话被部分唯一索引拒绝', async () => {
    await seedSession('rs-1', 'task-x');
    await expect(registryStore.createResearchSessionV2({
      researchSessionId: 'rs-2',
      taskId: 'task-x',
      conversationId: 'conv-1',
      contract: frozenTask('task-x').contract,
      budgetLimits: BUDGET_LIMITS,
    })).rejects.toThrow();
  });

  it('终态只读：completed 后 setSessionStatusV2 返回 false，状态不变', async () => {
    await seedSession();
    expect(await registryStore.setSessionStatusV2('rs-1', 'answer_pending')).toBe(true);
    expect(await registryStore.setSessionStatusV2('rs-1', 'completed')).toBe(true);
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.status).toBe('completed');

    expect(await registryStore.setSessionStatusV2('rs-1', 'blocked')).toBe(false);
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.status).toBe('completed');
  });

  it('active → answer_pending → completed 合法链路通过', async () => {
    await seedSession();
    expect(await registryStore.setSessionStatusV2('rs-1', 'answer_pending')).toBe(true);
    expect(await registryStore.setSessionStatusV2('rs-1', 'completed')).toBe(true);
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.status).toBe('completed');
  });

  it('elapsed 累计：两次 addElapsedMs 累加，不归零', async () => {
    await seedSession();
    await registryStore.addElapsedMs('rs-1', 1000);
    await registryStore.addElapsedMs('rs-1', 500);
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.elapsedMs).toBe(1500);
  });
});

// P0-3（BEV-368 §8.5 两条 semantic_sufficient 落库路径）：markAnswerPending 的第三个可选
// closureReason 参数 + markSemanticSufficientClosure，两者共用同一条 COALESCE 不覆盖语义。
describe('registryStore · closureReason（P0-3 semantic_sufficient 落库路径）', () => {
  it('markAnswerPending 携带 closureReason=semantic_sufficient → 落库', async () => {
    await seedSession();
    await registryStore.markAnswerPending('rs-1', 'legacy_researcher', 'semantic_sufficient');
    const loaded = await registryStore.loadResearchSessionV2('rs-1');
    expect(loaded?.status).toBe('answer_pending');
    // WP-12：值域重命名（researcher → legacy_researcher），落库字面量不变，见下一条用例。
    expect(loaded?.submissionOrigin).toBe('legacy_researcher');
    expect(loaded?.closureReason).toBe('semantic_sufficient');
  });

  // WP-12 向后兼容：submission_origin 列取值刻意不迁移——写入落 'researcher'，读出映射成
  // legacy_researcher。旧代码读这一列仍拿到它认识的值，新会话不会让旧读路径炸掉。
  it('markAnswerPending(legacy_researcher) 落库字面量仍是 researcher，读出映射回 legacy_researcher', async () => {
    await seedSession();
    await registryStore.markAnswerPending('rs-1', 'legacy_researcher');
    const rows = await (holder.db as {
      select: (sql: string, params: unknown[]) => Promise<Array<{ submission_origin: string }>>;
    }).select(
      'SELECT submission_origin FROM agent_research_sessions WHERE research_session_id = ?',
      ['rs-1'],
    );
    expect(rows[0].submission_origin).toBe('researcher');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.submissionOrigin).toBe('legacy_researcher');
  });

  it('老会话的 researcher 列值读出映射为 legacy_researcher；system_fallback 原样', async () => {
    await seedSession();
    await registryStore.markAnswerPending('rs-1', 'system_fallback');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.submissionOrigin).toBe('system_fallback');
  });

  it('markAnswerPending 不传 closureReason → 保持 undefined（与 P0-4a 既有行为一致）', async () => {
    await seedSession();
    await registryStore.markAnswerPending('rs-1', 'legacy_researcher');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.closureReason).toBeUndefined();
  });

  // 回归：closureReason 校验白名单曾漏 protocol_repair_exhausted / duplicate_query_loop，
  // markForcedClosure 落库这两个维度后会话 load（内部 assert）直接抛「invalid closureReason」。
  // 白名单必须覆盖 closureReasonForGuardDimension 的全部映射结果。
  it.each(['protocol_repair_exhausted', 'duplicate_query_loop'] as const)(
    'markForcedClosure(%s) 落库后会话可正常 load，不被校验误杀',
    async (dimension) => {
      await seedSession();
      await registryStore.markForcedClosure('rs-1', dimension);
      const loaded = await registryStore.loadResearchSessionV2('rs-1');
      expect(loaded?.closureReason).toBe(dimension);
    },
  );

  it('markAnswerPending 不覆盖 Guard 已落的 closureReason（COALESCE）', async () => {
    await seedSession();
    await registryStore.markForcedClosure('rs-1', 'max_search_calls');
    await registryStore.markAnswerPending('rs-1', 'legacy_researcher', 'semantic_sufficient');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.closureReason).toBe('search_budget');
  });

  it('markSemanticSufficientClosure：closure_reason 为空时落 semantic_sufficient', async () => {
    await seedSession();
    await registryStore.markSemanticSufficientClosure('rs-1');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.closureReason).toBe('semantic_sufficient');
  });

  it('markSemanticSufficientClosure：不覆盖 Guard 已落的 closureReason', async () => {
    await seedSession();
    await registryStore.markForcedClosure('rs-1', 'max_turns');
    await registryStore.markSemanticSufficientClosure('rs-1');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.closureReason).toBe('turn_limit');
  });

  it('markSemanticSufficientClosure：session 非 active（已 answer_pending）时不生效', async () => {
    await seedSession();
    await registryStore.markAnswerPending('rs-1', 'legacy_researcher');
    await registryStore.markSemanticSufficientClosure('rs-1');
    expect((await registryStore.loadResearchSessionV2('rs-1'))?.closureReason).toBeUndefined();
  });
});

describe('registryStore · 检索认领（预算 claim）', () => {
  function attempt(actionId: string, overrides: Partial<SearchAttemptRecord> = {}): SearchAttemptRecord {
    return {
      actionId,
      researchSessionId: 'rs-1',
      turnIndex: 0,
      tool: 'search_books',
      query: 'q',
      queryFingerprint: 'q',
      targetRefs: [],
      status: 'running',
      ...overrides,
    };
  }

  it('同 actionId 插两次，第二次返回未插入；deriveBudgetState 只计 1', async () => {
    await seedSession();
    expect(await registryStore.insertAttempt(attempt('act-1'))).toBe(true);
    expect(await registryStore.insertAttempt(attempt('act-1'))).toBe(false);

    await registryStore.settleAttempt('rs-1', 'act-1', 'completed', undefined, { hits: 3 });
    const state = await registryStore.deriveBudgetState('rs-1');
    expect(state.spentSearchCalls).toBe(1);
    expect(state.limits).toEqual(BUDGET_LIMITS);
    expect(await registryStore.rawResultOf('rs-1', 'act-1')).toEqual({ hits: 3 });
  });

  it('rejected attempt 不计入预算', async () => {
    await seedSession();
    await registryStore.insertAttempt(attempt('act-1', { status: 'rejected' }));
    const state = await registryStore.deriveBudgetState('rs-1');
    expect(state.spentSearchCalls).toBe(0);
  });

  it('#10：consumedGapFingerprints 按 turn_index 聚合——同轮多条只算一轮', async () => {
    await seedSession();
    // 同一 gap 指纹：turn 0 两条 + turn 2 一条 → 两个不同研究轮
    await registryStore.insertAttempt(attempt('act-1', { turnIndex: 0, gapFingerprint: 'gap-a' }));
    await registryStore.insertAttempt(attempt('act-2', { turnIndex: 0, gapFingerprint: 'gap-a', queryFingerprint: 'q2' }));
    await registryStore.insertAttempt(attempt('act-3', { turnIndex: 2, gapFingerprint: 'gap-a', queryFingerprint: 'q3' }));
    await registryStore.insertAttempt(attempt('act-4', { turnIndex: 1, gapFingerprint: 'gap-b', queryFingerprint: 'q4' }));

    const turns = await registryStore.consumedGapFingerprints('rs-1');
    expect(turns.get('gap-a')).toEqual(new Set([0, 2]));
    expect(turns.get('gap-b')).toEqual(new Set([1]));
  });

  it('#10：rejected/failed 的尝试不占用 gap 轮次；无 gapFingerprint 的调用完全不进统计', async () => {
    await seedSession();
    await registryStore.insertAttempt(attempt('act-1', { turnIndex: 0, gapFingerprint: 'gap-a', status: 'rejected' }));
    await registryStore.insertAttempt(attempt('act-2', { turnIndex: 1, gapFingerprint: 'gap-a', queryFingerprint: 'q2', status: 'failed' }));
    await registryStore.insertAttempt(attempt('act-3', { turnIndex: 2, queryFingerprint: 'q3' }));

    expect(await registryStore.consumedGapFingerprints('rs-1')).toEqual(new Map());
  });

  it('方案 4b：consumedGapQueries 按 gap 指纹给出带轮次的 query 原文，口径与 consumedGapFingerprints 一致', async () => {
    await seedSession();
    await registryStore.insertAttempt(attempt('act-1', { turnIndex: 0, gapFingerprint: 'gap-a', query: 'tesla close 8/8' }));
    await registryStore.insertAttempt(attempt('act-2', { turnIndex: 2, gapFingerprint: 'gap-a', queryFingerprint: 'q2', query: 'tsla historical data' }));
    // rejected/failed 与无 gapFingerprint 的调用不进统计——与 consumedGapFingerprints 同一过滤口径
    await registryStore.insertAttempt(attempt('act-3', { turnIndex: 1, gapFingerprint: 'gap-a', queryFingerprint: 'q3', query: 'rejected one', status: 'rejected' }));
    await registryStore.insertAttempt(attempt('act-4', { turnIndex: 1, queryFingerprint: 'q4', query: 'no gap' }));

    const queries = await registryStore.consumedGapQueries('rs-1');
    expect(queries.get('gap-a')).toEqual([
      { turnIndex: 0, query: 'tesla close 8/8' },
      { turnIndex: 2, query: 'tsla historical data' },
    ]);
    expect(queries.has('gap-b')).toBe(false);
  });

  it('read_page 计入 spentPageReads，与 spentSearchCalls 分账', async () => {
    await seedSession();
    await registryStore.insertAttempt(attempt('act-1', { tool: 'search_web' }));
    await registryStore.insertAttempt(attempt('act-2', { tool: 'read_page', query: 'p' }));
    const state = await registryStore.deriveBudgetState('rs-1');
    expect(state.spentSearchCalls).toBe(1);
    expect(state.spentPageReads).toBe(1);
  });

  // P0-4b（BEV-368 §8.5「批次预算」）：coverage 会话 turn 0 的结构 bootstrap 独立计量，
  // 不占模型自主补搜的预算——deriveBudgetState 的 spentSearchCalls 必须排除它。
  describe('P0-4b：coverage 会话 turn 0 bootstrap 不占补搜预算', () => {
    async function seedCoverageSession(sessionId = 'rs-cov') {
      await conversationStore.createConversation({ id: 'conv-1' });
      await registryStore.createResearchSessionV2({
        researchSessionId: sessionId,
        taskId: `task-${sessionId}`,
        conversationId: 'conv-1',
        contract: { ...frozenTask(`task-${sessionId}`).contract, evidenceGoal: 'coverage' },
        budgetLimits: BUDGET_LIMITS,
      });
    }

    it('turn 0 的 3 次 bootstrap search_books（coverage 会话）不计入 spentSearchCalls', async () => {
      await seedCoverageSession();
      for (const n of [1, 2, 3]) {
        await registryStore.insertAttempt(attempt(`act-bootstrap-${n}`, {
          researchSessionId: 'rs-cov', turnIndex: 0, tool: 'search_books', status: 'completed',
        }));
      }
      const state = await registryStore.deriveBudgetState('rs-cov');
      expect(state.spentSearchCalls).toBe(0);
    });

    it('turn ≥1 的补搜调用（同一 coverage 会话）正常计入 spentSearchCalls', async () => {
      await seedCoverageSession();
      await registryStore.insertAttempt(attempt('act-bootstrap-1', {
        researchSessionId: 'rs-cov', turnIndex: 0, tool: 'search_books', status: 'completed',
      }));
      await registryStore.insertAttempt(attempt('act-supplemental-1', {
        researchSessionId: 'rs-cov', turnIndex: 1, tool: 'search_books', status: 'completed',
      }));
      const state = await registryStore.deriveBudgetState('rs-cov');
      expect(state.spentSearchCalls).toBe(1);
    });

    it('非 coverage 会话（evidenceGoal=relevance）的 turn 0 检索照常计入，不享受 bootstrap 豁免', async () => {
      await seedSession(); // 默认 relevance
      await registryStore.insertAttempt(attempt('act-1', { turnIndex: 0, tool: 'search_books', status: 'completed' }));
      const state = await registryStore.deriveBudgetState('rs-1');
      expect(state.spentSearchCalls).toBe(1);
    });
  });

  it('settleAttempt 只对 running 生效，重复 settle 返回 false', async () => {
    await seedSession();
    await registryStore.insertAttempt(attempt('act-1'));
    expect(await registryStore.settleAttempt('rs-1', 'act-1', 'empty')).toBe(true);
    expect(await registryStore.settleAttempt('rs-1', 'act-1', 'completed')).toBe(false);
    expect((await registryStore.attemptById('rs-1', 'act-1'))?.status).toBe('empty');
  });

  // B2-a：action_id 是 32 位 FNV 哈希，跨会话碰撞概率非零。以下两条钉住「碰撞时读写都
  // 不越会话边界」——尤其 settleAttempt 那条：没有 session 谓词时它会直接改写他人会话的行。
  it('settleAttempt 带错 session → 零行受影响，他会话的行保持原值', async () => {
    await seedSession('rs-1', 'task-1');
    await seedSession('rs-2', 'task-2');
    await registryStore.insertAttempt(attempt('act-collide'));

    expect(await registryStore.settleAttempt('rs-2', 'act-collide', 'completed')).toBe(false);
    const row = await registryStore.attemptById('rs-1', 'act-collide');
    expect(row?.status).toBe('running');
    expect(row?.researchSessionId).toBe('rs-1');
  });

  it('attemptById 带错 session 查不到，带对 session 才查得到', async () => {
    await seedSession('rs-1', 'task-1');
    await seedSession('rs-2', 'task-2');
    await registryStore.insertAttempt(attempt('act-collide'));

    expect(await registryStore.attemptById('rs-2', 'act-collide')).toBeNull();
    expect(await registryStore.attemptById('rs-1', 'act-collide')).not.toBeNull();
  });

  // B2-b：碰撞判定收敛在 insertAttempt 内部，8 个调用点都不改——碰撞必须显式抛错冒泡，
  // 而不是伪装成"这条动作早跑过了"的幂等重放。
  it('跨 session 同 actionId → 抛 ActionIdCollisionError，且原行不被改写', async () => {
    await seedSession('rs-1', 'task-1');
    await seedSession('rs-2', 'task-2');
    await registryStore.insertAttempt(attempt('act-collide', { query: 'q-a' }));

    await expect(registryStore.insertAttempt(attempt('act-collide', {
      researchSessionId: 'rs-2',
      query: 'q-b',
    }))).rejects.toBeInstanceOf(registryStore.ActionIdCollisionError);

    const row = await registryStore.attemptById('rs-1', 'act-collide');
    expect(row?.researchSessionId).toBe('rs-1');
    expect(row?.query).toBe('q-a');
    // rs-2 名下压根没有这条行——碰撞被拒，不是"写进去了但归属混了"
    expect(await registryStore.attemptById('rs-2', 'act-collide')).toBeNull();
  });

  it('同 session 同 actionId 重放 → 返回 false，不抛（status 不参与身份判定）', async () => {
    await seedSession();
    expect(await registryStore.insertAttempt(attempt('act-1', { status: 'rejected' }))).toBe(true);
    // 首跑 rejected、重放沿用旧行是合法场景：只要 (session, turn, tool) 一致就是幂等重放
    expect(await registryStore.insertAttempt(attempt('act-1', { status: 'running' }))).toBe(false);
    expect((await registryStore.attemptById('rs-1', 'act-1'))?.status).toBe('rejected');
  });

  it('seenFingerprints 派生正确', async () => {
    await seedSession();
    await registryStore.insertAttempt(attempt('act-1', { queryFingerprint: 'fp-a' }));
    await registryStore.insertAttempt(attempt('act-2', { queryFingerprint: 'fp-b' }));
    const seen = await registryStore.seenFingerprints('rs-1');
    expect(seen).toEqual(new Set(['fp-a', 'fp-b']));
  });
});

describe('registryStore · 候选证据别名登记', () => {
  function candidate(
    candidateRef: string,
    actionId: string,
    overrides: Partial<Omit<SearchCandidateRecord, 'aliasOrdinal'>> = {},
  ): Omit<SearchCandidateRecord, 'aliasOrdinal'> {
    return {
      candidateRef,
      actionId,
      researchSessionId: 'rs-1',
      sourceType: 'book',
      citable: true,
      resultId: 'result-1',
      snippet: 'snippet',
      sourceFacts: { bookRef: 'book:1' },
      ...overrides,
    };
  }

  async function seedAttempt(actionId = 'act-1') {
    await registryStore.insertAttempt({
      actionId, researchSessionId: 'rs-1', turnIndex: 0, tool: 'search_books',
      query: 'q', queryFingerprint: 'q', targetRefs: [], status: 'running',
    });
  }

  it('顺序登记得 1,2,3…', async () => {
    await seedSession();
    await seedAttempt();
    const c1 = await registryStore.registerCandidate(candidate('cand-1', 'act-1', { resultId: 'r1' }));
    const c2 = await registryStore.registerCandidate(candidate('cand-2', 'act-1', { resultId: 'r2' }));
    const c3 = await registryStore.registerCandidate(candidate('cand-3', 'act-1', { resultId: 'r3' }));
    expect([c1.aliasOrdinal, c2.aliasOrdinal, c3.aliasOrdinal]).toEqual([1, 2, 3]);
  });

  it('同 candidate_ref 重放不新增、alias 不变（跨恢复稳定）', async () => {
    await seedSession();
    await seedAttempt();
    const first = await registryStore.registerCandidate(candidate('cand-1', 'act-1'));
    const second = await registryStore.registerCandidate(candidate('cand-1', 'act-1'));
    expect(second.aliasOrdinal).toBe(first.aliasOrdinal);
    expect(await registryStore.candidatesByAction('rs-1', 'act-1')).toHaveLength(1);
  });

  it('candidateByAlias / candidateByRef 定点查询一致', async () => {
    await seedSession();
    await seedAttempt();
    const created = await registryStore.registerCandidate(candidate('cand-1', 'act-1'));
    expect((await registryStore.candidateByAlias('rs-1', created.aliasOrdinal))?.candidateRef).toBe('cand-1');
    expect((await registryStore.candidateByRef('rs-1', 'cand-1'))?.aliasOrdinal).toBe(created.aliasOrdinal);
  });

  // B2-b：candidate_ref 同为 32 位 FNV 派生，跨会话撞 ref 必须显式失败——静默复用他会话的
  // 候选会让别名指向完全无关的材料。
  it('跨 session 撞 candidate_ref → 抛 CandidateRefCollisionError，原候选归属不变', async () => {
    await seedSession('rs-1', 'task-1');
    await seedSession('rs-2', 'task-2');
    await seedAttempt();
    await registryStore.insertAttempt({
      actionId: 'act-2', researchSessionId: 'rs-2', turnIndex: 0, tool: 'search_books',
      query: 'q', queryFingerprint: 'q', targetRefs: [], status: 'running',
    });
    await registryStore.registerCandidate(candidate('cand-1', 'act-1'));

    await expect(registryStore.registerCandidate(candidate('cand-1', 'act-2', {
      researchSessionId: 'rs-2',
    }))).rejects.toBeInstanceOf(registryStore.CandidateRefCollisionError);

    expect((await registryStore.candidateByRef('rs-1', 'cand-1'))?.actionId).toBe('act-1');
    expect(await registryStore.candidateByRef('rs-2', 'cand-1')).toBeNull();
  });

  it('seenResultIds 派生正确', async () => {
    await seedSession();
    await seedAttempt();
    await registryStore.registerCandidate(candidate('cand-1', 'act-1', { resultId: 'r1' }));
    await registryStore.registerCandidate(candidate('cand-2', 'act-1', { resultId: 'r2' }));
    expect(await registryStore.seenResultIds('rs-1')).toEqual(new Set(['r1', 'r2']));
  });
});

describe('transcriptStore · 逐轮 upsert 幂等', () => {
  it('同 (session, turn, ordinal) 重放不产生重复行，payload 以后写为准', async () => {
    await seedSession();
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(0, [
      { toolUseId: 'tu-1', tool: 'search_books', input: { query: 'a' } },
    ]));
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(0, [
      { toolUseId: 'tu-1', tool: 'search_books', input: { query: 'b' } },
    ]));
    const transcript = await transcriptStore.loadTranscript('rs-1');
    expect(transcript).toHaveLength(1);
    const entry = transcript[0];
    if (entry.kind !== 'assistant') throw new Error('expected assistant entry');
    expect(entry.toolCalls[0].input.query).toBe('b');
  });

  it('loadTranscript 按 (turn_index, ordinal) 排序', async () => {
    await seedSession();
    await transcriptStore.upsertTranscriptEntry('rs-1', {
      kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-1', content: 'r1',
    });
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(1, []));
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(0, [
      { toolUseId: 'tu-1', tool: 'search_books', input: {} },
    ]));
    const transcript = await transcriptStore.loadTranscript('rs-1');
    expect(transcript.map(e => [e.turnIndex, e.ordinal])).toEqual([[0, 0], [0, 1], [1, 0]]);
  });

  it('坏行（JSON 解不开）→ 抛 TranscriptCorruptionError，日志带 session/turn/ordinal 定位', async () => {
    await seedSession();
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(0, [
      { toolUseId: 'tu-1', tool: 'search_books', input: {} },
    ]));
    const db = holder.db as { execute: (sql: string, params?: unknown[]) => Promise<unknown> };
    await db.execute("UPDATE agent_research_transcript SET payload = '{坏JSON' WHERE ordinal = 0", []);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(transcriptStore.loadTranscript('rs-1'))
        .rejects.toBeInstanceOf(transcriptStore.TranscriptCorruptionError);
      expect(errorSpy).toHaveBeenCalledWith('[agentV2] transcript 行损坏', {
        researchSessionId: 'rs-1', turnIndex: 0, ordinal: 0,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('坏行（能 parse 但形状不符协议）→ 同样 fail closed，不静默丢行', async () => {
    await seedSession();
    await transcriptStore.upsertTranscriptEntry('rs-1', {
      kind: 'tool_result', turnIndex: 3, ordinal: 2, toolUseId: 'tu-1', content: 'r1',
    });
    const db = holder.db as { execute: (sql: string, params?: unknown[]) => Promise<unknown> };
    // 合法 JSON、kind 也对，但缺 content——旧实现会原样喂进 assembleMessages 拼出畸形消息
    await db.execute(
      'UPDATE agent_research_transcript SET payload = ? WHERE ordinal = 2',
      [JSON.stringify({ kind: 'tool_result', turnIndex: 3, ordinal: 2, toolUseId: 'tu-1' })],
    );

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(transcriptStore.loadTranscript('rs-1'))
        .rejects.toBeInstanceOf(transcriptStore.TranscriptCorruptionError);
      expect(errorSpy).toHaveBeenCalledWith('[agentV2] transcript 行损坏', {
        researchSessionId: 'rs-1', turnIndex: 3, ordinal: 2,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('DB 层错误（SELECT 抛错）仍降级返回 []——「读不到」不等于「数据坏了」', async () => {
    await seedSession();
    const realDb = holder.db as { select: unknown };
    holder.db = {
      ...(realDb as object),
      select: async () => { throw new Error('database is locked'); },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await transcriptStore.loadTranscript('rs-1')).toEqual([]);
    } finally {
      warnSpy.mockRestore();
      holder.db = realDb;
    }
  });

  it('turnCount 随 transcript 落库正确派生（deriveBudgetState）', async () => {
    await seedSession();
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(0, []));
    await transcriptStore.upsertTranscriptEntry('rs-1', assistantEntry(2, []));
    const state = await registryStore.deriveBudgetState('rs-1');
    expect(state.turnCount).toBe(3);
  });
});
