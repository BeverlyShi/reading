/**
 * toolExecutor.test.ts — 检索工具执行器（BEV-371）
 *
 * mock 手法同 registryStore.test.ts：agentDb() 换成 node:sqlite 后端跑真实迁移，
 * registry 依赖走真实 registryStore 函数；检索深度（searchBooks/searchWeb）用桩，
 * 隔离出「过闸 → claim → 执行 → 登记 → settle → 聚合」这条链路本身的正确性。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../db';

const holder = vi.hoisted(() => ({ db: null as unknown }));
// BEV-380：短书全文交付分支需要 content_raw，真实实现在非 Tauri 环境恒返回 ''——
// 桩掉整个模块，按需在个别用例里喂短文本触发短书分支，其余用例保持默认 ''（长书分支，
// 与 mock 前行为一致，不影响既有断言）。
const contentRawMock = vi.hoisted(() => ({ getContentRawText: vi.fn(async (_id: string) => '') }));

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
vi.mock('../../contentRawService', () => ({ getContentRawText: contentRawMock.getContentRawText }));

// P1-3a：交付层长度/截断打点（researcher_delivery）——只 spy 这一个函数，其余（如
// traceV2ToolGate）走真实实现，行为与既有用例一致（sinkEnabled() 在非 Tauri 环境恒 false，
// 早已是无害空调用，见 aiChatTraceSinkV2.test.ts）。
const traceSpies = vi.hoisted(() => ({ traceV2ResearcherDelivery: vi.fn() }));
vi.mock('../traceAdapter', async (orig) => {
  const actual = await orig<typeof import('../traceAdapter')>();
  return { ...actual, ...traceSpies };
});

import { registryStore, conversationStore } from '../persistence';
import {
  executeSearchTurn,
  rejectNotStarted,
  type ExecuteTurnCall,
  type ToolExecutorDeps,
} from '../research/toolExecutor';
import { actionIdFor } from '../research/actionId';
import { searchBooks } from '../research/tools/searchBooks';
import { renderSearchToolResult } from '../research/loopMessages';
import {
  MAX_BATCH_CONCURRENCY,
  NOTE_MAX_CHARS_PER_CANDIDATE,
  NOTE_TOTAL_BUDGET_CHARS,
  TRANSCRIPT_CALL_MAX_CHARS,
  TRANSCRIPT_RESULT_MAX_CHARS,
} from '../research/limits';
import { TOTAL_DELIVERY_BUDGET_CHARS } from '../research/tools/deliveryContext';
import {
  AGENT_V2_SCHEMA_VERSION,
  assertSearchToolResult,
  type NormalizedBookResult,
  type NormalizedSearchResult,
  type ResearchBudgetLimits,
  type ResearchSessionV2,
  type ResolvedScope,
  type ResourceDescriptor,
  type SourceConstraint,
  type TaskContract,
} from '../protocol';
import type { ParagraphChunk } from '../../../types/mindmap';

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
  contentRawMock.getContentRawText.mockReset();
  contentRawMock.getContentRawText.mockResolvedValue('');
  traceSpies.traceV2ResearcherDelivery.mockClear();
});

const DEFAULT_SCOPE: ResolvedScope = {
  status: 'resolved',
  confidence: 'high',
  targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
};

async function seedSession(
  sessionId: string,
  opts: {
    budgetLimits?: ResearchBudgetLimits;
    scope?: ResolvedScope;
    sourceConstraint?: SourceConstraint;
    evidenceGoal?: TaskContract['evidenceGoal'];
  } = {},
): Promise<ResearchSessionV2> {
  await conversationStore.createConversation({ id: 'conv-1' });
  const contract: TaskContract = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: 'test question',
    resolvedScope: opts.scope ?? DEFAULT_SCOPE,
    sourceConstraint: opts.sourceConstraint ?? { mode: 'none' },
    ...(opts.evidenceGoal ? { evidenceGoal: opts.evidenceGoal } : {}),
    answerRequirements: [],
  };
  const budgetLimits = opts.budgetLimits ?? { searchCalls: 10, pageReads: 5 };
  await registryStore.createResearchSessionV2({
    researchSessionId: sessionId,
    taskId: `task-${sessionId}`,
    conversationId: 'conv-1',
    contract,
    budgetLimits,
  });
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: sessionId,
    taskId: `task-${sessionId}`,
    conversationId: 'conv-1',
    status: 'active',
    contract,
    budgetLimits,
    elapsedMs: 0,
  };
}

function bookHit(id: string, overrides: Partial<NormalizedBookResult> = {}): NormalizedSearchResult {
  const book = {
    bookRef: 'book:b1',
    bookTitle: '《活着》',
    chunkId: id,
    text: `原文-${id}`,
    cfiStart: `epubcfi(/6/4!/${id})`,
    ...overrides,
  };
  return {
    resultRef: `res:book:b1:${id}`,
    actionId: 'n/a',
    questionId: 'loop',
    source: 'book',
    title: '《活着》',
    snippet: `snippet-${id}`,
    // 与底层 searchBooks 适配层同一口径：有 cfiStart 才可引用（BEV-363 决策）
    citable: Boolean(book.cfiStart),
    book,
  };
}

function webHit(url: string): NormalizedSearchResult {
  return {
    resultRef: `res:web:${url}`,
    actionId: 'n/a',
    questionId: 'loop',
    source: 'web',
    title: 'Some Title',
    snippet: 'web snippet',
    citable: true,
    web: { url },
  };
}

interface Deps extends ToolExecutorDeps {
  searchBooksMock: ReturnType<typeof vi.fn>;
  searchWebMock: ReturnType<typeof vi.fn>;
}

function makeDeps(opts: {
  resources?: ResourceDescriptor[];
  webAvailable?: boolean;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webUnavailableFor?: Set<string>;
  throwFor?: Set<string>;
} = {}): Deps {
  const resources = opts.resources ?? [
    { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
  ];
  const searchBooksMock = vi.fn(async (input: { action: { query: string } }) => {
    if (opts.throwFor?.has(input.action.query)) throw new Error('boom');
    return opts.bookResultsByQuery?.[input.action.query] ?? [];
  });
  const searchWebMock = vi.fn(async (action: { query: string }) => {
    if (opts.throwFor?.has(action.query)) throw new Error('boom');
    return {
      results: opts.webResultsByQuery?.[action.query] ?? [],
      unavailable: opts.webUnavailableFor?.has(action.query) ?? false,
    };
  });
  return {
    registry: {
      insertAttempt: registryStore.insertAttempt,
      attemptById: registryStore.attemptById,
      rawResultOf: registryStore.rawResultOf,
      settleAttempt: registryStore.settleAttempt,
      registerCandidate: registryStore.registerCandidate,
      candidateByResultId: registryStore.candidateByResultId,
      candidatesByAction: registryStore.candidatesByAction,
      seenEffectiveFingerprints: registryStore.seenEffectiveFingerprints,
      consumedGapFingerprints: registryStore.consumedGapFingerprints,
      deriveBudgetState: registryStore.deriveBudgetState,
      completedSourceRefs: registryStore.completedSourceRefs,
      candidateByAlias: registryStore.candidateByAlias,
      completedReadPageAttemptByUrl: registryStore.completedReadPageAttemptByUrl,
      knownAliasOrdinals: registryStore.knownAliasOrdinals,
      markSemanticSufficientClosure: registryStore.markSemanticSufficientClosure,
      assessmentViolationOccurred: registryStore.assessmentViolationOccurred,
    },
    resolveResources: async () => resources,
    webAvailable: async () => opts.webAvailable ?? true,
    searchBooks: searchBooksMock,
    searchWeb: searchWebMock,
    readWebpage: async () => null,
    searchBooksMock,
    searchWebMock,
  };
}

const DEFAULT_GAP_ID = 'd1';

/**
 * #16 → #10：search_books/search_web 全轮次（含 Turn 0 的种子检索）结构必填 assessment/gapId，
 * 只有 coverage 的结构 bootstrap（空 query）豁免。本文件绝大多数用例测的是这道闸之外的行为
 * （预算/并发/幂等/交付/去重），所以在这里统一补一份最小 insufficient 自评：默认全批共用同一个
 * gapId 与同一份 assessment，既满足必填闸，也满足「同轮并发必须携带相同 assessment」。
 * 用例显式给了 gapId/assessment 的一律尊重原值；raw=true 用于专测「不带 assessment 会怎样」。
 */
function call(
  toolUseId: string,
  tool: 'search_books' | 'search_web',
  input: Record<string, unknown>,
  ordinal: number,
  opts: { raw?: boolean } = {},
): ExecuteTurnCall {
  const query = typeof input.query === 'string' ? input.query : '';
  if (opts.raw || query === '') return { toolUseId, tool, input, ordinal };
  const gapId = typeof input.gapId === 'string' ? input.gapId : DEFAULT_GAP_ID;
  return {
    toolUseId,
    tool,
    ordinal,
    input: {
      ...input,
      gapId,
      ...(input.assessment === undefined ? { assessment: assessmentFor(gapId) } : {}),
    },
  };
}

/** 最小合法初始自评：单个 required+missing 维度 + insufficient（Turn 0 初始状态校验也认这份） */
function assessmentFor(gapId: string): Record<string, unknown> {
  return {
    answerDimensions: [{ id: gapId, label: gapId, necessity: 'required', status: 'missing', supportingAliases: [] }],
    verdict: 'insufficient',
  };
}

/** 两个缺口的初始自评——同轮并发指向不同 gapId 时必须共用同一份 assessment（#10） */
function twoGapAssessment(): Record<string, unknown> {
  return {
    answerDimensions: [
      { id: 'definition', label: '核心定义', necessity: 'required', status: 'missing', supportingAliases: [] },
      { id: 'symptoms', label: '典型表现', necessity: 'required', status: 'missing', supportingAliases: [] },
    ],
    verdict: 'insufficient',
  };
}

describe('executeSearchTurn · 并行执行与预算', () => {
  it('2 个合法调用并行执行、结果同序返回，budgetRemaining 反映两条都已扣费', async () => {
    const session = await seedSession('rs-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')] },
      webResultsByQuery: { q2: [webHit('http://a.com')] },
    });
    const calls = [
      call('tu-1', 'search_books', { query: 'q1' }, 1),
      call('tu-2', 'search_web', { query: 'q2' }, 2),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(results.map(r => r.toolUseId)).toEqual(['tu-1', 'tu-2']);
    expect(results[0].status).toBe('ok');
    expect(results[1].status).toBe('ok');
    expect(results[0].budgetRemaining.searchCalls).toBe(8);
    expect(results[1].budgetRemaining.searchCalls).toBe(8);

    const state = await registryStore.deriveBudgetState('rs-1');
    expect(state.spentSearchCalls).toBe(2);
  });

  it('第 4 个调用 → concurrency_limit，前 3 个不受影响', async () => {
    const session = await seedSession('rs-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')], q3: [bookHit('c3')] },
    });
    expect(MAX_BATCH_CONCURRENCY).toBe(3);
    const calls = [
      call('tu-1', 'search_books', { query: 'q1' }, 1),
      call('tu-2', 'search_books', { query: 'q2' }, 2),
      call('tu-3', 'search_books', { query: 'q3' }, 3),
      call('tu-4', 'search_books', { query: 'q4' }, 4),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(results[0].status).toBe('ok');
    expect(results[1].status).toBe('ok');
    expect(results[2].status).toBe('ok');
    expect(results[3]).toMatchObject({ status: 'rejected', rejection: { code: 'concurrency_limit' } });

    const state = await registryStore.deriveBudgetState('rs-2');
    expect(state.spentSearchCalls).toBe(3);
  });

  it('单项抛错，兄弟调用不受影响；attempt 落 failed + error_code', async () => {
    const session = await seedSession('rs-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')] },
      throwFor: new Set(['q2']),
    });
    const calls = [
      call('tu-1', 'search_books', { query: 'q1' }, 1),
      call('tu-2', 'search_books', { query: 'q2' }, 2),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(results[0].status).toBe('ok');
    expect(results[1]).toMatchObject({ status: 'failed', rejection: { code: 'search_failed' } });

    const actionId2 = actionIdFor('rs-3', 0, 'search_books', calls[1].input, 2);
    const attempt = await registryStore.attemptById('rs-3', actionId2);
    expect(attempt?.status).toBe('failed');
    expect(attempt?.errorCode).toBe('search_failed');
  });

  it('零命中 → empty，候选为空，budgetRemaining 照带', async () => {
    const session = await seedSession('rs-4', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [] } });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );
    expect(results[0]).toMatchObject({ status: 'empty', candidates: [] });
    expect(results[0].budgetRemaining.searchCalls).toBe(9);
  });
});

describe('executeSearchTurn · 拒绝不扣预算', () => {
  const invalidCases: Array<[string, string, ExecuteTurnCall]> = [
    ['空白 query', 'rs-invalid-blank', call('tu-1', 'search_books', { query: '   ' }, 1)],
    ['坏 JSON 标记', 'rs-invalid-json', {
      ...call('tu-1', 'search_books', {}, 1),
      argumentError: 'invalid_json',
    }],
  ];
  it.each(invalidCases)('%s：invalid_arguments，不执行底层检索且预算不变', async (_label, sessionId, invalidCall) => {
    const session = await seedSession(sessionId, { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps();
    const before = await registryStore.deriveBudgetState(session.researchSessionId);
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [invalidCall] },
      deps,
    );

    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'invalid_arguments' } });
    expect(deps.searchBooksMock).not.toHaveBeenCalled();
    expect(deps.searchWebMock).not.toHaveBeenCalled();
    const after = await registryStore.deriveBudgetState(session.researchSessionId);
    expect(after.spentSearchCalls).toBe(before.spentSearchCalls);
    expect(results[0].budgetRemaining.searchCalls).toBe(10);
  });

  it('scope 违规拒绝：写 rejected attempt，budgetRemaining 不变', async () => {
    const session = await seedSession('rs-5', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const before = await registryStore.deriveBudgetState('rs-5');
    const deps = makeDeps();
    const scopeViolationCalls = [call('tu-1', 'search_books', { query: 'q1', targetRefs: ['book:zzz'] }, 1)];
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: scopeViolationCalls },
      deps,
    );
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'scope_violation' } });
    const after = await registryStore.deriveBudgetState('rs-5');
    expect(after.spentSearchCalls).toBe(before.spentSearchCalls);
    expect(results[0].budgetRemaining.searchCalls).toBe(10);

    const actionId = actionIdFor('rs-5', 0, 'search_books', scopeViolationCalls[0].input, 1);
    const attempt = await registryStore.attemptById('rs-5', actionId);
    expect(attempt?.status).toBe('rejected');
    expect(attempt?.errorCode).toBe('scope_violation');
  });
});

describe('executeSearchTurn · Evidence Assessment 门禁（P0-3）', () => {
  function assessmentOf(overrides: {
    status?: 'supported' | 'missing';
    necessity?: 'required' | 'optional';
    verdict?: 'sufficient_complete' | 'sufficient_partial' | 'insufficient';
    supportingAliases?: string[];
  } = {}) {
    return {
      answerDimensions: [{
        id: 'definition',
        label: '核心定义',
        necessity: overrides.necessity ?? 'required',
        status: overrides.status ?? 'missing',
        supportingAliases: overrides.supportingAliases ?? [],
      }],
      verdict: overrides.verdict ?? 'insufficient',
    };
  }

  it('supportingAliases 引用未登记别名 → invalid_assessment_alias，不消耗预算', async () => {
    const session = await seedSession('rs-assess-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { seed: [] } });
    // #10：Turn 0 的非空 supportingAliases 由更早的初始状态闸接管（invalid_initial_assessment），
    // 这条专测 P0-3 的别名真实性闸，所以放在种子轮之后的第 1 轮。
    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-seed', 'search_books', { query: 'seed' }, 1)] },
      deps,
    );
    const before = await registryStore.deriveBudgetState('rs-assess-1');
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [call('tu-1', 'search_books', {
          query: 'q1',
          gapId: 'definition',
          assessment: assessmentOf({ supportingAliases: ['src_1'] }),
        }, 1)],
      },
      deps,
    );
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'invalid_assessment_alias' } });
    const after = await registryStore.deriveBudgetState('rs-assess-1');
    expect(after.spentSearchCalls).toBe(before.spentSearchCalls);
  });

  it('全部 required 已 supported 仍请求继续检索 → all_required_supported 拒绝，落 closureReason=semantic_sufficient', async () => {
    const session = await seedSession('rs-assess-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { seed: [bookHit('c1')] } });
    // 先跑一轮真正的检索登记出 src_1，knownAliasOrdinals 才认得这个别名
    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-seed', 'search_books', { query: 'seed' }, 1)] },
      deps,
    );
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [call('tu-2', 'search_books', {
          query: 'q2',
          // #16：presence 闸只要求 gapId 非空——语义闸仍会先判 all_required_supported
          // （checkAssessmentForSearchCall 的 allRequiredSupported 早于 gapId 有效性判定）。
          gapId: 'definition',
          assessment: assessmentOf({ status: 'supported', supportingAliases: ['src_1'], verdict: 'sufficient_complete' }),
        }, 1)],
      },
      deps,
    );
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'all_required_supported' } });
    const persisted = await registryStore.loadResearchSessionV2('rs-assess-2');
    expect(persisted?.closureReason).toBe('semantic_sufficient');
  });

  it('closureReason 已被 Guard 占用（预算维度）时不被 all_required_supported 覆盖', async () => {
    const session = await seedSession('rs-assess-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { seed: [bookHit('c1')] } });
    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-seed', 'search_books', { query: 'seed' }, 1)] },
      deps,
    );
    await registryStore.markForcedClosure('rs-assess-3', 'max_search_calls');
    await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [call('tu-2', 'search_books', {
          query: 'q2',
          // #16：presence 闸只要求 gapId 非空——语义闸仍会先判 all_required_supported
          // （checkAssessmentForSearchCall 的 allRequiredSupported 早于 gapId 有效性判定）。
          gapId: 'definition',
          assessment: assessmentOf({ status: 'supported', supportingAliases: ['src_1'], verdict: 'sufficient_complete' }),
        }, 1)],
      },
      deps,
    );
    const persisted = await registryStore.loadResearchSessionV2('rs-assess-3');
    expect(persisted?.closureReason).toBe('search_budget');
  });

  it('gapId 合法且别名真实登记 → 正常放行并执行检索', async () => {
    const session = await seedSession('rs-assess-4', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { seed: [bookHit('c1')], q2: [bookHit('c2')] } });
    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-seed', 'search_books', { query: 'seed' }, 1)] },
      deps,
    );
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [call('tu-2', 'search_books', {
          query: 'q2',
          gapId: 'definition',
          assessment: assessmentOf({ status: 'missing', supportingAliases: ['src_1'] }),
        }, 1)],
      },
      deps,
    );
    expect(results[0].status).toBe('ok');
  });
});

describe('executeSearchTurn · 阶段4 搜索动作参数', () => {
  it('搜索不携带 assessment，只有动作参数也可执行', async () => {
    const session = await seedSession('rs-req-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const results = await executeSearchTurn(
      { session, turnIndex: 1, calls: [call('tu-1', 'search_books', {
        query: 'q1', targetRefs: [], gapId: 'd1',
      }, 1)] },
      deps,
    );
    expect(results[0]).toMatchObject({ status: 'ok' });
    expect(results[0].candidates).toHaveLength(1);
  });

  it('coverage 结构 bootstrap 仍允许空 query', async () => {
    const session = await seedSession('rs-req-5b', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      evidenceGoal: 'coverage',
    });
    const deps = makeDeps({ bookResultsByQuery: { '': [bookHit('c1')] } });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-bootstrap', 'search_books', { query: '', targetRefs: ['book:b1'] }, 1)] },
      deps,
    );
    expect(results[0].status).toBe('ok');
  });

  it('崩溃重放：同一已完成调用不重复执行或扣预算', async () => {
    const session = await seedSession('rs-req-6', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1', targetRefs: [], gapId: 'd1' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 1, calls }, deps);
    expect(first[0]).toMatchObject({ status: 'ok' });

    // 模拟崩溃重放：同一 turnIndex/同一 calls 重跑，命中幂等 attemptById，直接从登记簿重放
    // 已终态的 rejected attempt——不会重新调用 gateSearchCall，也就不会重复写入违规历史。
    const replayed = await executeSearchTurn({ session, turnIndex: 1, calls }, deps);
    expect(replayed[0]).toMatchObject({ status: 'ok' });
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);
    expect((await registryStore.deriveBudgetState('rs-req-6')).spentSearchCalls).toBe(1);
  });
});

// ── #10：同轮 assessment 一致性 + Turn 0 初始状态 ──────────────────────────

describe('executeSearchTurn · 同轮 assessment 一致性（#10 assessment_mismatch）', () => {
  it('同轮两条调用携带不同 assessment → 整批在执行任何检索前被拒，不消耗预算', async () => {
    const session = await seedSession('rs-mismatch-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] } });
    const before = await registryStore.deriveBudgetState('rs-mismatch-1');
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'q1', gapId: 'definition', assessment: assessmentFor('definition') }, 1),
          call('tu-2', 'search_books', { query: 'q2', gapId: 'symptoms', assessment: assessmentFor('symptoms') }, 2),
        ],
      },
      deps,
    );
    expect(results.map(r => r.rejection?.code)).toEqual(['assessment_mismatch', 'assessment_mismatch']);
    expect(deps.searchBooksMock).not.toHaveBeenCalled();
    const after = await registryStore.deriveBudgetState('rs-mismatch-1');
    expect(after.spentSearchCalls).toBe(before.spentSearchCalls);
  });

  it('同一份 assessment 只是维度/别名顺序不同 → 视为一致，正常放行', async () => {
    const session = await seedSession('rs-mismatch-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] } });
    const reversed = {
      answerDimensions: [...(twoGapAssessment().answerDimensions as unknown[])].reverse(),
      verdict: 'insufficient',
    };
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'q1', gapId: 'definition', assessment: twoGapAssessment() }, 1),
          call('tu-2', 'search_books', { query: 'q2', gapId: 'symptoms', assessment: reversed }, 2),
        ],
      },
      deps,
    );
    expect(results.map(r => r.status)).toEqual(['ok', 'ok']);
  });
});

describe('executeSearchTurn · Turn 0 初始 assessment（#10 invalid_initial_assessment）', () => {
  function initialAssessment(overrides: {
    status?: 'supported' | 'missing';
    supportingAliases?: string[];
    verdict?: 'sufficient_complete' | 'sufficient_partial' | 'insufficient';
  } = {}) {
    return {
      answerDimensions: [
        { id: 'definition', label: '核心定义', necessity: 'required', status: 'missing', supportingAliases: [] },
        {
          id: 'symptoms',
          label: '典型表现',
          necessity: 'required',
          status: overrides.status ?? 'missing',
          supportingAliases: overrides.supportingAliases ?? [],
        },
      ],
      verdict: overrides.verdict ?? 'insufficient',
    };
  }

  async function runTurnZero(sessionId: string, assessment: Record<string, unknown>) {
    const session = await seedSession(sessionId, { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1', gapId: 'definition', assessment }, 1)] },
      deps,
    );
    return { results, deps };
  }

  it('全 missing + aliases 为空 + insufficient → 放行', async () => {
    const { results } = await runTurnZero('rs-init-ok', initialAssessment());
    expect(results[0].status).toBe('ok');
  });

  it('出现 status=supported 的维度 → invalid_initial_assessment，不执行检索', async () => {
    const { results, deps } = await runTurnZero('rs-init-1', initialAssessment({ status: 'supported' }));
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'invalid_initial_assessment' } });
    expect(deps.searchBooksMock).not.toHaveBeenCalled();
  });

  it('supportingAliases 非空 → invalid_initial_assessment', async () => {
    const { results } = await runTurnZero('rs-init-2', initialAssessment({ supportingAliases: ['src_1'] }));
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'invalid_initial_assessment' } });
  });

  it('verdict 不是 insufficient → invalid_initial_assessment', async () => {
    const { results } = await runTurnZero('rs-init-3', initialAssessment({ verdict: 'sufficient_partial' }));
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'invalid_initial_assessment' } });
  });

  it('gapId 未指向 required+missing 维度 → gap_not_open（既有语义闸）', async () => {
    const session = await seedSession('rs-init-4', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [call('tu-1', 'search_books', { query: 'q1', gapId: 'nonexistent', assessment: initialAssessment() }, 1)],
      },
      deps,
    );
    expect(results[0]).toMatchObject({ status: 'rejected', rejection: { code: 'gap_not_open' } });
  });

  it('Turn 0 全部被拒不死锁：Turn 1 重新带齐合法 assessment 即可正常检索', async () => {
    const session = await seedSession('rs-init-5', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] } });
    const turn0 = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [call('tu-1', 'search_books', {
          query: 'q1', gapId: 'definition', assessment: initialAssessment({ verdict: 'sufficient_partial' }),
        }, 1)],
      },
      deps,
    );
    expect(turn0[0]).toMatchObject({ status: 'rejected', rejection: { code: 'invalid_initial_assessment' } });

    const turn1 = await executeSearchTurn(
      { session, turnIndex: 1, calls: [call('tu-2', 'search_books', { query: 'q2', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(turn1[0].status).toBe('ok');
    expect(turn1[0].candidates).toHaveLength(1);
    // 被拒的 Turn 0 不占预算，也不触发 assessment_required 的一次性豁免
    expect(await registryStore.assessmentViolationOccurred('rs-init-5')).toBe(false);
  });
});

describe('executeSearchTurn · evidence-gap 去重（P1-1，BEV-368 §8.7；#10 改为轮级）', () => {
  it('同 gap 第 2 个研究轮允许改写 query 补证，第 3 个研究轮才 duplicate_evidence_gap', async () => {
    const session = await seedSession('rs-gap-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')], q3: [bookHit('c3')] },
    });
    const first = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(first[0].status).toBe('ok');

    const second = await executeSearchTurn(
      { session, turnIndex: 1, calls: [call('tu-2', 'search_books', { query: 'q2', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(second[0].status).toBe('ok');

    const third = await executeSearchTurn(
      { session, turnIndex: 2, calls: [call('tu-3', 'search_books', { query: 'q3', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(third[0]).toMatchObject({ status: 'rejected', rejection: { code: 'duplicate_evidence_gap' } });
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(2);
  });

  it('同轮同 gap 多条不同 query 全部放行，且只占用一个研究轮配额', async () => {
    const session = await seedSession('rs-gap-1b', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { qa: [bookHit('c1')], qb: [bookHit('c2')], qc: [bookHit('c3')], qd: [bookHit('c4')] },
    });
    const turn0 = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'qa', gapId: 'definition' }, 1),
          call('tu-2', 'search_books', { query: 'qb', gapId: 'definition' }, 2),
          call('tu-3', 'search_books', { query: 'qc', gapId: 'definition' }, 3),
        ],
      },
      deps,
    );
    expect(turn0.map(r => r.status)).toEqual(['ok', 'ok', 'ok']);

    // 同轮三条只算一轮 → 下一轮仍可就同一 gap 补证（第 3 轮才会被拒）
    const turn1 = await executeSearchTurn(
      { session, turnIndex: 1, calls: [call('tu-4', 'search_books', { query: 'qd', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(turn1[0].status).toBe('ok');
  });

  it('同轮同 gap 完全相同的 query：第二条仍被 attempt 指纹拒（duplicate_query）', async () => {
    const session = await seedSession('rs-gap-1c', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { qa: [bookHit('c1')] } });
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'qa', gapId: 'definition' }, 1),
          call('tu-2', 'search_books', { query: 'qa', gapId: 'definition' }, 2),
        ],
      },
      deps,
    );
    expect(results[0].status).toBe('ok');
    expect(results[1]).toMatchObject({ status: 'rejected', rejection: { code: 'duplicate_query' } });
  });

  it('同轮跨工具：书内与联网各自独立计数（search_web 的范围恒为空）', async () => {
    const session = await seedSession('rs-gap-1d', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { qa: [bookHit('c1')], qc: [bookHit('c3')] },
      webResultsByQuery: { qb: [webHit('http://a.com')], qd: [webHit('http://b.com')] },
    });
    const turn0 = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'qa', gapId: 'definition' }, 1),
          call('tu-2', 'search_web', { query: 'qb', gapId: 'definition' }, 2),
        ],
      },
      deps,
    );
    expect(turn0.map(r => r.status)).toEqual(['ok', 'ok']);

    // 两个工具各自占用 1 轮，互不挤占——第 2 轮两边都还能再来一次
    const turn1 = await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [
          call('tu-3', 'search_books', { query: 'qc', gapId: 'definition' }, 1),
          call('tu-4', 'search_web', { query: 'qd', gapId: 'definition' }, 2),
        ],
      },
      deps,
    );
    expect(turn1.map(r => r.status)).toEqual(['ok', 'ok']);
  });

  it('同 gap 换 targetRefs → 放行（范围变化属实质变化）', async () => {
    const resources = [
      { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'book:b2', label: '《许三观卖血记》', kind: 'book' as const, availability: 'available' as const },
    ];
    const session = await seedSession('rs-gap-2', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      scope: {
        status: 'resolved',
        confidence: 'high',
        targets: [
          { type: 'named_book', ref: 'book:b1', label: '《活着》' },
          { type: 'named_book', ref: 'book:b2', label: '《许三观卖血记》' },
        ],
      },
    });
    const deps = makeDeps({ resources, bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] } });
    const first = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [call('tu-1', 'search_books', { query: 'q1', gapId: 'definition', targetRefs: ['book:b1'] }, 1)],
      },
      deps,
    );
    expect(first[0].status).toBe('ok');

    const second = await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [call('tu-2', 'search_books', {
          query: 'q2', gapId: 'definition', targetRefs: ['book:b2'], assessment: assessmentFor('definition'),
        }, 1)],
      },
      deps,
    );
    expect(second[0].status).toBe('ok');
  });

  it('不同 gap 词汇相近互不误杀（definition vs symptoms）', async () => {
    const session = await seedSession('rs-gap-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { 'Busy Brain 定义': [bookHit('c1')], 'Busy Brain 症状': [bookHit('c2')] },
    });
    const first = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'Busy Brain 定义', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(first[0].status).toBe('ok');

    const second = await executeSearchTurn(
      {
        session, turnIndex: 1,
        calls: [call('tu-2', 'search_books', {
          query: 'Busy Brain 症状', gapId: 'symptoms', assessment: assessmentFor('symptoms'),
        }, 1)],
      },
      deps,
    );
    expect(second[0].status).toBe('ok');
  });

  it('不同 gap 各自独立占用轮次：同轮两个 gap 都放行，互不挤占', async () => {
    const session = await seedSession('rs-gap-4', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] } });
    const results = await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', {
            query: 'q1',
            gapId: 'definition',
            assessment: twoGapAssessment(),
          }, 1),
          call('tu-2', 'search_books', {
            query: 'q2',
            gapId: 'symptoms',
            assessment: twoGapAssessment(),
          }, 2),
        ],
      },
      deps,
    );
    expect(results.map(r => r.status)).toEqual(['ok', 'ok']);
  });

  it('同轮重放不自撞：命中幂等直接重放，不误判 duplicate_evidence_gap', async () => {
    const session = await seedSession('rs-gap-5', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1', gapId: 'definition' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(first[0].status).toBe('ok');
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);

    // 同一轮、同一批调用重跑（模拟崩溃重放）：命中幂等 attemptById，直接从登记簿重放，
    // 不会重新过闸、更不会被自己刚消耗的 gap 指纹拦下。
    const second = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(second[0].status).toBe('ok');
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);
  });

  it('崩溃恢复后 gap 轮次从库重建：按 turn_index 聚合，同轮多条只算一轮', async () => {
    const session = await seedSession('rs-gap-6', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')], q3: [bookHit('c3')], q4: [bookHit('c4')] },
    });
    await executeSearchTurn(
      {
        session,
        turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'q1', gapId: 'definition' }, 1),
          call('tu-2', 'search_books', { query: 'q2', gapId: 'definition' }, 2),
        ],
      },
      deps,
    );

    // consumedGapFingerprints 每次都现查库、不依赖任何跨调用的内存状态——单独重建一份
    // 依赖对象（不复用 deps 里可能残留的任何本地引用）验证持久化真的落库、可从库重建。
    // 同轮两条调用聚合成同一个 turn_index，只占一轮。
    const rebuiltMap = await registryStore.consumedGapFingerprints('rs-gap-6');
    expect(rebuiltMap.size).toBe(1);
    expect([...rebuiltMap.values()][0]).toEqual(new Set([0]));

    // 第 2 轮仍可补证（两轮上限内）
    const second = await executeSearchTurn(
      { session, turnIndex: 1, calls: [call('tu-3', 'search_books', { query: 'q3', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(second[0].status).toBe('ok');
    // 第 3 轮拒绝——与未中断执行的判定完全一致
    const third = await executeSearchTurn(
      { session, turnIndex: 2, calls: [call('tu-4', 'search_books', { query: 'q4', gapId: 'definition' }, 1)] },
      deps,
    );
    expect(third[0]).toMatchObject({ status: 'rejected', rejection: { code: 'duplicate_evidence_gap' } });
  });

  it('崩溃重放不误算轮次：本轮已落库的兄弟调用不会把当前轮算成「此前占用过」', async () => {
    const session = await seedSession('rs-gap-7', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')], q3: [bookHit('c3')] },
    });
    // turn 0 已占一轮
    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1', gapId: 'definition' }, 1)] },
      deps,
    );
    // turn 1 的第一条落库后「崩溃」；重放时补跑同批的第二条：turn 1 已在库里，但那是当前轮，
    // 不该被算成第二次占用——未中断执行时这两条本就共用同一轮配额。
    await executeSearchTurn(
      { session, turnIndex: 1, calls: [call('tu-2', 'search_books', { query: 'q2', gapId: 'definition' }, 1)] },
      deps,
    );
    const replayed = await executeSearchTurn(
      {
        session,
        turnIndex: 1,
        calls: [
          call('tu-2', 'search_books', { query: 'q2', gapId: 'definition' }, 1),
          call('tu-3', 'search_books', { query: 'q3', gapId: 'definition' }, 2),
        ],
      },
      deps,
    );
    expect(replayed.map(r => r.status)).toEqual(['ok', 'ok']);
  });

  it('coverage bootstrap 三连击互不自撞（无 gapId，各自不同 targetRefs）', async () => {
    const resources = [
      { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'book:b2', label: '《许三观卖血记》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'chapter:b1:ch1', label: '第一章', kind: 'chapter' as const, availability: 'available' as const },
    ];
    const session = await seedSession('rs-gap-bootstrap', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      evidenceGoal: 'coverage',
      scope: {
        status: 'resolved',
        confidence: 'high',
        targets: [
          { type: 'named_book', ref: 'book:b1', label: '《活着》' },
          { type: 'named_book', ref: 'book:b2', label: '《许三观卖血记》' },
        ],
      },
    });
    const deps = makeDeps({
      resources,
      bookResultsByQuery: { '': [bookHit('c1'), bookHit('c2'), bookHit('c3')] },
    });
    const bootstrapCalls = [
      call('tu-coverage-bootstrap-1', 'search_books', { query: '', targetRefs: ['book:b1'] }, 1),
      call('tu-coverage-bootstrap-2', 'search_books', { query: '', targetRefs: ['book:b2'] }, 2),
      call('tu-coverage-bootstrap-3', 'search_books', { query: '', targetRefs: ['chapter:b1:ch1'] }, 3),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls: bootstrapCalls }, deps);
    for (const result of results) {
      expect(result.status).not.toBe('rejected');
    }
  });
});

describe('executeSearchTurn · 幂等恢复', () => {
  it('同 turnIndex/同 calls 重跑：相同 actionId、不重复扣预算、不重复登记 candidate、直接重放', async () => {
    const session = await seedSession('rs-6', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(first[0].status).toBe('ok');
    const alias1 = first[0].candidates[0].alias;
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);

    const stateAfterFirst = await registryStore.deriveBudgetState('rs-6');

    const second = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(second[0].status).toBe('ok');
    expect(second[0].candidates[0].alias).toBe(alias1);
    // 重放不重新检索，也不重新登记候选
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);

    const stateAfterSecond = await registryStore.deriveBudgetState('rs-6');
    expect(stateAfterSecond.spentSearchCalls).toBe(stateAfterFirst.spentSearchCalls);

    const actionId = actionIdFor('rs-6', 0, 'search_books', calls[0].input, 1);
    expect(await registryStore.candidatesByAction('rs-6', actionId)).toHaveLength(1);
  });

  // B2：模拟 action_id 的 32 位哈希碰撞——手工把「B 会话本轮会算出的 actionId」以 A 会话的
  // 身份、终态 completed 落库。旧行为下 B 的 attemptById 会命中这条行，直接重放 A 的候选
  // （静默串号）；加了 session 谓词后 B 查不到它，照常走自己的门禁，而 claim 时的碰撞由
  // insertAttempt 显式抛错，不再伪装成幂等重放。
  it('跨 session actionId 碰撞：不重放他人终态，claim 时显式抛 ActionIdCollisionError', async () => {
    const sessionA = await seedSession('rs-collide-a');
    const sessionB = await seedSession('rs-collide-b');
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });

    // B 本轮将要算出的 actionId，被 A 会话先占住（碰撞）
    const collideCalls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];
    const collidedActionId = actionIdFor(sessionB.researchSessionId, 0, 'search_books', collideCalls[0].input, 1);
    await registryStore.insertAttempt({
      actionId: collidedActionId,
      researchSessionId: sessionA.researchSessionId,
      turnIndex: 0,
      tool: 'search_books',
      query: 'a 会话的 query',
      queryFingerprint: 'fp:a',
      targetRefs: [],
      status: 'completed',
    });
    await registryStore.registerCandidate({
      candidateRef: 'cand_a_only',
      actionId: collidedActionId,
      researchSessionId: sessionA.researchSessionId,
      sourceType: 'book',
      citable: true,
      resultId: 'res:book:b1:a-only',
      snippet: 'A 会话独有的材料',
      sourceFacts: {},
    });

    // B 查不到 A 的行 → 不走终态重放
    expect(await registryStore.attemptById(sessionB.researchSessionId, collidedActionId)).toBeNull();

    await expect(executeSearchTurn(
      { session: sessionB, turnIndex: 0, calls: collideCalls },
      deps,
    )).rejects.toBeInstanceOf(registryStore.ActionIdCollisionError);

    // A 的行与候选原样不动
    const attemptA = await registryStore.attemptById(sessionA.researchSessionId, collidedActionId);
    expect(attemptA?.status).toBe('completed');
    expect(attemptA?.query).toBe('a 会话的 query');
    expect(await registryStore.candidatesByAction(sessionA.researchSessionId, collidedActionId))
      .toHaveLength(1);
    // B 名下没有留下任何候选
    expect(await registryStore.candidatesByAction(sessionB.researchSessionId, collidedActionId))
      .toHaveLength(0);
  });
});

describe('executeSearchTurn · 候选复用与不可引用规则', () => {
  it('同 session 内重复 resultId 复用既有 alias，不新建 candidate', async () => {
    const session = await seedSession('rs-7', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c1')] } });

    const first = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );
    const second = await executeSearchTurn(
      {
        session, turnIndex: 1,
        calls: [call('tu-2', 'search_books', { query: 'q2', gapId: 'd1', assessment: assessmentFor('d1') }, 1)],
      },
      deps,
    );

    expect(first[0].candidates).toHaveLength(1);
    expect(second[0].candidates).toHaveLength(1);
    expect(second[0].candidates[0].alias).toBe(first[0].candidates[0].alias);
  });

  it('复用 + 终态重放组合：重放候选与首跑逐项相等，渲染字节相等（B1-b）', async () => {
    const session = await seedSession('rs-7b', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c1')] } });

    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );
    // 第 2 轮命中同一 resultId：候选复用第 1 轮登记的那一条，本轮 attempt 名下零候选行——
    // 崩溃重放若按 candidatesByAction 重建就会整体丢候选（模型看不到 src_N）。
    const calls = [call('tu-2', 'search_books', { query: 'q2', gapId: 'd1', assessment: assessmentFor('d1') }, 1)];
    const first = await executeSearchTurn({ session, turnIndex: 1, calls }, deps);
    const actionId = actionIdFor('rs-7b', 1, 'search_books', calls[0].input, 1);
    expect(await registryStore.candidatesByAction('rs-7b', actionId)).toHaveLength(0);

    const replayed = await executeSearchTurn({ session, turnIndex: 1, calls }, deps);
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(2); // 重放不重新检索
    expect(replayed[0].status).toBe('ok');
    expect(replayed[0].candidates.map(c => c.alias)).toEqual(first[0].candidates.map(c => c.alias));
    expect(renderSearchToolResult(replayed[0])).toBe(renderSearchToolResult(first[0]));
  });

  it('同一调用的 raw 里同 resultId 出现两次 → 重放逐条镜像两条，不去重（B1-b）', async () => {
    const session = await seedSession('rs-7c', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1'), bookHit('c1')] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(first[0].candidates).toHaveLength(2);
    expect(replayed[0].candidates).toHaveLength(2);
    expect(renderSearchToolResult(replayed[0])).toBe(renderSearchToolResult(first[0]));
  });

  it('book 无 CFI citable=false；web 摘要恒 citable=true（BEV-378）；结果里无任何内部 ID', async () => {
    const session = await seedSession('rs-8', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1', { cfiStart: undefined })] },
      webResultsByQuery: { q2: [webHit('http://a.com')] },
    });
    const results = await executeSearchTurn(
      {
        session, turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'q1' }, 1),
          call('tu-2', 'search_web', { query: 'q2' }, 2),
        ],
      },
      deps,
    );
    expect(results[0].candidates[0].citable).toBe(false);
    expect(results[1].candidates[0].citable).toBe(true);

    const serialized = JSON.stringify(results);
    expect(serialized).not.toMatch(/cand_/);
    expect(serialized).not.toMatch(/cfi/i);
    expect(serialized).not.toContain('actionId');
  });

  it('web 摘要候选 origin=search（BEV-378：注册时的检索摘要来历标记）', async () => {
    const session = await seedSession('rs-8b', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { q1: [webHit('http://a.com')] } });
    const originCalls = [call('tu-1', 'search_web', { query: 'q1' }, 1)];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls: originCalls }, deps);
    expect(results[0].candidates[0].citable).toBe(true);
    expect(results[0].candidates[0].origin).toBe('search');

    const actionId = actionIdFor('rs-8b', 0, 'search_web', originCalls[0].input, 1);
    const stored = await registryStore.candidatesByAction('rs-8b', actionId);
    expect(stored[0].origin).toBe('search');
  });
});

describe('executeSearchTurn · read_page 分派（BEV-373）', () => {
  function readPageCall(toolUseId: string, alias: string, ordinal: number): ExecuteTurnCall {
    return { toolUseId, tool: 'read_page', input: { alias }, ordinal };
  }

  it('read_page 结果写入正确 index，产出 origin=read_page 的段落（BEV-378：检索摘要本就 citable=true）', async () => {
    const session = await seedSession('rs-10', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { 光合作用: [webHit('http://a.com')] } });

    const searchResults = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_web', { query: '光合作用' }, 1)] },
      deps,
    );
    const summaryAlias = searchResults[0].candidates[0].alias;
    expect(searchResults[0].candidates[0].citable).toBe(true);
    expect(searchResults[0].candidates[0].origin).toBe('search');

    deps.readWebpage = async () => ({
      content: [
        '光合作用是植物利用光能将二氧化碳和水转化为有机物并释放氧气的过程，'
          + '这一过程主要发生在叶绿体中，光合作用效率受光照强度和温度影响很大。',
        '这道菜的做法并不复杂，先将食材切块焯水，再下锅翻炒调味即可，关键是掌握好火候。',
      ].join('\n\n'),
      truncated: false,
    });

    const results = await executeSearchTurn(
      {
        session, turnIndex: 1,
        calls: [
          call('tu-2', 'search_books', { query: 'q2', gapId: 'd1', assessment: assessmentFor('d1') }, 1),
          readPageCall('tu-3', summaryAlias, 2),
        ],
      },
      deps,
    );

    expect(results.map(r => r.toolUseId)).toEqual(['tu-2', 'tu-3']);
    expect(results[1].status).toBe('ok');
    expect(results[1].candidates[0].citable).toBe(true);
    expect(results[1].candidates[0].origin).toBe('read_page');

    const budget = await registryStore.deriveBudgetState('rs-10');
    expect(budget.spentPageReads).toBe(1);
  });

  it('并发上限在检索与 read_page 之间共享：混合批次第 4 个仍是 concurrency_limit', async () => {
    const session = await seedSession('rs-11', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
      webResultsByQuery: { q3: [webHit('http://b.com')] },
    });

    const seedTurn = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-seed', 'search_web', { query: 'q3' }, 1)] },
      deps,
    );
    const alias = seedTurn[0].candidates[0].alias;

    const calls: ExecuteTurnCall[] = [
      // #10：同轮并发的检索调用必须共用同一份 assessment，两个 gapId 各指向其中一个维度
      call('tu-1', 'search_books', { query: 'q1', gapId: 'definition', assessment: twoGapAssessment() }, 1),
      call('tu-2', 'search_books', { query: 'q2', gapId: 'symptoms', assessment: twoGapAssessment() }, 2),
      readPageCall('tu-3', alias, 3),
      readPageCall('tu-4', alias, 4),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 1, calls }, deps);

    expect(results[0].status).toBe('ok');
    expect(results[1].status).toBe('ok');
    expect(results[2].status).not.toBe('rejected');
    expect(results[3]).toMatchObject({ status: 'rejected', rejection: { code: 'concurrency_limit' } });
  });
});

describe('executeSearchTurn · 取消', () => {
  it('signal 已中止：未完成项落库为 failed，函数正常返回（不抛出）', async () => {
    const session = await seedSession('rs-9', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const controller = new AbortController();
    controller.abort();

    const abortCalls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: abortCalls, signal: controller.signal },
      deps,
    );

    expect(results[0]).toMatchObject({ status: 'failed', rejection: { code: 'timeout' } });
    const actionId = actionIdFor('rs-9', 0, 'search_books', abortCalls[0].input, 1);
    const attempt = await registryStore.attemptById('rs-9', actionId);
    expect(attempt?.status).toBe('failed');
  });
});

function directReadBookHit(id: string): NormalizedSearchResult {
  return {
    ...bookHit(id),
    directRead: true,
    sourceCoverage: {
      sourceRef: 'book:b1',
      coverage: 'complete',
      reason: 'full_text_loaded',
    },
  };
}

function directReadWebHit(url: string): NormalizedSearchResult {
  return { ...webHit(url), directRead: true };
}

describe('executeSearchTurn · 直读命中 notice（BEV-377 P0-1）', () => {
  it('全部命中都 directRead=true → 附加 notice', async () => {
    const session = await seedSession('rs-12', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [directReadBookHit('c1'), directReadBookHit('c2')] },
    });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );
    expect(results[0].status).toBe('ok');
    expect(results[0].notice).toBeDefined();
    expect(results[0].notice).toContain('不代表其他来源已完成');
    expect(results[0].sourceCoverage).toEqual([{
      sourceRef: 'book:b1',
      coverage: 'complete',
      reason: 'full_text_loaded',
    }]);
  });

  it('混合命中（部分直读部分检索）→ 不附加 notice', async () => {
    const session = await seedSession('rs-13', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1'), directReadBookHit('c2')] },
    });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );
    expect(results[0].status).toBe('ok');
    expect(results[0].notice).toBeUndefined();
    expect(results[0].sourceCoverage).toEqual([{
      sourceRef: 'book:b1',
      coverage: 'complete',
      reason: 'full_text_loaded',
    }]);
  });

  it('非直读命中 → 不附加 notice', async () => {
    const session = await seedSession('rs-14', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );
    expect(results[0].status).toBe('ok');
    expect(results[0].notice).toBeUndefined();
  });

  it('code review 修复 4：search_web 命中 directRead=true → 仍不附加 notice（守卫仅认 search_books）', async () => {
    const session = await seedSession('rs-15', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { q1: [directReadWebHit('http://a.com')] } });
    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_web', { query: 'q1' }, 1)] },
      deps,
    );
    expect(results[0].status).toBe('ok');
    expect(results[0].notice).toBeUndefined();
  });
});

describe('executeSearchTurn · 完整来源重复搜索不耗预算', () => {
  it('首次 directRead 后换 query 搜同来源 → source_exhausted，searchCalls 不增加', async () => {
    const session = await seedSession('rs-source-complete', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const deps = makeDeps({ bookResultsByQuery: { q1: [directReadBookHit('c1')] } });
    await executeSearchTurn({
      session,
      turnIndex: 0,
      calls: [call('tu-1', 'search_books', { query: 'q1', targetRefs: ['book:b1'] }, 1)],
    }, deps);
    const before = await registryStore.deriveBudgetState(session.researchSessionId);
    const repeated = await executeSearchTurn({
      session,
      turnIndex: 1,
      calls: [call('tu-2', 'search_books', { query: 'q2', targetRefs: ['book:b1'] }, 1)],
    }, deps);
    const after = await registryStore.deriveBudgetState(session.researchSessionId);

    expect(repeated[0]).toMatchObject({
      status: 'rejected',
      rejection: { code: 'source_exhausted' },
    });
    expect(after.spentSearchCalls).toBe(before.spentSearchCalls);
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);
  });
});

describe('executeSearchTurn · availability 反映来源耗尽（BEV-386 层 2）', () => {
  it('book_only + 单书 scope 全部直读后再搜 → 结果带 sourcesExhausted:true，渲染 searchAvailability: closure_required', async () => {
    const session = await seedSession('rs-exhausted-avail', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      sourceConstraint: { mode: 'book_only' },
    });
    const deps = makeDeps({ bookResultsByQuery: { q1: [directReadBookHit('c1')] } });
    await executeSearchTurn({
      session,
      turnIndex: 0,
      calls: [call('tu-1', 'search_books', { query: 'q1', targetRefs: ['book:b1'] }, 1)],
    }, deps);

    const repeated = await executeSearchTurn({
      session,
      turnIndex: 1,
      calls: [call('tu-2', 'search_books', { query: 'q2', targetRefs: ['book:b1'] }, 1)],
    }, deps);

    expect(repeated[0].sourcesExhausted).toBe(true);
    const text = renderSearchToolResult(repeated[0]);
    expect(text).toContain('searchAvailability: closure_required');
    // 拒绝消息本身也说"已耗尽"——渲染出来的可用性字段不应再自相矛盾
    expect(text).toContain('source_exhausted');
  });

  it('book_only 会话不管预算余量如何，pageReadAvailability 恒 closure_required（search_web 恒被 source_forbidden 挡死）', async () => {
    const session = await seedSession('rs-book-only-pageread', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      sourceConstraint: { mode: 'book_only' },
    });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    const results = await executeSearchTurn({
      session,
      turnIndex: 0,
      calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)],
    }, deps);

    expect(results[0].pageReadPermanentlyUnavailable).toBe(true);
    expect(renderSearchToolResult(results[0])).toContain('pageReadAvailability: closure_required');
  });

  it('非 book_only 会话 + 来源已耗尽（none 模式）→ 不误报 sourcesExhausted，search_web 仍可能有用', async () => {
    const session = await seedSession('rs-none-not-exhausted', {
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      sourceConstraint: { mode: 'none' },
    });
    const deps = makeDeps({ bookResultsByQuery: { q1: [directReadBookHit('c1')] } });
    await executeSearchTurn({
      session,
      turnIndex: 0,
      calls: [call('tu-1', 'search_books', { query: 'q1', targetRefs: ['book:b1'] }, 1)],
    }, deps);

    const repeated = await executeSearchTurn({
      session,
      turnIndex: 1,
      calls: [call('tu-2', 'search_web', { query: 'q3' }, 1)],
    }, deps);

    expect(repeated[0].sourcesExhausted).toBeUndefined();
    expect(repeated[0].pageReadPermanentlyUnavailable).toBeUndefined();
  });
});

describe('executeSearchTurn · 终态重放重建 contextText/notice（BEV-377 P0-1 重放缺口）', () => {
  it('崩溃窗口重放：completed attempt + 全直读命中 → 重放结果带 notice，且不重新检索', async () => {
    const session = await seedSession('rs-20', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [directReadBookHit('c1'), directReadBookHit('c2')] },
    });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    // 首次执行：settleAttempt 落库（含 rawResult）。此后进程崩溃、tool_result 未落
    // transcript——重启后同 turnIndex/同 calls 重跑即走 buildTerminalReplayResult。
    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(first[0].notice).toBeDefined();

    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);
    expect(replayed[0].status).toBe('ok');
    expect(replayed[0].candidates).toHaveLength(2);
    // 缺口修复点：重放结果与首次执行同样带直读 notice
    expect(replayed[0].notice).toBe(first[0].notice);
    // 重建后的形状仍满足 SearchToolResult 契约
    assertSearchToolResult(replayed[0]);
  });

  it('混合命中重放 → 与首次执行同口径，不附加 notice', async () => {
    const session = await seedSession('rs-21', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1'), directReadBookHit('c2')] },
    });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(replayed[0].status).toBe('ok');
    expect(replayed[0].notice).toBeUndefined();
  });

  it('rawResult 缺失（如旧数据）→ 退化为只重建 candidates，不阻塞重放', async () => {
    const session = await seedSession('rs-22', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [directReadBookHit('c1')] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    const db = holder.db as { execute: (sql: string, params?: unknown[]) => Promise<unknown> };
    await db.execute('UPDATE agent_search_attempts SET raw_result = NULL');

    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(replayed[0].status).toBe('ok');
    expect(replayed[0].candidates).toHaveLength(1);
    expect(replayed[0].notice).toBeUndefined();
  });

  it('search_web 的 completed attempt 重放 → 不捞 rawResult，不附加 notice', async () => {
    const session = await seedSession('rs-23', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { q1: [directReadWebHit('http://a.com')] } });
    const calls = [call('tu-1', 'search_web', { query: 'q1' }, 1)];

    await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(replayed[0].status).toBe('ok');
    expect(replayed[0].notice).toBeUndefined();
  });
});

describe('executeSearchTurn · coverage bootstrap 交付上下文', () => {
  it('全书 structural_sample 只交付 TOC，不附通用全文；普通 semantic_hits 仍附全文', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('<p>短文全文内容。</p>');
    const structural = {
      ...bookHit('intro'),
      coverageContext: '目录：Introduction、Part I、Part II',
      sourceCoverage: {
        sourceRef: 'book:b1',
        coverage: 'partial' as const,
        reason: 'structural_sample' as const,
      },
    };
    const structuralSession = await seedSession('rs-coverage-context', { evidenceGoal: 'coverage' });
    const structuralDeps = makeDeps({ bookResultsByQuery: { '': [structural] } });
    const structuralResults = await executeSearchTurn(
      {
        session: structuralSession,
        turnIndex: 0,
        calls: [call('tu-structural', 'search_books', { query: '' }, 1)],
      },
      structuralDeps,
    );
    expect(structuralResults[0].contextText).toContain('目录：Introduction');
    expect(structuralResults[0].contextText).not.toContain('短文全文内容');
    const structuralReplay = await executeSearchTurn(
      {
        session: structuralSession,
        turnIndex: 0,
        calls: [call('tu-structural', 'search_books', { query: '' }, 1)],
      },
      structuralDeps,
    );
    expect(structuralReplay[0].contextText).toContain('目录：Introduction');
    expect(structuralReplay[0].contextText).not.toContain('短文全文内容');
    expect(structuralDeps.searchBooksMock).toHaveBeenCalledTimes(1);

    const semanticSession = await seedSession('rs-semantic-context');
    const semanticResults = await executeSearchTurn(
      {
        session: semanticSession,
        turnIndex: 0,
        calls: [call('tu-semantic', 'search_books', { query: 'q1' }, 1)],
      },
      makeDeps({ bookResultsByQuery: { q1: [bookHit('semantic')] } }),
    );
    expect(semanticResults[0].contextText).toContain('短文全文内容');
  });
});

describe('executeSearchTurn · search_web topic 透传（validTopic）', () => {
  it('合法 topic 值原样透传给 deps.searchWeb 的 action', async () => {
    const session = await seedSession('rs-30', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { q1: [webHit('http://a.com')] } });
    const calls = [call('tu-1', 'search_web', { query: 'q1', topic: 'finance' }, 1)];

    await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(deps.searchWebMock).toHaveBeenCalledTimes(1);
    const action = deps.searchWebMock.mock.calls[0][0] as unknown as { topic?: string };
    expect(action.topic).toBe('finance');
  });

  it('非法 topic 值 → action.topic 为 undefined', async () => {
    const session = await seedSession('rs-31', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { q1: [webHit('http://a.com')] } });
    const calls = [call('tu-1', 'search_web', { query: 'q1', topic: 'bogus' }, 1)];

    await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    const action = deps.searchWebMock.mock.calls[0][0] as unknown as { topic?: string };
    expect(action.topic).toBeUndefined();
  });

  it('缺省 topic → action.topic 为 undefined', async () => {
    const session = await seedSession('rs-32', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ webResultsByQuery: { q1: [webHit('http://a.com')] } });
    const calls = [call('tu-1', 'search_web', { query: 'q1' }, 1)];

    await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    const action = deps.searchWebMock.mock.calls[0][0] as unknown as { topic?: string };
    expect(action.topic).toBeUndefined();
  });
});

describe('executeSearchTurn · 同轮短文档交付去重（BEV-380）', () => {
  it('同轮两个 search_books 调用命中同一短书（不同 chunk）→ 全文只附一次，另一个渲染短桩', async () => {
    const session = await seedSession('rs-40', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    contentRawMock.getContentRawText.mockImplementation(async (id: string) =>
      id === 'b1' ? '<p>' + '短文全文内容。'.repeat(50) + '</p>' : '',
    );
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const calls = [
      call('tu-1', 'search_books', { query: 'q1' }, 1),
      call('tu-2', 'search_books', { query: 'q2' }, 2),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(results[0].status).toBe('ok');
    expect(results[1].status).toBe('ok');
    const fullTextResult = results.find(r => r.contextText?.includes('以下为《'));
    const stubResult = results.find(r => r.contextText?.includes('本次调用无新增内容'));
    expect(fullTextResult).toBeDefined();
    expect(stubResult).toBeDefined();
    expect(fullTextResult).not.toBe(stubResult);
    expect(fullTextResult!.contextText).toContain('短文全文内容');
    // 短桩不再重复正文
    expect(stubResult!.contextText).not.toContain('短文全文内容');
    // 短桩引用了已交付全文的候选别名
    const fullTextAlias = fullTextResult!.candidates[0].alias;
    expect(stubResult!.contextText).toContain(fullTextAlias);
  });

  it('全文归属由 call 序唯一决定：低位调用拿全文、高位调用拿短桩（B1-b2 顺序装配）', async () => {
    const session = await seedSession('rs-40b', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    contentRawMock.getContentRawText.mockImplementation(async (id: string) =>
      id === 'b1' ? '<p>' + '短文全文内容。'.repeat(50) + '</p>' : '',
    );
    // q1 故意比 q2 慢：并行执行下旧实现会让先跑完的 q2 拿到全文，归属随机
    const slowDeps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const innerSearchBooks = slowDeps.searchBooks;
    slowDeps.searchBooks = async (input) => {
      if (input.action.query === 'q1') await new Promise(resolve => setTimeout(resolve, 20));
      return innerSearchBooks(input);
    };
    const results = await executeSearchTurn(
      {
        session, turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'q1' }, 1),
          call('tu-2', 'search_books', { query: 'q2' }, 2),
        ],
      },
      slowDeps,
    );

    expect(results[0].contextText).toContain('以下为《');
    expect(results[1].contextText).toContain('本次调用无新增内容');
    expect(results[1].contextText).toContain(results[0].candidates[0].alias);
  });

  it('同轮同一 chunk 被两个调用各自命中：不产生两个不同别名（候选认领竞态修复）', async () => {
    const session = await seedSession('rs-41', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c1')] },
    });
    const calls = [
      call('tu-1', 'search_books', { query: 'q1' }, 1),
      call('tu-2', 'search_books', { query: 'q2' }, 2),
    ];
    const results = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(results[0].status).toBe('ok');
    expect(results[1].status).toBe('ok');
    expect(results[0].candidates).toHaveLength(1);
    expect(results[1].candidates).toHaveLength(1);
    // 同一 resultId（同一 chunk）在本轮内复用同一别名，不产生两个不同别名
    expect(results[1].candidates[0].alias).toBe(results[0].candidates[0].alias);
  });
});

describe('executeSearchTurn · 单调用预算（B1-c）', () => {
  /** 登记时 snippet 会截到 TRANSCRIPT_RESULT_MAX_CHARS，这里直接给满长度 */
  function longSnippetHit(id: string): NormalizedSearchResult {
    return { ...bookHit(id), snippet: '正'.repeat(TRANSCRIPT_RESULT_MAX_CHARS) };
  }

  it('单调用超限：先把 contextText 截到剩余额度，snippet 不受影响', async () => {
    const session = await seedSession('rs-budget-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    // 短书全文 → contextText 有实打实的长度（交付层预算封顶 3500）
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '文'.repeat(5000) + '</p>');
    const deps = makeDeps({ bookResultsByQuery: { q1: [longSnippetHit('c1')] } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    expect(results[0].candidates[0].snippet).toHaveLength(TRANSCRIPT_RESULT_MAX_CHARS);
    // 剩余额度与交付层自身上限取小者——单调用上限调大后，卡住 contextText 的是交付层预算。
    expect(results[0].contextText).toHaveLength(
      Math.min(TOTAL_DELIVERY_BUDGET_CHARS, TRANSCRIPT_CALL_MAX_CHARS - TRANSCRIPT_RESULT_MAX_CHARS),
    );
  });

  it('snippet 吃穿上限：contextText 先让干净，仍超限才从末位候选清 snippet', async () => {
    const session = await seedSession('rs-budget-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '文'.repeat(5000) + '</p>');
    // 5 × 2000 = 10000，光候选正文就吃穿单调用上限（真实检索给不出这种输入：
    // SNIPPET_BUDGET_BY_RANK 的上界只有 6100，见 limits.ts 账本）
    const deps = makeDeps({
      bookResultsByQuery: {
        q1: ['c1', 'c2', 'c3', 'c4', 'c5'].map(longSnippetHit),
      },
    });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    // 让位优先级：候选正文 > contextText。正文已经超支，contextText 一个字符都拿不到——
    // 装配阶段额度算出来就是 0，短书全文根本不成型（不白做一遍全书 IO）。
    expect(results[0].contextText).toBeUndefined();
    // 正文自身仍然超限，这才轮到从末位候选往前清 snippet：前排保住，末尾先清
    expect(results[0].candidates[0].snippet).toHaveLength(TRANSCRIPT_RESULT_MAX_CHARS);
    expect(results[0].candidates[4].snippet).toBe(''); // 末位先清
    expect(results[0].candidates[3].snippet).toBe('');
  });

  it('逐调用独立记账：两个调用互不挤占，各自按同一上限裁剪', async () => {
    const session = await seedSession('rs-budget-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({
      bookResultsByQuery: {
        // 4 × 2000 = 8000 > 单调用上限，两个调用各自都要裁掉末位
        q1: ['a1', 'a2', 'a3', 'a4'].map(longSnippetHit),
        q2: ['b1', 'b2', 'b3', 'b4'].map(longSnippetHit),
      },
    });

    const results = await executeSearchTurn(
      {
        session, turnIndex: 0,
        calls: [
          call('tu-1', 'search_books', { query: 'q1' }, 1),
          call('tu-2', 'search_books', { query: 'q2' }, 2),
        ],
      },
      deps,
    );

    // 按整轮总量裁剪时，第二个调用会被第一个挤到几乎全空；逐调用记账下两边形状完全一致
    for (const result of results) {
      expect(result.candidates.map(c => c.snippet.length))
        .toEqual([TRANSCRIPT_RESULT_MAX_CHARS, TRANSCRIPT_RESULT_MAX_CHARS, TRANSCRIPT_RESULT_MAX_CHARS, 0]);
    }
  });

  it('口径锁：交付层预算必须小于单调用上限，否则 contextText 一进来就被二次截断', () => {
    expect(TOTAL_DELIVERY_BUDGET_CHARS).toBeLessThan(TRANSCRIPT_CALL_MAX_CHARS);
  });
});

describe('executeSearchTurn · contextNote 交付预算（P0-3B，BEV-368 §8.4）', () => {
  it('6 候选高长度 note 不挤空正文：note 优先被清，snippet 全部保留', async () => {
    const session = await seedSession('rs-note-budget-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    // 长书分支（content_raw 默认空串）+ 非 Tauri 环境 → 不产出 contextText，
    // 隔离出 note 与 snippet 的记账关系，不受交付层增强干扰。
    const note = 'N'.repeat(NOTE_MAX_CHARS_PER_CANDIDATE); // 6 × 200 = 1200，全部让位给正文
    const rankBudgets = [1400, 1000, 1000, 900, 900, 900]; // 正文合计 6100
    const hits = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map(
      (id, rank) => ({ ...bookHit(id, { contextNote: note }), snippet: 'S'.repeat(rankBudgets[rank]) }),
    );
    const deps = makeDeps({ bookResultsByQuery: { q1: hits } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    expect(results[0].status).toBe('ok');
    expect(results[0].contextText).toBeUndefined();
    // 正文（snippet）在 note 让位后完整保留，一个字符都没被挤掉
    expect(results[0].candidates.map(candidate => candidate.snippet.length)).toEqual(rankBudgets);
    // note 总量被裁到独立上限以内（部分/全部候选的 note 被清空让位）
    const noteTotal = results[0].candidates.reduce((sum, c) => sum + (c.contextNote?.length ?? 0), 0);
    expect(noteTotal).toBeLessThanOrEqual(NOTE_TOTAL_BUDGET_CHARS);
    expect(noteTotal).toBeLessThan(6 * NOTE_MAX_CHARS_PER_CANDIDATE);
    const deliveredTotal = results[0].candidates.reduce(
      (sum, candidate) => sum + candidate.snippet.length + (candidate.contextNote?.length ?? 0),
      results[0].contextText?.length ?? 0,
    );
    expect(deliveredTotal).toBeLessThanOrEqual(TRANSCRIPT_CALL_MAX_CHARS);
  });

  it('note 总量独立封顶 NOTE_TOTAL_BUDGET_CHARS，即便整体仍在单调用上限之内', async () => {
    const session = await seedSession('rs-note-budget-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const note = 'N'.repeat(NOTE_MAX_CHARS_PER_CANDIDATE);
    // 7 条候选 × 200 = 1400 > NOTE_TOTAL_BUDGET_CHARS，但 snippet 很短，
    // snippetTotal + noteTotal + contextText 远低于 TRANSCRIPT_CALL_MAX_CHARS——
    // 验证 note 的独立上限不依赖"整体是否超支"才生效。
    const hits = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'].map(
      id => bookHit(id, { contextNote: note }),
    );
    const deps = makeDeps({ bookResultsByQuery: { q1: hits } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    const noteTotal = results[0].candidates.reduce((sum, c) => sum + (c.contextNote?.length ?? 0), 0);
    expect(noteTotal).toBeLessThanOrEqual(NOTE_TOTAL_BUDGET_CHARS);
  });

  it('note 为 NULL 的旧候选：contextNote 字段不出现，交付行为与改动前一致', async () => {
    const session = await seedSession('rs-note-budget-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    expect(results[0].candidates[0].contextNote).toBeUndefined();
    expect('contextNote' in results[0].candidates[0]).toBe(false);
  });

  it('崩溃恢复：重放结果的 contextNote 与首次交付逐字节一致', async () => {
    const session = await seedSession('rs-note-replay', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const note = 'This passage defines the core concept.';
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1', { contextNote: note })] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    // NOTE_TOTAL_BUDGET_CHARS = 0：note 不再交付给模型，但登记簿原样保留（诊断/trace 用）。
    expect(first[0].candidates[0].contextNote).toBeUndefined();
    const record = await registryStore.candidateByResultId('rs-note-replay', 'res:book:b1:c1');
    expect(record?.contextNote).toBe(note);

    // 模拟崩溃窗口重放：同一 session/turnIndex/calls 重跑，命中 buildTerminalReplayResult，
    // 不重新检索（见 deps.searchBooksMock 调用次数）。
    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1);
    expect(replayed[0].candidates[0].contextNote).toBe(first[0].candidates[0].contextNote);
    expect(renderSearchToolResult(replayed[0])).toBe(renderSearchToolResult(first[0]));
    assertSearchToolResult(replayed[0]);
  });
});

describe('executeSearchTurn · 结构邻接候选（RAG 可引用邻接扩展 P0/P1）', () => {
  /** 锚点 6 条（名次预算 6100）+ 邻接 2 条（2 × 400）= 6900，账本上界见 limits.ts */
  const ANCHOR_BUDGETS = [1400, 1000, 1000, 900, 900, 900];

  function anchorHit(id: string, rank: number): NormalizedSearchResult {
    return {
      ...bookHit(id, { origin: 'search_anchor', contextNote: 'N'.repeat(NOTE_MAX_CHARS_PER_CANDIDATE) }),
      snippet: 'S'.repeat(ANCHOR_BUDGETS[rank]),
    };
  }

  function neighborHit(id: string): NormalizedSearchResult {
    return {
      ...bookHit(id, { origin: 'structural_neighbor', contextNote: 'N'.repeat(NOTE_MAX_CHARS_PER_CANDIDATE) }),
      snippet: 'A'.repeat(400),
    };
  }

  /** 6 锚点 + 2 邻接：searchBooks 层已经装配好的 8 候选 */
  function eightCandidates(): NormalizedSearchResult[] {
    return [
      ...['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map(anchorHit),
      ...['n1', 'n2'].map(neighborHit),
    ];
  }

  it('8 候选：邻接块各拿到独立 alias，总可见字符不超上限，且没有空壳候选', async () => {
    const session = await seedSession('rs-neighbor-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: eightCandidates() } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    const candidates = results[0].candidates;
    expect(candidates).toHaveLength(8);
    expect(new Set(candidates.map(c => c.alias)).size).toBe(8);
    expect(candidates.every(c => c.citable)).toBe(true);
    // 硬性约束：已登记 alias 的候选一律带得出正文——没有"有别名没内容"的空壳
    expect(candidates.every(c => c.snippet.length > 0)).toBe(true);
    expect(candidates.map(c => c.snippet.length)).toEqual([...ANCHOR_BUDGETS, 400, 400]);
    // NOTE_TOTAL_BUDGET_CHARS = 0：note 全清，这 1200 字符正是让给邻接正文的那一份
    expect(candidates.every(c => c.contextNote === undefined)).toBe(true);
    const visible = candidates.reduce(
      (sum, c) => sum + c.snippet.length + (c.contextNote?.length ?? 0),
      results[0].contextText?.length ?? 0,
    );
    expect(visible).toBeLessThanOrEqual(TRANSCRIPT_CALL_MAX_CHARS);
  });

  it('最坏情形：8 候选吃满 6900 + contextText 已成型 → 压 contextText，绝不清候选正文', async () => {
    const session = await seedSession('rs-neighbor-budget-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    // 6900（锚点 6100 + 邻接 800）+ contextText 800 = 7700 > 7000。旧实现的
    // CONTEXT_TEXT_FLOOR_CHARS=800 保底让 contextText 切不下去，于是转头清末位候选的
    // snippet——被清的恰好是刚拿到 alias 的两条邻接候选（空壳）。
    // contextText 用 coverageContext 制造：它不受装配阶段预算约束，是唯一能带着满额正文
    // 一起走到 enforceCallBudget 的 contextText 来源（长书邻接正文在装配时点就被额度挡掉）。
    const hits = eightCandidates();
    hits[0] = { ...hits[0], coverageContext: '构'.repeat(800) };
    const deps = makeDeps({ bookResultsByQuery: { q1: hits } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    const candidates = results[0].candidates;
    expect(candidates).toHaveLength(8);
    // 候选正文一条不缺、一字不少——没有「有 alias 没内容」的空壳
    expect(candidates.every(c => c.snippet.length > 0)).toBe(true);
    expect(candidates.map(c => c.snippet.length)).toEqual([...ANCHOR_BUDGETS, 400, 400]);
    // 让位的是 contextText：被压到候选正文之外的剩余额度（7000 - 6900 = 100）
    expect(results[0].contextText).toHaveLength(TRANSCRIPT_CALL_MAX_CHARS - 6900);
    const visible = candidates.reduce(
      (sum, c) => sum + c.snippet.length + (c.contextNote?.length ?? 0),
      results[0].contextText?.length ?? 0,
    );
    expect(visible).toBe(TRANSCRIPT_CALL_MAX_CHARS);
  });

  it('最坏情形：额度只剩零头时交付层上下文压根不装配（不白做一遍全书 IO）', async () => {
    const session = await seedSession('rs-neighbor-budget-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    // 短书全文本可交付，但 8 条候选正文已占 6900，装配额度只剩 100（< 最小区块阈值）
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '短书正文。'.repeat(100) + '</p>');
    const deps = makeDeps({ bookResultsByQuery: { q1: eightCandidates() } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    expect(results[0].contextText).toBeUndefined();
    expect(results[0].candidates.every(c => c.snippet.length > 0)).toBe(true);
    expect(results[0].candidates.map(c => c.snippet.length)).toEqual([...ANCHOR_BUDGETS, 400, 400]);
  });

  it('8 候选的终态重放与首跑渲染逐字节一致', async () => {
    const session = await seedSession('rs-neighbor-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: eightCandidates() } });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(deps.searchBooksMock).toHaveBeenCalledTimes(1); // 重放不重新检索
    expect(replayed[0].candidates.map(c => c.alias)).toEqual(first[0].candidates.map(c => c.alias));
    expect(renderSearchToolResult(replayed[0])).toBe(renderSearchToolResult(first[0]));
    assertSearchToolResult(replayed[0]);
  });

  it('老 raw_result（book 无 origin 字段）重放不炸，行为与带 origin 时一致', async () => {
    const session = await seedSession('rs-neighbor-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    // bookHit 默认不带 origin——正是 P0 之前落库的 raw_result 形状
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1'), bookHit('c2')] } });
    const calls = [call('tu-1', 'search_books', { query: 'q1' }, 1)];

    const first = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);
    const replayed = await executeSearchTurn({ session, turnIndex: 0, calls }, deps);

    expect(first[0].candidates.map(c => c.alias)).toEqual(['src_1', 'src_2']);
    expect(renderSearchToolResult(replayed[0])).toBe(renderSearchToolResult(first[0]));
  });

  it('分块边界（方案 §10.2）：命中 chunk11 → chunk10/chunk12 成为拥有各自 alias 的独立候选', async () => {
    const session = await seedSession('rs-neighbor-4', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const texts: Record<string, string> = {
      chunk10: 'Busy Brain 指前额叶持续过度激活的神经学状态。',
      chunk11: '这种模式表现为一组彼此关联的日常症状。',
      chunk12: '注意力涣散、焦虑升高、入睡困难，是最常见的三类表现。',
    };
    const chunkOf = (id: string): ParagraphChunk => ({
      id, bookId: 'b1', chapterChunkId: 'cc1', text: texts[id], charCount: texts[id].length,
      cfiStart: `epubcfi(/6/4!/${id})`, cfiEnd: null, seq: Number(id.slice(5)),
      contextText: null, structGroupId: null,
    });
    const deps = makeDeps();
    // 这条用例走**真实** searchBooks（含邻接扩展装配），只桩掉底层检索与邻接查库。
    deps.searchBooks = input => searchBooks(input, {
      searchSimilarChunks: async () => [{ chunk: chunkOf('chunk11'), score: 0.9, chapterTitle: '第一章' }],
      fetchNeighborChunks: async anchorIds => new Map(anchorIds.map(id => [id, [
        { chunk: chunkOf('chunk10'), score: 0, chapterTitle: '第一章' },
        { chunk: chunkOf('chunk12'), score: 0, chapterTitle: '第一章' },
      ]])),
    });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: '三类症状' }, 1)] },
      deps,
    );

    const candidates = results[0].candidates;
    expect(candidates.map(c => c.alias)).toEqual(['src_1', 'src_2', 'src_3']);
    expect(candidates.map(c => c.snippet)).toEqual([texts.chunk11, texts.chunk10, texts.chunk12]);
    expect(candidates.every(c => c.citable)).toBe(true);
    // 三个 chunk 各自一条登记行，引文验真只能在自己的 chunk 原文里做
    const stored = await Promise.all(['chunk11', 'chunk10', 'chunk12'].map(
      id => registryStore.candidateByResultId('rs-neighbor-4', `res:book:b1:${id}`),
    ));
    expect(stored.map(record => (record?.sourceFacts as { chunkId?: string }).chunkId))
      .toEqual(['chunk11', 'chunk10', 'chunk12']);
    expect(new Set(stored.map(record => record?.candidateRef)).size).toBe(3);
  });
});

describe('executeSearchTurn · researcher_delivery 打点（P1-3a）', () => {
  /** 登记时 snippet 会截到 TRANSCRIPT_RESULT_MAX_CHARS，这里直接给满长度 */
  function longSnippetHit(id: string): NormalizedSearchResult {
    return { ...bookHit(id), snippet: '正'.repeat(TRANSCRIPT_RESULT_MAX_CHARS) };
  }

  it('未触发预算截断：candidates 与 contextText 均 truncated=false，长度前后一致', async () => {
    const session = await seedSession('rs-delivery-1', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const deps = makeDeps({ bookResultsByQuery: { q1: [bookHit('c1')] } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    expect(traceSpies.traceV2ResearcherDelivery).toHaveBeenCalledTimes(1);
    const [sessionId, turnIndex, info] = traceSpies.traceV2ResearcherDelivery.mock.calls[0];
    expect(sessionId).toBe('rs-delivery-1');
    expect(turnIndex).toBe(0);
    expect(info).toMatchObject({
      toolUseId: 'tu-1',
      candidates: [{
        alias: results[0].candidates[0].alias,
        snippetOriginalChars: results[0].candidates[0].snippet.length,
        snippetDeliveredChars: results[0].candidates[0].snippet.length,
        snippetTruncated: false,
      }],
      contextTextTruncated: false,
    });
  });

  it('摘录已在 searchBooks 层截断时，trace 保留 source/excerpt 两层长度', async () => {
    const session = await seedSession('rs-delivery-source', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const sourceAware: NormalizedSearchResult = {
      ...bookHit('c1', { contextNote: 'N'.repeat(200) }),
      snippet: 'S'.repeat(1400),
      snippetSourceChars: 1600,
      contextNoteSourceChars: 350,
    };
    const deps = makeDeps({ bookResultsByQuery: { q1: [sourceAware] } });

    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    const [, , info] = traceSpies.traceV2ResearcherDelivery.mock.calls[0];
    expect(info.candidates[0]).toMatchObject({
      snippetOriginalChars: 1600,
      snippetExcerptChars: 1400,
      snippetDeliveredChars: 1400,
      snippetTruncated: true,
      noteOriginalChars: 350,
      noteExcerptChars: 200,
      // NOTE_TOTAL_BUDGET_CHARS = 0（RAG 邻接扩展 P0 预算重排）：登记的注释仍是 200，
      // 但一个字符都不交付给模型——trace 保留两层长度差，正是为了让这件事看得见。
      noteDeliveredChars: 0,
      noteTruncated: true,
    });
  });

  it('contextText 被单调用预算截断：交付长度 < 原始长度，truncated=true', async () => {
    // coverageContext（TOC/结构说明）不受 assembleDeliveryContexts 自身预算约束——长得
    // 离谱时只能靠 enforceCallBudget 兜底截断，这是它唯一真正生效的场景（见 toolExecutor.ts
    // enforceCallBudget 头注释）：普通交付上下文在装配时点已按同一口径算好预算，不会再触发。
    const session = await seedSession('rs-delivery-2', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    const oversizedCoverageHit: NormalizedSearchResult = {
      ...bookHit('c1'),
      coverageContext: '构'.repeat(TRANSCRIPT_CALL_MAX_CHARS + 500),
    };
    const deps = makeDeps({ bookResultsByQuery: { q1: [oversizedCoverageHit] } });

    const results = await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    expect(traceSpies.traceV2ResearcherDelivery).toHaveBeenCalledTimes(1);
    const [, , info] = traceSpies.traceV2ResearcherDelivery.mock.calls[0];
    expect(info.contextTextTruncated).toBe(true);
    expect(info.contextTextDeliveredChars).toBe(results[0].contextText!.length);
    expect(info.contextTextDeliveredChars).toBeLessThan(info.contextTextOriginalChars);
    // snippet 未被这次截断挤占
    expect(info.candidates[0].snippetTruncated).toBe(false);
  });

  it('snippet 被末位候选清空：该候选 snippetTruncated=true，交付长度归零', async () => {
    const session = await seedSession('rs-delivery-3', { budgetLimits: { searchCalls: 10, pageReads: 5 } });
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '文'.repeat(5000) + '</p>');
    // 4 × 2000 = 8000 > 单调用上限，末位候选被清空
    const deps = makeDeps({
      bookResultsByQuery: { q1: ['c1', 'c2', 'c3', 'c4'].map(longSnippetHit) },
    });

    await executeSearchTurn(
      { session, turnIndex: 0, calls: [call('tu-1', 'search_books', { query: 'q1' }, 1)] },
      deps,
    );

    const [, , info] = traceSpies.traceV2ResearcherDelivery.mock.calls[0];
    expect(info.candidates[3].snippetTruncated).toBe(true);
    expect(info.candidates[3].snippetDeliveredChars).toBe(0);
    expect(info.candidates[3].snippetOriginalChars).toBe(TRANSCRIPT_RESULT_MAX_CHARS);
    expect(info.candidates[0].snippetTruncated).toBe(false);
  });
});

describe('rejectNotStarted', () => {
  it('无 session 时的独立拒绝：research_not_started，预算为 0/0', () => {
    const result = rejectNotStarted('tu-1');
    expect(result).toMatchObject({
      toolUseId: 'tu-1',
      status: 'rejected',
      rejection: { code: 'research_not_started' },
      candidates: [],
      budgetRemaining: { searchCalls: 0, pageReads: 0 },
    });
  });
});
