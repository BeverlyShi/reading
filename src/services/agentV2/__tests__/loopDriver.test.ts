/**
 * loopDriver.test.ts — Researcher Loop 驱动器（BEV-372）
 *
 * mock 手法同 toolExecutor.test.ts/registryStore.test.ts：agentDb() 换 node:sqlite 后端跑真实
 * 迁移，registry/transcript 走真实持久层；AgentRepository（task/operation）用
 * InMemoryAgentRepository；模型调用用按调用顺序出牌的 scripted 桩，不打网络。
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
vi.mock('../research/tools/coverageBooks', async (orig) => {
  const actual = await orig<typeof import('../research/tools/coverageBooks')>();
  return {
    ...actual,
    resolveCoverageScope: async <T,>(contract: T): Promise<T> => contract,
  };
});
const traceSpies = vi.hoisted(() => ({
  traceV2SufficiencyGate: vi.fn(),
  traceV2SufficiencyGateSkipped: vi.fn(),
}));
vi.mock('../traceAdapter', async (orig) => {
  const actual = await orig<typeof import('../traceAdapter')>();
  return {
    ...actual,
    traceV2SufficiencyGate: traceSpies.traceV2SufficiencyGate,
    traceV2SufficiencyGateSkipped: traceSpies.traceV2SufficiencyGateSkipped,
  };
});

import { registryStore, transcriptStore, conversationStore } from '../persistence';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type EvidenceAssessment,
  type NormalizedBookResult,
  type NormalizedSearchResult,
  type ProbeDecision,
  type ResourceDescriptor,
  type TaskContract,
  type TranscriptEntry,
} from '../protocol';
import type { AgentEventSink } from '../services';
import type { ToolExecutorDeps } from '../research/toolExecutor';
import { createResearcherLoopService, inferSubmissionOriginFromTranscript, neverStopGuard } from '../research/loopDriver';
import type { LoopGuard, ResearcherLoopDeps } from '../research/loopDriver';
import { closureReasonForGuardDimension } from '../protocol';
import { landTurn } from '../research/loopLand';
import { acquisitionActionKey } from '../research/actionId';
import type { LoopCtx } from '../research/loopTypes';
import type { SufficiencyGateInput, SufficiencyGateService } from '../research/sufficiencyGate';
import { assembleMessages } from '../research/loopMessages';
import { deriveResearchProgress } from '../research/researchProgress';
import type { LlmMessage } from '../../llm/types';
import { searchBooks } from '../research/tools/searchBooks';
import type { BookStructure } from '../research/tools/coverageBooks';
import { chapterRef } from '../protocol';
import type { SemanticSearchHit } from '../../semanticSearchService';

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
  traceSpies.traceV2SufficiencyGate.mockClear();
  traceSpies.traceV2SufficiencyGateSkipped.mockClear();
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
});

// ── 夹具 ─────────────────────────────────────────────────────────────────

const TASK_ID = 'task-1';
const CONVERSATION_ID = 'conv-1';
const SESSION_ID = `research:${TASK_ID}`;

const MIN_CONTRACT: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: 'q',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};

/**
 * #10：Probe 的 Turn 0 种子检索必须携带合法的初始 Evidence Assessment（全 missing /
 * aliases 为空 / verdict=insufficient），同轮多条还必须共用同一份——夹具在这里统一补齐，
 * 与真实 Probe 的输出形状一致，各用例仍只关心自己那点断言。
 */
const RESOLVED_QUESTION = '作者为什么反对经验主义？';
const SEED_GAP_ID = 'd1';
const SEED_ASSESSMENT = {
  answerDimensions: [
    { id: SEED_GAP_ID, label: '回答所需的核心证据', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
} satisfies EvidenceAssessment;

function withSeedAssessment(
  calls: Array<{ toolUseId: string; tool: 'search_books' | 'search_web'; input: Record<string, unknown> }>,
): Array<{ toolUseId: string; tool: 'search_books' | 'search_web'; input: Record<string, unknown> }> {
  return calls.map(c => ({
    ...c,
    input: { gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT, ...c.input },
  }));
}

function investigateDecision(opts: {
  initialSearchCalls?: Array<{ toolUseId: string; tool: 'search_books' | 'search_web'; input: Record<string, unknown> }>;
  evidenceGoal?: 'coverage' | 'relevance';
  complexity?: 'single_point' | 'multi_part';
  initialAssessment?: typeof SEED_ASSESSMENT;
  /** P0-4b：多目标 coverage bootstrap 场景需要 >1 个书籍/章节目标，缺省仍是单本《活着》 */
  targets?: Array<{ type: 'named_book' | 'chapter'; ref: string; label: string }>;
  /** BEV-386：坍缩检测/层 3 场景需要 book_only，缺省仍是既有用例依赖的 'none' */
  sourceConstraint?: { mode: 'none' | 'book_only' | 'web_required' | 'no_retrieval' };
  /**
   * 方案 4c：Probe 给出的首搜 query——Runtime 首搜只用它。缺省沿用 resolvedQuestion 同文，
   * 保持既有用例的 query 断言不变；传 null 表示本变更前落库的 legacy decision（没有该字段）。
   */
  initialQuery?: string | null;
  queryLanguage?: string;
  /** 需要与 initialQuery 区分时才覆盖（如验证元指令文本不进首搜 query） */
  resolvedQuestion?: string;
} = {}): Extract<ProbeDecision, { kind: 'investigate' }> {
  const initialQuery = opts.initialQuery === undefined ? RESOLVED_QUESTION : opts.initialQuery;
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: opts.resolvedQuestion ?? RESOLVED_QUESTION,
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: opts.targets ?? [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    sourceConstraint: opts.sourceConstraint ?? { mode: 'none' },
    evidenceGoal: opts.evidenceGoal ?? 'relevance',
    initialAssessment: opts.initialAssessment ?? SEED_ASSESSMENT,
    ...(opts.complexity ? { complexity: opts.complexity } : {}),
    ...(opts.initialSearchCalls ? { initialSearchCalls: withSeedAssessment(opts.initialSearchCalls) } : {}),
    ...(initialQuery ? { initialQuery } : {}),
    ...(opts.queryLanguage ? { queryLanguage: opts.queryLanguage } : {}),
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
    citable: Boolean(book.cfiStart),
    book,
  };
}

/** BEV-386：短文档直读命中——sourceCoverage.coverage='complete' 是 completedSourceRefs 的判据 */
function directReadBookHit(id: string, overrides: Partial<NormalizedBookResult> = {}): NormalizedSearchResult {
  const hit = bookHit(id, overrides);
  return {
    ...hit,
    directRead: true,
    sourceCoverage: { sourceRef: hit.book?.bookRef ?? 'book:b1', coverage: 'complete', reason: 'full_text_loaded' },
  };
}

interface SetupOptions {
  guard?: LoopGuard;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  resources?: ResourceDescriptor[];
  sufficiencyGate?: SufficiencyGateService;
  resourceLanguage?: 'zh' | 'en';
  /** read_page 的抓取桩：canonical URL → 正文（阶段 2 的 read_page → revision 用例） */
  pageByUrl?: Record<string, { content: string; title?: string }>;
  /** 阶段 5（§3.7）：Coverage Policy 展开 required unit 用的书结构桩 */
  coverageStructure?: (bookId: string) => Promise<BookStructure | null>;
}

async function setup(opts: SetupOptions = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));
  if (opts.resourceLanguage) repository.seedBookLanguage('b1', opts.resourceLanguage);

  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };

  const resources = opts.resources ?? [
    { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
  ];
  const searchBooksCalls: Array<{ query: string; targetRefs?: string[] }> = [];
  const toolExecutor: ToolExecutorDeps = {
    registry: {
      insertAttempt: registryStore.insertAttempt,
      attemptById: registryStore.attemptById,
      rawResultOf: registryStore.rawResultOf,
      settleAttempt: registryStore.settleAttempt,
      registerCandidate: registryStore.registerCandidate,
      candidateByResultId: registryStore.candidateByResultId,
      candidatesByAction: registryStore.candidatesByAction,
      seenEffectiveFingerprints: registryStore.seenEffectiveFingerprints,
      deriveBudgetState: registryStore.deriveBudgetState,
      completedSourceRefs: registryStore.completedSourceRefs,
      candidateByAlias: registryStore.candidateByAlias,
      completedReadPageAttemptByUrl: registryStore.completedReadPageAttemptByUrl,
      // P0-3：Evidence Assessment 的 supportingAliases 合法性校验依赖它判断"已登记别名"；
      // 与生产装配（appEntryV2Assembly.ts）同一实现，未接线时门禁会把任何非空 supportingAliases
      // 都判 invalid_assessment_alias（见 toolExecutor.ts knownAliasOrdinalsLocal 缺省空集）。
      knownAliasOrdinals: registryStore.knownAliasOrdinals,
    },
    resolveResources: async () => resources,
    webAvailable: async () => true,
    searchBooks: async input => {
      searchBooksCalls.push({
        query: input.action.query,
        targetRefs: input.action.targetRefs,
      });
      return opts.bookResultsByQuery?.[input.action.query] ?? [];
    },
    searchWeb: async action => ({
      results: opts.webResultsByQuery?.[action.query] ?? [],
      unavailable: false,
    }),
    readWebpage: async (url: string) => {
      const page = opts.pageByUrl?.[url];
      return page ? { content: page.content, ...(page.title ? { title: page.title } : {}), truncated: false } : null;
    },
  };

  const deps: ResearcherLoopDeps = {
    repository,
    registry: {
      ...toolExecutor.registry,
      createResearchSessionV2: registryStore.createResearchSessionV2,
      loadResearchSessionV2: registryStore.loadResearchSessionV2,
      setSessionStatusV2: registryStore.setSessionStatusV2,
      addElapsedMs: registryStore.addElapsedMs,
      setSessionTermination: registryStore.setSessionTermination,
      markForcedClosure: registryStore.markForcedClosure,
      markAnswerPending: registryStore.markAnswerPending,
      citableCandidatesForSession: registryStore.citableCandidatesForSession,
      candidateAcquisitionTurns: registryStore.candidateAcquisitionTurns,
    },
    transcript: {
      upsertTranscriptEntry: transcriptStore.upsertTranscriptEntry,
      loadTranscript: transcriptStore.loadTranscript,
    },
    toolExecutor,
    ...(opts.sufficiencyGate ? { sufficiencyGate: opts.sufficiencyGate } : {}),
    ...(opts.coverageStructure ? { coverageStructure: opts.coverageStructure } : {}),
    eventSink,
    guard: opts.guard ?? neverStopGuard,
    now: () => new Date().toISOString(),
  };

  return { deps, events, repository, searchBooksCalls };
}

async function seedTurnZero(deps: ResearcherLoopDeps, toolCalls: LoopCtxToolCall[] = []): Promise<void> {
  await registryStore.createResearchSessionV2({
    researchSessionId: SESSION_ID,
    taskId: TASK_ID,
    conversationId: CONVERSATION_ID,
    contract: MIN_CONTRACT,
    budgetLimits: { searchCalls: 10, pageReads: 5 },
  });
  const session = await registryStore.loadResearchSessionV2(SESSION_ID);
  if (!session) throw new Error('seedTurnZero: 会话创建失败');
  const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
  const calls = [{
    toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT },
  }];
  await landTurn({
    ctx,
    session,
    turnIndex: 0,
    fullToolCalls: calls,
    workToolUseIds: new Set(calls.map(c => c.toolUseId)),
  });
  if (toolCalls.length > 0) {
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls,
    });
    await registryStore.markAnswerPending(SESSION_ID, 'legacy_researcher');
  }
}

type LoopCtxToolCall = { toolUseId: string; tool: string; input: Record<string, unknown> };

/** 判足桩：候选 src_1 支撑入口清单唯一 required 维度（阶段 6 起收口一律由判定驱动） */
function sufficientJudge(aliases: string[] = ['src_1']) {
  return vi.fn(async () => ({
    verdict: 'sufficient' as const,
    decisionReason: '候选已完整回答问题。',
    dimensions: [{
      id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: aliases, analysis: '直接命中。',
    }],
    nextQueries: [],
  }));
}


// ── 1. 单跳快速路径 ─────────────────────────────────────────────────────

describe('run · 单跳快速路径', () => {
  // WP-13：本例是**旧 Researcher 通道**（未装配 Gate）的既有语义，原样保留。
  // [阶段 6 删除]「旧通道：relevance 的 Turn 0 只登记清单…」：旧 Researcher 通道已删除：Turn 0 之后的首条检索改由 Runtime 从冻结契约合成（见下一条用例）。

  // ── WP-13：Policy 驱动通道的首搜由 Runtime 从冻结契约确定性合成（零模型调用）────────
  //
  // Probe 不再自带 initialSearchCalls，而 Gate 只能评估已经取回的证据；不合成首搜的话，
  // 切断 Researcher 后的会话会在 turn 1 无证据可评、无意图可映射，直接空转收口。

  it('Policy 通道：Probe 未给种子检索时，Runtime 用冻结契约合成首搜（origin=initial_bootstrap）', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '首轮候选已完整覆盖。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
      }],
      nextQueries: [],
    }));
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'zh',
      sufficiencyGate: { judge },
      // 合成的 query 就是 Probe 给出的 initialQuery（本例与 resolvedQuestion 同文）
      bookResultsByQuery: { [RESOLVED_QUESTION]: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    expect(searchBooksCalls).toEqual([{ query: '作者为什么反对经验主义？', targetRefs: ['book:b1'] }]);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    expect(seed?.toolCalls.map(call => call.tool)).toEqual(['begin_research', 'search_books']);
    expect(seed?.toolCalls[1].acquisition).toMatchObject({ origin: 'initial_bootstrap', gapId: SEED_GAP_ID });
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
  });

  it('P2-3：legacy 会话没有 initialQuery、首搜不合成时，补发一次原文检索，失败后按既有 streak 收口为 blocked', async () => {
    // 方案 4c 起首搜只用 initialQuery，legacy decision（本变更前落库）没有该字段 → turn 0
    // 不合成首搜。Action Resolver 删除后没有第二个模型角色可以换个方向，也没有任何证据可以
    // 喂给 Gate——Runtime 在 CLASSIFY_NO_REVISION 补发一次冻结问题原文的检索；本例用户问题
    // 是中文、目标书是英文，该 query 仍被检索第 5 道闸拒绝（归入既有 protocol streak），
    // 该动作只会尝试一次（actionKey 已消费不重放），随后按 no_usable_evidence 确定性收口。
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '已覆盖。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
      }],
      nextQueries: [],
    }));
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { 'why the author rejects empiricism': [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT, initialQuery: null }),
      signal: new AbortController().signal,
    });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    expect(seed?.toolCalls.map(call => call.tool)).toEqual(['begin_research']);
    const fallback = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 1,
    );
    expect(fallback?.toolCalls.map(call => call.tool)).toEqual(['search_books']);
    expect(fallback?.toolCalls[0].input).toMatchObject({ query: '作者为什么反对经验主义？' });
    // 真实检索第 5 道闸拒绝了这条 query，从未到达 searchBooks 桩。
    expect(searchBooksCalls).toEqual([]);
    expect(judge).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ kind: 'blocked', reasonCode: 'no_usable_evidence' });
  });

  it('P2-2：英文书 + 中文问题，Probe 已给出英文 initialQuery 时首搜直接采用', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '首轮候选已完整覆盖。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
      }],
      nextQueries: [],
    }));
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { 'why the author rejects empiricism': [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: SEED_ASSESSMENT,
        initialQuery: 'why the author rejects empiricism',
        queryLanguage: 'en',
      }),
      signal: new AbortController().signal,
    });

    expect(searchBooksCalls).toEqual([{ query: 'why the author rejects empiricism', targetRefs: ['book:b1'] }]);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    expect(seed?.toolCalls.map(call => call.tool)).toEqual(['begin_research', 'search_books']);
    expect(seed?.toolCalls[1].acquisition).toMatchObject({ origin: 'initial_bootstrap', gapId: SEED_GAP_ID });
    expect(seed?.toolCalls[1].input).toMatchObject({
      query: 'why the author rejects empiricism',
      queryLanguage: 'en',
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // P2-6 item 2：initial_bootstrap 首搜命中即判足——判官只被问了一次，没有走
    // repairAssessment 的原地修正通道，证明这条首搜没有消耗协议修复额度
    // （旧 Action Resolver 曾经消费的"全会话唯一换向额度"随该模块一并删除）。
    expect(judge).toHaveBeenCalledTimes(1);
    expect(traceSpies.traceV2SufficiencyGateSkipped).not.toHaveBeenCalled();
  });

  it('方案 4c：resolvedQuestion 带元指令文本时，首搜 query 只取干净的 initialQuery', async () => {
    // trace 实证的脏 resolvedQuestion：Probe 把日期基准与口径解释都塞了进去，直接拿去检索
    // 命中率极差。首搜只用 initialQuery 之后，这些元指令文本不可能出现在 query 里。
    const dirtyQuestion = '当前日期为2026-08-11（周二），"最新"指最近一个交易日的特斯拉收盘价';
    const cleanQuery = '特斯拉 2026-08-10 收盘价';
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'zh',
      sufficiencyGate: { judge: sufficientJudge() },
      bookResultsByQuery: { [cleanQuery]: [bookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: SEED_ASSESSMENT,
        resolvedQuestion: dirtyQuestion,
        initialQuery: cleanQuery,
      }),
      signal: new AbortController().signal,
    });

    expect(searchBooksCalls).toEqual([{ query: cleanQuery, targetRefs: ['book:b1'] }]);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    expect(seed?.toolCalls[1].input).toMatchObject({ query: cleanQuery, queryLanguage: 'zh' });
    expect(JSON.stringify(seed?.toolCalls[1].input)).not.toContain('当前日期为');
  });

  it('方案 4c：legacy decision 没有 initialQuery（语言本身没问题）→ 首搜不合成，不抛错', async () => {
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'zh',
      sufficiencyGate: { judge: sufficientJudge() },
      bookResultsByQuery: { [RESOLVED_QUESTION]: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT, initialQuery: null }),
      signal: new AbortController().signal,
    });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    // turn 0 只登记任务；第一条 query 由 turn 1 的 CLASSIFY_NO_REVISION 换向补发（既有降级路径）。
    expect(seed?.toolCalls.map(call => call.tool)).toEqual(['begin_research']);
    expect(searchBooksCalls[0]).toMatchObject({ query: RESOLVED_QUESTION });
    expect(outcome.kind).not.toBe('failed');
  });

  // [阶段 6 删除]「旧通道（Gate 未装配）不合成首搜…」：不再有「Gate 未装配就走旧通道」的分支：首搜合成只取决于冻结契约能否给出 query/gapId。

  // [阶段 6 删除]「begin_research 后崩溃再 resume：从 transcript …」：断言对象是发给 Researcher 的 messages 前缀，随模型调用面一并删除；transcript 重建本身由 crashMatrix.test.ts 覆盖。

  it('coverage 无 initialSearchCalls：代码先执行空 query bootstrap，后续轮次继续推进', async () => {
    const { deps, searchBooksCalls } = await setup({
      bookResultsByQuery: { '': [bookHit('coverage-c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    // 未装配判官（本例只关心 bootstrap 的形状）：证据评不了 → 按确定性收口收 partial。
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    expect(searchBooksCalls).toEqual([{ query: '', targetRefs: ['book:b1'] }]);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.some(entry =>
      entry.kind === 'tool_result' && entry.turnIndex === 0 && entry.toolUseId === 'tu-coverage-bootstrap-1'
    )).toBe(true);
    const begin = transcript.find(entry => entry.kind === 'assistant' && entry.turnIndex === 0);
    // WP-10：bootstrap 是 Runtime 排出的种子动作，落 origin='initial_bootstrap'；它服务整个
    // scope 而不是某个 canonical gap，故不带 gapId。begin_research 不是取证工具，不带元信息。
    expect(begin && begin.kind === 'assistant'
      ? begin.toolCalls.map(call => call.acquisition)
      : undefined).toEqual([
      undefined,
      {
        origin: 'initial_bootstrap',
        actionKey: acquisitionActionKey('search_books', { query: '', targetRefs: ['book:b1'] }),
      },
    ]);
    expect(begin && begin.kind === 'assistant'
      ? begin.toolCalls.find(call => call.tool === 'begin_research')?.input.assessment
      : undefined).toEqual(SEED_ASSESSMENT);
    // 延迟优化第二轮：coverage 会话预算硬闸——searchCalls 从默认 12 收紧到 4；P0-4b 起该
    // 数字是纯补搜预算，不再含 bootstrap 消耗（bootstrap 独立计量，见 limits.ts 注释）。
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.budgetLimits.searchCalls).toBe(4);
  });

  it('P0-4b：coverage 多目标（3 本书）bootstrap 全部落在 turn 0，均不占补搜预算', async () => {
    const resources: ResourceDescriptor[] = [
      { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'book:b2', label: '《许三观卖血记》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'book:b3', label: '《在细雨中呼喊》', kind: 'book' as const, availability: 'available' as const },
    ];
    const { deps, searchBooksCalls } = await setup({
      resources,
      // bookResultsByQuery 缺省 → 3 次空 query bootstrap 全部零命中（status='empty'），
      // 与「即便零命中/失败态也不计入补搜预算」的排除口径一致（deriveBudgetState 只按
      // tool/turn_index/evidenceGoal 判定，不看 status，只要不是 rejected）。
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        evidenceGoal: 'coverage',
        targets: [
          { type: 'named_book', ref: 'book:b1', label: '《活着》' },
          { type: 'named_book', ref: 'book:b2', label: '《许三观卖血记》' },
          { type: 'named_book', ref: 'book:b3', label: '《在细雨中呼喊》' },
        ],
      }),
      signal: new AbortController().signal,
    });

    // 3 次 bootstrap 全部零命中 → 一条可引用候选都没有 → 确定性收口为 blocked
    // （本例的断言对象是 bootstrap 的排布与预算计量，不是收口形态）。
    expect(outcome.kind).toBe('blocked');
    // 3 次 bootstrap 全部落在 turn 0，每次目标不同、query 均为空串（coverage 结构直读）；
    // 其后的覆盖遍历补搜是另一回事，本例只钉 turn 0 这三次。
    expect(searchBooksCalls.slice(0, 3)).toEqual([
      { query: '', targetRefs: ['book:b1'] },
      { query: '', targetRefs: ['book:b2'] },
      { query: '', targetRefs: ['book:b3'] },
    ]);
    // 核心断言：3 次 bootstrap 全部不计入补搜预算（deriveBudgetState 的 spentSearchCalls 排除
    // coverage 会话 turn 0 的 search_books 消耗，见 persistence/registryAttemptStore.ts）——
    // 已计费的恰好是 turn 0 之后的覆盖遍历补搜，一次不多一次不少。
    const state = await registryStore.deriveBudgetState(SESSION_ID);
    expect(state.spentSearchCalls).toBe(searchBooksCalls.length - 3);
    expect(state.limits.searchCalls).toBe(4); // 补搜预算本身不因 bootstrap 目标数而变化
  });

  it('section 结构范围（5 章同书）合并成一次 bootstrap 调用，不被 slice(0,3) 截断', async () => {
    const sectionChapterRefs = [5, 6, 7, 8, 9].map(n => chapterRef('b1', `${n}.xhtml`));
    const coverageSearch = vi.fn(async (input: { actionId: string; targetRef: string; targetRefs?: string[] }) => ({
      results: (input.targetRefs ?? [input.targetRef]).map(ref => bookHit(`ch-${ref}`)),
      contextText: '本部分包含以下章节：\n- 5\n- 6\n- 7\n- 8\n- 9\n\n注意：以此结构为准，并在回答中指出差异。',
    }));
    const { deps } = await setup({
    });
    const searchBooksCalls: Array<{ targetRefs?: string[] }> = [];
    deps.toolExecutor.searchBooks = input => {
      searchBooksCalls.push({ targetRefs: input.action.targetRefs });
      return searchBooks(input, { searchCoverage: coverageSearch });
    };

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        evidenceGoal: 'coverage',
        targets: sectionChapterRefs.map(ref => ({ type: 'chapter' as const, ref, label: ref })),
      }),
      signal: new AbortController().signal,
    });

    expect(outcome.kind).toBe('answer_submitted');
    // 5 章合并进同一次 bootstrap 调用，不是 5 条也不被截到 3 条（后续轮次的覆盖遍历补搜
    // 是另一回事，本例只钉 turn 0 的那一次）
    expect(searchBooksCalls[0].targetRefs).toEqual(sectionChapterRefs);
    // 底层 searchCoverageBooks 首次调用即携带全部 5 个成员章节 ref（共享预算，非 5 次独立读取）
    expect(coverageSearch.mock.calls[0][0].targetRefs).toEqual(sectionChapterRefs);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const bootstrapResult = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'tool_result' }> =>
        entry.kind === 'tool_result' && entry.toolUseId === 'tu-coverage-bootstrap-1',
    );
    expect(bootstrapResult?.content).toContain('本部分包含以下章节');
    expect(bootstrapResult?.content).toContain('以此结构为准');
  });

  it('coverage 只在 Turn 0 bootstrap；Turn 1 非空 query 改走 relevance 且不重复目录', async () => {
    const coverageHit = bookHit('coverage-c1');
    const coverageSearch = vi.fn(async () => ({
      results: [coverageHit],
      contextText: '目录结构：引言、第一部分、第二部分',
    }));
    const semanticHit: SemanticSearchHit = {
      chunk: {
        id: 'relevance-c2',
        bookId: 'b1',
        chapterChunkId: 'ch2',
        text: '明确缺口的相关原文',
        charCount: 10,
        cfiStart: 'epubcfi(/6/4!/relevance-c2)',
        cfiEnd: null,
        seq: 1,
        contextText: null,
        structGroupId: null,
      },
      score: 1,
    };
    const semanticSearch = vi.fn(async () => [semanticHit]);
    // 判官先判不足并给出一条明确缺口 query（Turn 1 的相关性检索由它驱动），拿到新证据后判足。
    let judged = 0;
    const judge = vi.fn(async () => (judged++ === 0
      ? {
          verdict: 'insufficient' as const,
          decisionReason: '骨架不足以回答。',
          dimensions: [{ id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '缺正文。' }],
          nextQueries: [{
            gapId: SEED_GAP_ID, query: '治疗机制缺口',
            queryLanguage: 'zh' as const, rationale: '按缺口补正文。',
          }],
        }
      : {
          verdict: 'sufficient' as const,
          decisionReason: '正文已覆盖缺口。',
          dimensions: [{
            id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_2'], analysis: '直接命中。',
          }],
          nextQueries: [],
        }));
    const { deps } = await setup({ sufficiencyGate: { judge } });
    deps.toolExecutor.searchBooks = input => searchBooks(input, {
      searchCoverage: coverageSearch,
      searchSimilarChunks: semanticSearch,
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage' }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    expect(coverageSearch).toHaveBeenCalledTimes(1);
    expect(semanticSearch).toHaveBeenCalledTimes(1);
    expect(semanticSearch).toHaveBeenCalledWith('b1', '治疗机制缺口', expect.any(Number), {
      rerank: true,
      onPipelineTrace: expect.any(Function),
    });
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const bootstrapResult = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'tool_result' }> =>
        entry.kind === 'tool_result' && entry.toolUseId === 'tu-coverage-bootstrap-1',
    );
    const relevanceResult = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'tool_result' }> =>
        entry.kind === 'tool_result' && entry.turnIndex === 1,
    );
    expect(bootstrapResult?.content).toContain('目录结构');
    expect(relevanceResult?.content).not.toContain('目录结构');
    expect((await registryStore.loadResearchSessionV2(SESSION_ID))?.contract.evidenceGoal).toBe('coverage');
    expect(await registryStore.citableCandidatesForSession(SESSION_ID)).toHaveLength(2);
  });

  // [阶段 6 删除]「种子检索 + 1 次模型调用返回 submit_answer(complete)…」：同一收口语义的 Policy 版本见「S03/S09：首轮候选充分 → Runtime 直出 evidence_agent 出口」。

  it('P0-3：判足出口携带 sufficient assessment → closureReason=semantic_sufficient（落库路径之一）', async () => {
    const { deps } = await setup({
      sufficiencyGate: { judge: sufficientJudge() },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
    expect(session?.submissionOrigin).toBe('evidence_agent');
    expect(session?.closureReason).toBe('semantic_sufficient');
  });

  // [阶段 6 删除]「阶段3：submit_answer complete 不带 assessment…」：该设防针对**模型**提交的 submit_answer；Runtime 组装的出口在构造上恒带受校验 assessment。

  it('complexity=single_point：会话预算硬闸——searchCalls 从默认 12 收紧到 5', async () => {
    const { deps } = await setup({
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        complexity: 'single_point',
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.budgetLimits.searchCalls).toBe(5);
  });

  it('P0-2：目标书语言可信回填时冻结进 session.contract.resourceLanguages', async () => {
    const { deps, repository } = await setup({
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    repository.seedBookLanguage('b1', 'en');
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.contract.resourceLanguages).toEqual({ b1: 'en' });
  });

  it('P0-2：目标书语言未回填时不附加 resourceLanguages，不猜', async () => {
    const { deps } = await setup({
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.contract.resourceLanguages).toBeUndefined();
  });
});

// ── 2. 多轮 + 前缀稳定性（集成层面附带断言）──────────────────────────────

// [阶段 6 删除] describe「run · 多轮」整块（用例全部随旧 Researcher 决策面删除）：
// [阶段 6 删除]「首批结果 → 再发 2 个检索 → submit_answer(partial)…」：多轮取证的 Policy 版本见「S05：证据不足时自动用同 gap/范围的新 query 检索」；messages 前缀稳定性由本文件末尾的 assembleMessages 用例覆盖。


// ── 3. 工具注册状态机 ────────────────────────────────────────────────────

describe('run · 工具注册状态机', () => {
  // [阶段 6 删除]「正常轮：tools 含 search_books/search_web/read…」：研究环不再向模型发送工具面；静态工具面由 toolDefinitions.test.ts / toolContract.stage1.test.ts 冻结。

  // [阶段 6 删除]「guard 返回 force_closure：tools 仅 submit_an…」：收口轮不再问模型；guard 收口的出口语义由「Resolver 换向至多一次…收 partial」等用例覆盖。

  it('guard 返回 blocked：session → blocked，outcome blocked', async () => {
    const guard: LoopGuard = { check: () => ({ blocked: { reasonCode: 'budget_exhausted', message: '预算耗尽' } }) };
    const { deps } = await setup({ guard, });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'blocked', reasonCode: 'budget_exhausted', message: '预算耗尽' });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('blocked');
  });
});

describe('run · 条件式 Evidence Sufficiency Gate', () => {
  // WP-13：判足即收口，不再为拿一份 submit_answer 多问一次 Researcher——原断言「下一次
  // Researcher 只开放普通 submit_answer / handoff 消息」随之换成「零 Researcher 调用 +
  // evidence_agent 出口」。
  it('S03/S09：首轮候选充分 → Runtime 直出 evidence_agent 出口，Researcher 调用数为 0', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '现有证据已完整覆盖。',
      dimensions: [{
        id: SEED_GAP_ID,
        status: 'supported' as const,
        supportingAliases: ['src_1'],
        analysis: '核心事实完整。',
      }],
      nextQueries: [],
    }));
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{
          toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1', targetRefs: ['book:b1'] },
        }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({
      kind: 'answer_submitted',
      coverage: 'complete',
      researchOutcome: expect.objectContaining({
        submissionOrigin: 'evidence_agent',
        packageTrigger: 'gate_sufficient',
        status: 'complete',
      }),
    });
    expect(judge).toHaveBeenCalledTimes(1);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
    expect(session?.submissionOrigin).toBe('evidence_agent');
    // 判足是语义收口：closureReason 随 evidence_agent 提交一起落库（恢复路径据此重建 trigger）
    expect(session?.closureReason).toBe('semantic_sufficient');
    // 阶段 2：Gate operation 的幂等键是 {evidenceRevisionId, taskContractHash}，不再是 source turn。
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
      operationId: expect.stringMatching(new RegExp(`^sufficiency_gate:${SESSION_ID}:rev_[0-9a-f]+:[0-9a-f]+$`)),
      evidenceRevisionId: expect.stringMatching(/^rev_[0-9a-f]+$/),
      verdict: 'sufficient',
      action: 'package_complete',
    }));
  });

  it('S05：证据不足时自动用同 gap/范围的新 query 检索，再由下一次 Gate 收口', async () => {
    const assessment = {
      answerDimensions: [
        { id: 'pattern', label: '模式名称', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [] },
        { id: 'problem', label: '问题根源', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [] },
      ],
      verdict: 'insufficient' as const,
    };
    const judge = vi.fn()
      .mockResolvedValueOnce({
        verdict: 'insufficient',
        decisionReason: '缺少问题根源。',
        dimensions: [
          { id: 'pattern', status: 'supported', supportingAliases: ['src_1'], analysis: '名称已出现。' },
          { id: 'problem', status: 'missing', supportingAliases: [], analysis: '根源未出现。' },
        ],
        nextQueries: [{
          gapId: 'problem',
          query: 'stimulant-sedative cycle physiological root cause caffeine alcohol',
          queryLanguage: 'en',
          rationale: '补查问题根源。',
        }],
      })
      .mockResolvedValueOnce({
        verdict: 'sufficient',
        decisionReason: '两项均已覆盖。',
        dimensions: [
          { id: 'pattern', status: 'supported', supportingAliases: ['src_1'], analysis: '名称已出现。' },
          { id: 'problem', status: 'supported', supportingAliases: ['src_2'], analysis: '根源已出现。' },
        ],
        nextQueries: [],
      });
    const completeAssessment = {
      answerDimensions: [
        { ...assessment.answerDimensions[0], status: 'supported' as const, supportingAliases: ['src_1'] },
        { ...assessment.answerDimensions[1], status: 'supported' as const, supportingAliases: ['src_2'] },
      ],
      verdict: 'sufficient_complete' as const,
    };
    const nextQuery = 'stimulant-sedative cycle physiological root cause caffeine alcohol';
    // WP-13：收口轮不再问模型，脚本清空；completeAssessment 现在由 Runtime 依据 Gate 判定
    // 自己组装（buildSufficientAssessment），这里只留作期望值参照。
    void completeAssessment;
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: {
        'coffee alcohol pattern': [bookHit('c1')],
        [nextQuery]: [bookHit('c2')],
      },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: assessment,
        initialSearchCalls: [{
          toolUseId: 'seed-1', tool: 'search_books',
          input: { query: 'coffee alcohol pattern', gapId: 'problem', targetRefs: ['book:b1'] },
        }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome.kind).toBe('answer_submitted');
    expect(judge).toHaveBeenCalledTimes(2);
    expect(searchBooksCalls.map(call => call.query)).toEqual(['coffee alcohol pattern', nextQuery]);
    expect(searchBooksCalls[1].targetRefs).toEqual(['book:b1']);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenNthCalledWith(1, SESSION_ID, expect.objectContaining({
      verdict: 'insufficient', action: 'auto_search',
    }));
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenNthCalledWith(2, SESSION_ID, expect.objectContaining({
      verdict: 'sufficient', action: 'package_complete',
    }));
    // 阶段 2（§3.12 故障矩阵第 11 行）：第二批证据形成新 revision，R0 的判定不被复用——
    // 两次 Gate 各绑一个 revision，收口用的是最新那一份。
    const revisions = traceSpies.traceV2SufficiencyGate.mock.calls
      .map(call => (call[1] as { evidenceRevisionId: string }).evidenceRevisionId);
    expect(new Set(revisions).size).toBe(2);
  });

  // P2-3：意图无法安全映射（这里：意图指向的动作已消费）不再 fail-open 回 Researcher，也不再
  // 问 Action Resolver（已删除）——Runtime 原地再问一次判官（repairAssessment），带全新
  // operationId，不会读到刚才那份判不出安全动作的缓存结果。
  it('不足判定映射后无新证据 → 原地再问一次判官给出可映射的新 query，不回旧 Researcher', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce({
        verdict: 'insufficient',
        decisionReason: '仍缺少核心证据。',
        dimensions: [{
          id: SEED_GAP_ID, status: 'missing', supportingAliases: [], analysis: '仍未覆盖。',
        }],
        // 这条意图会被映射并执行，但检索返回空 → 无新 revision；下一轮复用同一份 assessment 时
        // 它已在 consumedActionKeys 里被剔除，Runtime 因此再也判不出安全动作（§3.1 优先级 6）。
        nextQueries: [{
          gapId: SEED_GAP_ID, query: 'unmappable', queryLanguage: 'en', rationale: 'x',
        }],
      })
      // 原地修正：带全新 operationId 再问一次，这次给出一条真正不同、尚未消费的 query。
      .mockResolvedValueOnce({
        verdict: 'insufficient',
        decisionReason: '仍缺少核心证据。',
        dimensions: [{
          id: SEED_GAP_ID, status: 'missing', supportingAliases: [], analysis: '仍未覆盖。',
        }],
        nextQueries: [{
          gapId: SEED_GAP_ID, query: 'author critique of empiricism evidence', queryLanguage: 'en',
          rationale: '换个角度补查直接论证。',
        }],
      })
      .mockResolvedValueOnce({
        verdict: 'sufficient',
        decisionReason: '已覆盖。',
        dimensions: [{
          id: SEED_GAP_ID, status: 'supported', supportingAliases: ['src_2'], analysis: '完整。',
        }],
        nextQueries: [],
      });
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: {
        q1: [bookHit('c1')],
        'author critique of empiricism evidence': [bookHit('c2')],
      },
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome.kind).toBe('answer_submitted');
    // 1 次初判 + 1 次原地修正 + 1 次新 revision 上的正常复判 = 3 次，全程只有 Gate 一个模型角色。
    expect(judge).toHaveBeenCalledTimes(3);
    expect(searchBooksCalls.map(call => call.query))
      .toEqual(['q1', 'unmappable', 'author critique of empiricism evidence']);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const searches = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
      .flatMap(entry => entry.toolCalls)
      .filter(call => call.tool === 'search_books' && call.acquisition?.gapId === SEED_GAP_ID);
    // 原地修正映射出的动作走与常规轮同一条通道（gate_policy），不再有第二个 origin。
    expect(searches.every(call => call.acquisition?.origin === 'gate_policy')).toBe(true);
  });

  it('原地修正额度耗尽仍不可映射时按协议修复预算收 partial，不回旧 Researcher', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'insufficient' as const,
      decisionReason: '仍缺少核心证据。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。',
      }],
      nextQueries: [{
        gapId: SEED_GAP_ID, query: 'unmappable', queryLanguage: 'en' as const, rationale: 'x',
      }],
    }));
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    // 判官恒给出同一条已消费的 query：1 次初判 + 2 次原地修正（协议修复预算耗尽）= 3 次。
    expect(judge).toHaveBeenCalledTimes(3);
    expect(outcome).toMatchObject({
      kind: 'answer_submitted',
      coverage: 'partial',
      researchOutcome: expect.objectContaining({
        submissionOrigin: 'evidence_agent',
        packageTrigger: 'protocol_fallback',
      }),
    });
    // partial 的 limitations 由开放 required 缺口生成（内容性说明，不写过程叙事）
    expect(outcome.kind === 'answer_submitted' && outcome.limitations)
      .toEqual(['未能取得支撑「回答所需的核心证据」的证据']);
  });

  // P2-4 回归：事故链复现——第二轮检索确实产生了新 Evidence Revision，随后 Gate 对这批新证据
  // 持续协议失败（重复 query，路由层错误）。修复前的缺陷会把「刚刚成功产出的 new_revision」
  // 误当成 empty 并入无证据判定，或在唯一一次 Resolver 额度用完后立即 PACKAGE_PARTIAL——
  // 即使搜索预算/协议修复额度都还没耗尽。
  it('第二轮检索产生新 revision 后 Gate 持续协议失败：不误判为 empty，也不因预算充足而提前 partial', async () => {
    let callCount = 0;
    const judge = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          verdict: 'insufficient' as const,
          decisionReason: '缺少症状分类。',
          dimensions: [{ id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。' }],
          nextQueries: [{ gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en' as const, rationale: '补查症状。' }],
        };
      }
      // 第二批证据（新 revision）之后，判官持续误判出与 currentQuery 相同的 query——
      // 这是 Gate 自身的协议失败（重复 query），不是「无可映射意图」。
      return {
        verdict: 'insufficient' as const,
        decisionReason: '仍缺少核心证据。',
        dimensions: [{ id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。' }],
        nextQueries: [{ gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en' as const, rationale: '重复。' }],
      };
    });
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    // 1 次初判（r1，成功产出 q2）+ 1 次对 r2 的初判（协议失败）+ repairAssessment 2 次原地
    // 修正（协议修复预算耗尽）= 4 次。这里直接桩 SufficiencyGateService（不经 judge() 自身
    // 那一次内置重试），所以每次 assessEvidence 调用对应恰好一次 judge。
    expect(judge).toHaveBeenCalledTimes(4);
    // 收口是因为协议修复预算耗尽，不是搜索/轮次/来源预算——不得把这次收口误记成预算收口。
    expect(outcome).toMatchObject({
      kind: 'answer_submitted',
      coverage: 'partial',
      researchOutcome: expect.objectContaining({
        submissionOrigin: 'evidence_agent',
        packageTrigger: 'protocol_fallback',
      }),
    });
    // 第二次检索确实产生了新 revision（src_2 已登记），没有被无声丢弃或误判为 empty。
    const candidates = await registryStore.citableCandidatesForSession(SESSION_ID);
    expect(candidates.map(c => c.aliasOrdinal)).toEqual([1, 2]);
    // 只真正执行了两次检索（q1、q2）；协议失败/原地修正都不消耗真实检索预算——12 次预算里
    // 还剩 10 次，与事故报告「当时仍剩 10/12 次搜索」完全对应，验证收口不是预算耗尽触发的。
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(2);
    expect(budget.limits.searchCalls - budget.spentSearchCalls).toBe(10);
    // P2-6 item 5：每次协议校验失败都必须留痕（reason='protocol_validation_failed'），而不是
    // 悄悄吞掉直接收口；第一次协议失败发生时预算和协议修复额度都还没耗尽（attempt=0），
    // 之后仍原地修正了 2 次才真正收口，不是"一次失败就 partial"。
    expect(traceSpies.traceV2SufficiencyGateSkipped).toHaveBeenCalledTimes(3);
    expect(traceSpies.traceV2SufficiencyGateSkipped).toHaveBeenNthCalledWith(1, SESSION_ID, expect.objectContaining({
      reason: 'protocol_validation_failed',
      attempt: 0,
      remainingBudget: expect.objectContaining({ searchCalls: 10 }),
    }));
  });

  it('Gate 调用失败时 fail-safe：不回旧 Researcher，按现有降级收 partial', async () => {
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge: vi.fn(async () => { throw new Error('gate unavailable'); }) },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
  });

  /**
   * 阶段 5（§五-阶段5 第 5 项）：原用例断言「语言判不出 → 跳过 Gate、退回旧 Researcher」。
   * 复合 Gate 落地后，语言从硬前置条件降级为宽松模式（见 sufficiencyGateApplicable 头注释），
   * 断言相应反转：Gate 照常被问，只是输入不带 resourceLanguage，且整条链零 Researcher 调用。
   */
  it('目标资源语言无法唯一确定时按宽松模式判定：Gate 照常调用，输入不带 resourceLanguage', async () => {
    const judge = vi.fn(async (_input: SufficiencyGateInput) => ({
      verdict: 'sufficient' as const,
      decisionReason: '证据充分。',
      dimensions: [{ id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: 'ok' }],
      nextQueries: [],
    }));
    const { deps } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
        initialAssessment: SEED_ASSESSMENT,
      }),
      signal: new AbortController().signal,
    });

    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge.mock.calls[0][0]).not.toHaveProperty('resourceLanguage');
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
  });
});

// ── 3.5 Evidence Revision：Gate 的触发单位（方案 §3.3 / §五-阶段2 / §3.12 故障矩阵）──

describe('run · Evidence Revision 触发 Gate', () => {
  /** 判定永远不足，且 gap 没有可用检索模板 → 恒 continue_researcher，把控制权交回脚本 */
  const insufficientUnmappable = {
    verdict: 'insufficient' as const,
    decisionReason: '仍缺少核心证据。',
    dimensions: [{
      id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。',
    }],
    nextQueries: [{
      gapId: SEED_GAP_ID,
      query: 'author critique of empiricism evidence',
      queryLanguage: 'en' as const,
      rationale: '补查直接论证。',
    }],
  };
  const sufficient = {
    verdict: 'sufficient' as const,
    decisionReason: '已覆盖。',
    dimensions: [{
      id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
    }],
    nextQueries: [],
  };
  const webHit = (id: string, url: string): NormalizedSearchResult => ({
    resultRef: `res:web:${id}`,
    actionId: 'n/a',
    questionId: 'loop',
    source: 'web',
    title: '经验主义批评',
    snippet: `web-snippet-${id}`,
    citable: true,
    web: { url },
  });
  const revisionIdsOf = (): string[] => traceSpies.traceV2SufficiencyGate.mock.calls
    .map(call => (call[1] as { evidenceRevisionId: string }).evidenceRevisionId);

  it('search_web 的新别名同样产生 revision → Gate 恰好一次', async () => {
    const judge = vi.fn(async () => sufficient);
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      webResultsByQuery: { w1: [webHit('a', 'https://example.com/a')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_web', input: { query: 'w1' } }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome.kind).toBe('answer_submitted');
    expect(judge).toHaveBeenCalledTimes(1);
    expect(new Set(revisionIdsOf()).size).toBe(1);
  });

  // [P2-3 删除]「故障矩阵第 8 行：read_page 产出新别名…」：这条用例钉的是 Action Resolver 用
  //   expand_page 建议驱动 read_page 产出新 revision——P2-3 删除 Action Resolver 后，研究环
  //   不再有任何机制会自动合成 read_page（Gate 自 P2-1 起也不产出 expand_page 意图）。
  //   read_page 的执行能力与 acquisitionCallsFor 的映射代码仍保留（供历史会话/Trace 回放），
  //   但生产路径已没有触发源可钉；search_web 新别名触发 Gate 的等价场景见上一条用例。
  //
  // [P2-1 删除]「故障矩阵第 8 行（intent 驱动版）：Gate 的 expand_page 直接合成 read_page…」与
  //   「expand_page 指向书内别名（非法 intent）…」：两条用例钉的都是 Gate 直接产出 expand_page
  //   意图的精读快速路径。Gate 契约收窄回纯 search 的 nextQueries 之后，这条触发源已经不存在——
  //   expand_page 只能来自 Action Resolver（见上面「read_page 产出新别名」用例），不会再有 Gate
  //   直接触发的场景可钉。

  it('故障矩阵第 4 行：新 query 只返回登记簿已有候选 → 消耗调用预算、无新 revision，原地修正到预算耗尽', async () => {
    // WP-13：第二条 query 由 Gate intent 直接映射（模型自主检索面已切断）。
    //
    // P2-3：q2 执行后无新 revision，下一轮 q2 已被消费——一个"总是给同一个已消费 query"的
    // 判官桩，在真实 Evidence Sufficiency Gate 的协议校验下（新 query 必须与 currentQuery
    // 不同）会持续判协议失败，触发原地修正直到预算耗尽再收口；生产环境的真判官不会重复给出
    // 已经用过的 query，这里刻意用一个"钉死输出"的桩来证明：没有它，Runtime 也不会空转或
    // 回退到第二个模型角色，只会确定性收口。
    const judge = vi.fn(async () => ({
      ...insufficientUnmappable,
      nextQueries: [{
        gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en' as const, rationale: '换个说法。',
      }],
    }));
    const { deps, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      // 两条不同 query 命中同一段材料（同 resultRef）：第二次只会复用既有别名，不新增候选
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    expect(searchBooksCalls.map(call => call.query)).toEqual(['q1', 'q2']);
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(2); // 真实工具预算照常消耗，原地修正本身不再检索
    const candidates = await registryStore.citableCandidatesForSession(SESSION_ID);
    expect(candidates).toHaveLength(1); // 没有新别名 → 没有新 revision
    // 1 次初判（成立）+ 2 次原地修正（每次都因 query 未变而协议校验失败）= 3 次
    expect(judge).toHaveBeenCalledTimes(3);
    expect(new Set(revisionIdsOf()).size).toBe(1);
  });
});

// ── 4. 协议错误 ──────────────────────────────────────────────────────────

// [阶段 6 删除] describe「run · 协议错误」整块（用例全部随旧 Researcher 决策面删除）：
// [阶段 6 删除]「零工具调用 → 一次修复重试成功…」：协议修复重试属于已删除的 loopTurn.ts。
// [阶段 6 删除]「零工具调用重试仍零 → blocked invalid_researcher_o…」：同上；协议失败兜底改由 packageDirect 的降级分支覆盖（systemForcedSubmit.test.ts）。
// [阶段 6 删除]「未知工具名 → 结构化拒绝 tool_result（unknown_tool），…」：unknown_tool 只可能来自历史 transcript 重放，落地层判定由 toolContract.stage1.test.ts 的 dispatch 完备性用例覆盖。
// [阶段 6 删除]「submit_answer 与其他工具同轮 → 其余调用以 research_e…」：Runtime 组装的出口只含一条 submit_answer，不可能同轮混发。
// [阶段 6 删除]「submit_answer 参数非法（partial 无 limitations…」：参数由 Runtime 构造，协议修复重试随 loopTurn.ts 删除。


// ── 5. forced 轮执行层设防（BEV-368 P0-2）─────────────────────────────────

describe('forced 轮设防', () => {
  // [阶段 6 删除]「canonical required 全 supported 时 forced …」：forced 轮设防针对模型提交；Runtime 收口按 canonical 快照构造，coverage 由构造保证。

  it('forced 且无可引用证据时直接 blocked，不调用收口模型', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps } = await setup({ guard, });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'blocked', reasonCode: 'no_usable_evidence' });
  });

  // [阶段 6 删除]「模型在首次 forced 轮仍调用非 submit_answer 工具 → 拒绝…」：「模型不服从收口」的路径随决策面删除；收口失败升级由 systemForcedSubmit.test.ts 的历史轮恢复用例覆盖。

  it('resume 补执行落在强制收口轮（termination_reason 已标记）→ pending 调用被拒，不真正执行；'
    + '证据边界收口修复：forced 标记随 session 传入 mainLoop，下一轮无需模型配合即直接系统代提交',
  async () => {
    const { deps, searchBooksCalls } = await setup({
      // scripts 留空：mainLoop 下一轮应直接因 forced 标记 + 已有一次收口失败而系统代提交，
      // 不应该再调用模型——若脚本被消费，说明 forced 标记在 mainLoop 里丢失（回归）。
      bookResultsByQuery: { q2: [bookHit('c2')] },
    });
    await seedTurnZero(deps);
    // markForcedClosure 在 forced 轮模型调用前落库：session 仍 active，但这一轮已判死
    await registryStore.markForcedClosure(SESSION_ID, 'max_turns');
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: { query: 'q2' } }],
    });

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-2'))
      .toMatchObject({ errorCode: 'research_closure_only', isError: true });
    // 补执行分支若丢了 forced，这条检索会被真正执行：预算继续被消耗，且这一轮在 transcript
    // 里落成"正常执行轮"，把 consecutiveClosureFailures 的派生计数重置。
    expect(searchBooksCalls).toEqual([]);
    // 证据边界收口修复：resume() 载入的 session 已带 forced_closure:max_turns，mainLoop 主循环
    // 顶部的 alreadyForced 读到这个持久化标记（不再只靠 neverStopGuard 每轮重算）——补执行那
    // 一轮已经是一次收口失败，下一轮（turnIndex=2）forced 恒真，P0-1 升级阈值立即命中，直接
    // 系统代提交，全程不再调用模型。这与生产环境用真实（单调）Guard 时的既有行为一致，只是
  });

  it('对照：termination_reason 为空 → resume 的 pending 调用照常执行', async () => {
    const { deps, searchBooksCalls } = await setup({
      bookResultsByQuery: { q2: [bookHit('c2')] },
    });
    await seedTurnZero(deps);
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{
        toolUseId: 'tu-2', tool: 'search_books',
        input: { query: 'q2', gapId: 'd1', assessment: SEED_ASSESSMENT },
      }],
    });

    const svc = createResearcherLoopService(deps);
    await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(searchBooksCalls.map(c => c.query)).toEqual(['q2']);
  });
});

// ── 5b. 搜索 assessment 不再推导强制收口 ──────────────────────────────────

// [阶段 6 删除] describe「搜索 assessment 与最终提交停止语义分离」整块（用例全部随旧 Researcher 决策面删除）：
// [阶段 6 删除]「旧/越界 search verdict=sufficient_complete …」：search assessment 是模型随检索提交的自评，随决策面删除。
// [阶段 6 删除]「all_required_supported 仍按维度 status 工作，不依…」：同上；canonical 的唯一写入者是 Gate 判定，见「阶段3 · Gate 判定是 canonical progress 的唯一写入者」。


// ── 阶段 3：canonical progress 的唯一写入者（方案 §3.5 / §五-阶段3）────────────

describe('阶段3 · Gate 判定是 canonical progress 的唯一写入者', () => {
  const twoGaps = {
    answerDimensions: [
      { id: 'd1', label: '定义', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [] },
      { id: 'd2', label: '机制', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [] },
    ],
    verdict: 'insufficient' as const,
  };

  // WP-13：Policy 驱动通道没有 Researcher 轮，「同一份 canonical 状态」的下游从「喂给模型的
  // 进度消息」换成「下一轮合成动作只指向仍开放的缺口 + 下一次 Gate 输入的 currentQuery」。
  it('Gate 判定落进 transcript 并驱动 canonical：下一轮取证与下一次 Gate 输入都随之收窄', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce({
        verdict: 'insufficient',
        decisionReason: '只覆盖了定义。',
        dimensions: [
          { id: 'd1', status: 'supported', supportingAliases: ['src_1'], analysis: '定义已出现。' },
          { id: 'd2', status: 'missing', supportingAliases: [], analysis: '机制未出现。' },
        ],
        nextQueries: [{
          gapId: 'd2', query: 'mechanism evidence', queryLanguage: 'en',
          rationale: '补查机制。',
        }],
      })
      .mockResolvedValueOnce({
        verdict: 'sufficient',
        decisionReason: '两项均已覆盖。',
        dimensions: [
          { id: 'd1', status: 'supported', supportingAliases: ['src_1'], analysis: '定义已出现。' },
          { id: 'd2', status: 'supported', supportingAliases: ['src_2'], analysis: '机制已出现。' },
        ],
        nextQueries: [],
      });
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')], 'mechanism evidence': [bookHit('c2')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: twoGaps,
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1', gapId: 'd1' } }],
      }),
      signal: new AbortController().signal,
    });
    expect(outcome.kind).toBe('answer_submitted');

    // 1) 判定作为结构化事实落在本轮 assistant 记录上
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const withGate = transcript.filter(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.gateAssessment !== undefined,
    );
    expect(withGate).toHaveLength(2);
    expect(withGate[0].gateAssessment).toMatchObject({
      verdict: 'insufficient',
      evidenceRevisionId: expect.stringMatching(/^rev_[0-9a-f]+$/),
      dimensions: [
        { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
        { id: 'd2', status: 'missing', supportingAliases: [] },
      ],
    });

    // 2) canonical 归约结果与之一致：没有任何模型写过进度，d1 仍变成 supported
    const knownAliases = await registryStore.knownAliasOrdinals(SESSION_ID);
    const progress = deriveResearchProgress(transcript, knownAliases);
    expect(progress?.answerDimensions[0]).toMatchObject({ status: 'supported', supportingAliases: ['src_1'] });

    // 3) 下一轮的合成动作只指向仍开放的 d2；第二次 Gate 的 currentQuery 也随 canonical 收窄到 d2
    // 第一份判定就落在它驱动的那一轮 assistant 记录上（合成取证轮），第二份落在收口轮
    const synthesized = withGate[0].toolCalls.filter(call => call.tool === 'search_books');
    expect(synthesized[0].acquisition).toMatchObject({ origin: 'gate_policy', gapId: 'd2' });
    expect(judge.mock.calls[1][0]).toMatchObject({ currentQuery: 'mechanism evidence' });
  });

  it('模型波动不动摇 canonical：第二次判定把已 supported 改回 missing 也不回退', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce({
        verdict: 'insufficient',
        decisionReason: '定义已覆盖，机制未覆盖。',
        dimensions: [
          { id: 'd1', status: 'supported', supportingAliases: ['src_1'], analysis: '定义已出现。' },
          { id: 'd2', status: 'missing', supportingAliases: [], analysis: '机制未出现。' },
        ],
        nextQueries: [{
          gapId: 'd2', query: 'mechanism explanation evidence',
          queryLanguage: 'en', rationale: '补查机制。',
        }],
      })
      .mockResolvedValueOnce({
        // 第二次判定漏掉 d2、并把 d1 改回 missing——两种模型波动一次到位
        verdict: 'insufficient',
        decisionReason: '重新判定。',
        dimensions: [
          { id: 'd1', status: 'missing', supportingAliases: [], analysis: '又看不出来了。' },
          { id: 'd2', status: 'missing', supportingAliases: [], analysis: '仍未出现。' },
        ],
        nextQueries: [{
          gapId: 'd1', query: 'definition again', queryLanguage: 'en', rationale: '重搜。',
        }],
      });
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: {
        q1: [bookHit('c1')],
        'mechanism explanation evidence': [bookHit('c2')],
        'definition again': [bookHit('c3')],
      },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: twoGaps,
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1', gapId: 'd1' } }],
      }),
      signal: new AbortController().signal,
    });

    // P2-3：第二次判定想回头重搜已 supported 的 d1，该意图不在 canonical 开放缺口里，
    // Runtime 拒绝合成动作，原地再问两次判官（mock 没有第三份剧本，返回 undefined，
    // 恒判协议失败）后按协议修复预算耗尽收口，不回旧 Researcher：1 + 1 + 2 次原地修正 = 4 次。
    expect(judge).toHaveBeenCalledTimes(4);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const knownAliases = await registryStore.knownAliasOrdinals(SESSION_ID);
    const progress = deriveResearchProgress(transcript, knownAliases);
    expect(progress?.answerDimensions[0]).toMatchObject({ status: 'supported', supportingAliases: ['src_1'] });
    const queries = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
      .flatMap(entry => entry.toolCalls)
      .filter(call => call.tool === 'search_books')
      .map(call => call.input.query);
    expect(queries).toEqual(['q1', 'mechanism explanation evidence']);
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
  });

  it('逐 gap 尝试上限判死剩余缺口 → 强制收口走 partial 出口，closureReason 落库', async () => {
    // 判官一直判不足并给同一个 gap 换新 query：取证轮数逐轮累加，最终触到逐 gap 尝试上限。
    const nextQueries = ['q2', 'q3', 'q4', 'q5'];
    let round = 0;
    const judge = vi.fn(async () => ({
      verdict: 'insufficient' as const,
      decisionReason: '仍未覆盖。',
      dimensions: [{ id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '缺。' }],
      nextQueries: [{
        gapId: SEED_GAP_ID,
        query: nextQueries[Math.min(round++, nextQueries.length - 1)],
        queryLanguage: 'zh' as const, rationale: '换说法再查。',
      }],
    }));
    const { deps } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: {
        q1: [bookHit('c1')], q2: [bookHit('c2')], q3: [bookHit('c3')],
        q4: [bookHit('c4')], q5: [bookHit('c5')],
      },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1', gapId: SEED_GAP_ID } }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBe('gap_attempt_limit');
    expect(session?.terminationReason).toBe('forced_closure:gap_attempt_limit');
  });
});

// [阶段 6 删除] describe「阶段4 · turn-level progress update」整块：update_research_progress
//   自阶段 3 起就不在模型工具面，阶段 6 删除旧决策面后连产生路径都没有了。落地层
//   （loopLand.landProgressUpdates）与归约器仍认得旧 transcript，由
//   toolContract.stage1.test.ts 的「§3.12 第 5 条 · 旧 transcript 可恢复」保护。

describe('resume · 三条恢复定位', () => {
  /**
   * WP-13 升级期的旧会话恢复：会话在切断前创建、transcript 里已有 Researcher 自主取证轮，
   * 进程重启后跑的是新代码（Gate 已装配）。恢复必须既不丢数据、也不崩——已落库的候选与
   * 判定照常参与，后续由 Policy 驱动收口，不再问 Researcher。
   */
  it('旧会话（transcript 已有 Researcher 轮）在新代码下恢复：证据保留，后续零 Researcher 调用', async () => {
    const { deps, searchBooksCalls } = await setup({
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    // 旧代码留下的会话与 transcript：Turn 0 入口清单 + Turn 1 由 Researcher 自主发起的检索
    // （含旧工具面才有的 update_research_progress，恢复时必须仍能重放，§3.12 第 5 条）
    await conversationStore.createConversation({ id: CONVERSATION_ID }).catch(() => undefined);
    await registryStore.createResearchSessionV2({
      researchSessionId: SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      contract: {
        ...MIN_CONTRACT,
        resolvedQuestion: 'why the author rejects empiricism',
        resolvedScope: {
          status: 'resolved',
          confidence: 'high',
          targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
        },
        resourceLanguages: { b1: 'en' },
      },
      budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    for (const [turnIndex, calls] of [
      [0, [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }]],
      [1, [
        { toolUseId: 'tu-old-progress', tool: 'update_research_progress', input: { patches: [] } },
        { toolUseId: 'tu-old-search', tool: 'search_books', input: { query: 'q1', gapId: SEED_GAP_ID } },
      ]],
    ] as Array<[number, LoopCtxToolCall[]]>) {
      await landTurn({
        ctx, session, turnIndex, fullToolCalls: calls, workToolUseIds: new Set(calls.map(c => c.toolUseId)),
      });
    }
    expect(await registryStore.citableCandidatesForSession(SESSION_ID)).toHaveLength(1);
    // 重启后的新代码：Gate 装配到位，同一会话续跑
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '旧证据已足够。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
      }],
      nextQueries: [],
    }));
    deps.sufficiencyGate = { judge };
    const outcome = await createResearcherLoopService(deps).resume({
      researchSessionId: SESSION_ID,
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({
      kind: 'answer_submitted',
      coverage: 'complete',
      researchOutcome: expect.objectContaining({ submissionOrigin: 'evidence_agent' }),
    });
    expect(judge).toHaveBeenCalledTimes(1);
    // 旧轮次的检索不重放；恢复之后没有任何新的 Researcher 调用
    expect(searchBooksCalls.map(call => call.query)).toEqual(['q1']);
  });

  it('(a) assistant 已持久化、工具未完成 → resume 只补执行未落地的调用', async () => {
    const { deps } = await setup({
      bookResultsByQuery: { q2: [bookHit('c2')] },
    });
    await seedTurnZero(deps);
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{
        toolUseId: 'tu-2', tool: 'search_books',
        input: { query: 'q2', gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT },
      }],
    });

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.some(e => e.kind === 'tool_result' && e.toolUseId === 'tu-2')).toBe(true);
  });

  it('(b) 整轮结果已持久化 → resume 直接进入下一轮', async () => {
    const { deps, events } = await setup({
    });
    await seedTurnZero(deps);
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: { query: 'q2' } }],
    });
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'tool_result', turnIndex: 1, ordinal: 1, toolUseId: 'tu-2', content: 'status: empty',
    });

    const svc = createResearcherLoopService(deps);
    events.length = 0;
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    // 已完成的那一轮是空结果、登记簿无可引用候选 → 确定性收口为 blocked（阶段 6 之前是
    // 「再问一次模型」）。本例的断言对象是「已完成轮次不重放」。
    expect(outcome).toMatchObject({ kind: 'blocked' });
    // 已完成的第 1 轮不应再触发它的 tool_started/finished
    expect(events.some(e => e.type === 'research_tool_started')).toBe(false);
  });

  it('(c) answer_pending → resume 不调模型、直接返回 answer_submitted', async () => {
    const { deps } = await setup({ });
    await seedTurnZero(deps, [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: { coverage: 'complete', answerDraft: '已完成' } }]);

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete', answerDraft: '已完成' });
  });

  it('(c) BEV-378 P0：answer_pending → resume 必须把 citationQuotes 一并重建', async () => {
    const { deps } = await setup({ });
    const citationQuotes = [{ alias: 'src_1', quote: '这是候选材料里真实存在的一段原文，用于逐字引文验真' }];
    await seedTurnZero(deps, [{
      toolUseId: 'tu-submit',
      tool: 'submit_answer',
      input: { coverage: 'complete', answerDraft: '已完成 [[cite:src_1]]', citationQuotes },
    }]);

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    // 漏掉这一步，崩溃恢复后一份引文完全合法的答案会被作答闸门判 quote_missing，
    // 白烧一轮 compose/repair；额度耗尽时直接降级成兜底证据罗列。
    expect(outcome).toMatchObject({ kind: 'answer_submitted', citationQuotes });
  });
});

// ── 7. 幂等重放 ──────────────────────────────────────────────────────────

// [阶段 6 删除] describe「resume · 幂等重放」整块（用例全部随旧 Researcher 决策面删除）：
// [阶段 6 删除]「completed 的 researcher operation 重放不调模型，…」：`researcher:<session>:<turn>` operation 随模型调用面删除；判官 operation 的幂等重放见 crashMatrix.test.ts。


// ── 8. 事件 ──────────────────────────────────────────────────────────────

describe('事件', () => {
  it('完整跑一遍：事件序列覆盖全点位，且不含内部 ID 前缀', async () => {
    // 先判不足（驱动出一轮真正的取证）再判足收口，事件点位才齐。
    let judged = 0;
    const judge = vi.fn(async () => (judged++ === 0
      ? {
          verdict: 'insufficient' as const,
          decisionReason: '还缺正文。',
          dimensions: [{ id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '缺。' }],
          nextQueries: [{
            gapId: SEED_GAP_ID, query: 'q2',
            queryLanguage: 'zh' as const, rationale: '补一条。',
          }],
        }
      : {
          verdict: 'sufficient' as const,
          decisionReason: '已覆盖。',
          dimensions: [{
            id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '命中。',
          }],
          nextQueries: [],
        }));
    const { deps, events } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    const types = events.map(e => e.type);
    expect(types).toContain('research_loop_started');
    expect(types).toContain('research_tool_started');
    expect(types).toContain('research_tool_finished');
    expect(types).toContain('research_turn_started');
    expect(types).toContain('research_answer_pending');

    const serialized = JSON.stringify(events);
    expect(serialized).not.toMatch(/cand_/);
    expect(serialized).not.toMatch(/action/i);
    expect(serialized).not.toMatch(/toolu/i);
  });

  it('resume 不重发已完成部分的事件（只为新处理的调用发 tool_started）', async () => {
    const { deps, events } = await setup({
      bookResultsByQuery: { qa: [bookHit('ca')], qb: [bookHit('cb')] },
    });
    await registryStore.createResearchSessionV2({
      researchSessionId: SESSION_ID, taskId: TASK_ID, conversationId: CONVERSATION_ID,
      contract: MIN_CONTRACT, budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    const calls = [
      { toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } },
      { toolUseId: 'c-a', tool: 'search_books', input: { query: 'qa', gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT } },
      { toolUseId: 'c-b', tool: 'search_books', input: { query: 'qb', gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT } },
    ];
    await landTurn({
      ctx, session, turnIndex: 0, fullToolCalls: calls, workToolUseIds: new Set(['seed-begin', 'c-a']),
    });
    events.length = 0;

    const svc = createResearcherLoopService(deps);
    await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    const started = events.filter(e => e.type === 'research_tool_started');
    expect(started).toHaveLength(1);
  });
});

// ── 9. 取消 ──────────────────────────────────────────────────────────────

describe('取消', () => {
  it('中途 abort（判官调用在途）→ session cancelled、outcome cancelled、已扣预算不回退', async () => {
    const controller = new AbortController();
    // 阶段 6：一轮里唯一的模型调用是判官。中止发生在它在途时，研究环按取消收敛。
    const judge = vi.fn(async () => {
      controller.abort();
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    const { deps } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: controller.signal,
    });

    expect(outcome).toMatchObject({ kind: 'cancelled', researchSessionId: SESSION_ID });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('cancelled');
    // 种子轮那次检索已经真实花掉，取消不回退预算
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(1);
  });

  it('cancel() 幂等：对已 cancelled 会话再调不报错、状态不变', async () => {
    const { deps } = await setup({ });
    await seedTurnZero(deps);
    await registryStore.setSessionStatusV2(SESSION_ID, 'cancelled');

    const svc = createResearcherLoopService(deps);
    await expect(svc.cancel(SESSION_ID)).resolves.toBeUndefined();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('cancelled');
  });

  it('answer_pending 后 cancel() → cancelled', async () => {
    const { deps } = await setup({ });
    await seedTurnZero(deps, [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: { coverage: 'complete', answerDraft: 'x' } }]);
    const before = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(before?.status).toBe('answer_pending');

    const svc = createResearcherLoopService(deps);
    await svc.cancel(SESSION_ID);
    const after = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(after?.status).toBe('cancelled');
  });
});

// ── 10. 前缀稳定性（纯函数直测）───────────────────────────────────────────

describe('assembleMessages · 前缀稳定性', () => {
  it('第 N 轮 messages 是第 N+1 轮 messages 的严格前缀', () => {
    const session = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      researchSessionId: SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      status: 'active' as const,
      contract: MIN_CONTRACT,
      budgetLimits: { searchCalls: 10, pageReads: 5 },
      elapsedMs: 0,
    };
    const turn0: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'q1' } }] },
      { kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-1', content: 'status: ok' },
    ];
    const turn1: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 1, ordinal: 0, toolCalls: [{ toolUseId: 'tu-2', tool: 'search_web', input: { query: 'q2' } }] },
      { kind: 'tool_result', turnIndex: 1, ordinal: 1, toolUseId: 'tu-2', content: 'status: empty' },
    ];

    const messagesN = assembleMessages(session, turn0);
    const messagesN1 = assembleMessages(session, [...turn0, ...turn1]);

    expect(messagesN1.slice(0, messagesN.length)).toEqual(messagesN);
    expect(messagesN1.length).toBeGreaterThan(messagesN.length);
    // system prompt / 契约摘要本身也逐字节不变
    const asSystemUser = (msgs: LlmMessage[]) => msgs.slice(0, 2);
    expect(asSystemUser(messagesN1)).toEqual(asSystemUser(messagesN));
  });
});

// ── 11. BEV-386：动作空间坍缩 + turn 0 直读收口 ────────────────────────────

describe('run · 动作空间坍缩（层 1 + 层 3 共用同一次检测）', () => {
  // [阶段 6 删除]「book_only 单书全文直读：首个模型轮就已经是 submit-only 收…」：断言对象是模型收到的工具面；坍缩后的收口语义由下面的 resume 用例与 loopGuard.test.ts 覆盖。

  // [阶段 6 删除]「sources_exhausted 专属措辞：不再说"预算已耗尽"，改说来源已完…」：收口措辞写在旧 submit_answer 工具 description 上，随工具面删除（静态措辞由 toolDefinitions.test.ts 冻结）。

  // [阶段 6 删除]「模型不服从（forced 轮仍发 search_books）→ 不再经历多轮全拒…」：同「模型在首次 forced 轮仍调用非 submit_answer 工具」。

  it('多目标部分直读（一书全文一书检索）→ 不触发坍缩，走常规循环', async () => {
    const resources: ResourceDescriptor[] = [
      { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'book:b2', label: '《许三观卖血记》', kind: 'book' as const, availability: 'available' as const },
    ];
    const { deps } = await setup({
      resources,
      bookResultsByQuery: {
        q1: [directReadBookHit('c1')],
        q2: [bookHit('c2', { bookRef: 'book:b2', bookTitle: '《许三观卖血记》' })],
      },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        sourceConstraint: { mode: 'book_only' },
        targets: [
          { type: 'named_book', ref: 'book:b1', label: '《活着》' },
          { type: 'named_book', ref: 'book:b2', label: '《许三观卖血记》' },
        ],
        initialSearchCalls: [
          { toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1', targetRefs: ['book:b1'] } },
          { toolUseId: 'seed-2', tool: 'search_books', input: { query: 'q2', targetRefs: ['book:b2'] } },
        ],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome.kind).toBe('answer_submitted');
    // 未坍缩：会话没有落 sources_exhausted 收口标记，研究照常按常规循环推进
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBeUndefined();
  });

  it('崩溃恢复：resume 补执行落在 sources_exhausted 强制收口轮 → pending 调用被拒，P0-1 直接系统代提交', async () => {
    // 证据边界收口修复后：持久化 forced 标记在 mainLoop 生效（alreadyForced），resume 拒完
    // pending 即构成一个全拒收口失败轮，P0-1 升级链立即触发系统代提交——不再多烧一次模型
    // 调用（此前 callCount===1 的预期依赖"mainLoop 丢失持久化标记"这一 bug）。
    const { deps, searchBooksCalls } = await setup({
      bookResultsByQuery: { q2: [bookHit('c2')] },
    });
    await seedTurnZero(deps);
    // 模拟坍缩检测在崩溃前已经落库（与 markForcedClosure 在预算维度触发时同一落点）
    await registryStore.markForcedClosure(SESSION_ID, 'sources_exhausted');
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: { query: 'q2' } }],
    });

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-2'))
      .toMatchObject({ errorCode: 'research_closure_only', isError: true });
    expect(searchBooksCalls).toEqual([]);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBe('sources_exhausted');
    expect(session?.submissionOrigin).toBe('system_fallback');
  });
});

// ── P0-4a：closureReason 映射 + submissionOrigin 老会话兼容兜底（BEV-368 §8.5）────────────

describe('closureReasonForGuardDimension（protocol/registry.ts）', () => {
  it('机械维度逐一映射到对应 closureReason', () => {
    expect(closureReasonForGuardDimension('max_search_calls')).toBe('search_budget');
    expect(closureReasonForGuardDimension('max_page_reads')).toBe('read_budget');
    expect(closureReasonForGuardDimension('max_turns')).toBe('turn_limit');
    expect(closureReasonForGuardDimension('max_elapsed_ms')).toBe('elapsed_time');
    expect(closureReasonForGuardDimension('no_progress')).toBe('no_progress');
    expect(closureReasonForGuardDimension('protocol_repair_exhausted')).toBe('protocol_repair_exhausted');
    expect(closureReasonForGuardDimension('duplicate_query_loop')).toBe('duplicate_query_loop');
    expect(closureReasonForGuardDimension('sources_exhausted')).toBe('sources_exhausted');
  });

  it('未收录的维度字符串返回 undefined（防御性兜底，不落库瞎猜）', () => {
    expect(closureReasonForGuardDimension('unknown_dimension')).toBeUndefined();
    expect(closureReasonForGuardDimension('self_assessed_sufficient')).toBeUndefined();
  });
});

describe('inferSubmissionOriginFromTranscript（老会话保守兼容兜底，P0-4b 起由 answerActorsV2.ts submissionOriginOf 接线）', () => {
  it('transcript 里的 submit_answer 来自系统代提交常量 → system_fallback', () => {
    const transcript: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [{ toolUseId: 'system_forced_submit', tool: 'submit_answer', input: { coverage: 'partial', answerDraft: 'x' } }] },
    ];
    expect(inferSubmissionOriginFromTranscript(transcript)).toBe('system_fallback');
  });

  // WP-12：值域重命名为 legacy_researcher（落库字面量仍是 'researcher'，映射见
  // persistence/registrySessionStore.ts）——本函数返回的是领域值，不是列值。
  it('transcript 里的 submit_answer 来自模型正常调用（非系统代提交常量）→ legacy_researcher', () => {
    const transcript: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [{ toolUseId: 'tu-model-1', tool: 'submit_answer', input: { coverage: 'complete', answerDraft: 'x' } }] },
    ];
    expect(inferSubmissionOriginFromTranscript(transcript)).toBe('legacy_researcher');
  });

  it('transcript 里找不到 submit_answer 调用 → undefined（不得乐观判定）', () => {
    const transcript: TranscriptEntry[] = [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'q1' } }] },
    ];
    expect(inferSubmissionOriginFromTranscript(transcript)).toBeUndefined();
  });
});

// ── WP-12：ResearchOutcome 组装（方案 §3.8 退出矩阵）─────────────────────────
//
// 三个字段的来源事实各不相同，逐个钉住：status=submit_answer 的 coverage；
// submissionOrigin=谁调的 submit_answer；packageTrigger=退出矩阵的行号；
// evidenceAliases=canonical progress 的 supportingAliases 并集。
describe('ResearchOutcome 组装', () => {
  // [阶段 6 删除]「模型自主判足提交 → legacy_researcher + gate_suff…」：legacy_researcher 出口只可能来自历史会话，其 outcome 重建由下面的「恢复路径」用例覆盖。

  // [阶段 6 删除]「guard 强制收口轮的模型提交 → legacy_researcher + g…」：同上。

  it('恢复路径（answer_pending 会话 resume）重建同一份 outcome：closureReason 决定 packageTrigger', async () => {
    const { deps } = await setup({
      sufficiencyGate: { judge: sufficientJudge() },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    // 会话已 answer_pending：resume 只从持久化事实重建 outcome，不再调模型。
    const resumed = await svc.resume({
      researchSessionId: SESSION_ID,
      signal: new AbortController().signal,
    });
    if (resumed.kind !== 'answer_submitted') throw new Error(`预期 answer_submitted，实得 ${resumed.kind}`);
    expect(resumed.researchOutcome).toMatchObject({
      status: 'complete',
      submissionOrigin: 'evidence_agent',
      // 判官判足 → 会话 closureReason=semantic_sufficient → gate_sufficient
      packageTrigger: 'gate_sufficient',
    });
  });
});

// ── 阶段 5：Coverage 复合 Gate（方案 §3.7 / §五-阶段5）─────────────────────
//
// coverage 会话在阶段 4 只能走旧 Researcher 通道；本节守它切到 Policy 通道之后的三件事：
// 零 Researcher 调用、遍历未完不许 complete、每 {revision, batch} 至多问一次判官。

describe('run · coverage 复合 Gate', () => {
  const CH1 = chapterRef('b1', 'c1.xhtml');
  const CH2 = chapterRef('b1', 'c2.xhtml');
  const COVERAGE_QUESTION = '作者为什么反对经验主义？';

  /** 两章、扁平目录 → 每章一个遍历单元 */
  const twoChapterStructure: BookStructure = {
    bookId: 'b1',
    title: '《活着》',
    toc: [
      { id: 'c1', label: '1 起', href: 'c1.xhtml', subitems: [] },
      { id: 'c2', label: '2 承', href: 'c2.xhtml', subitems: [] },
    ],
    chapters: [
      { id: 'cc-1', href: 'c1.xhtml', title: '1 起', charCount: 9_000, order: 0 },
      { id: 'cc-2', href: 'c2.xhtml', title: '2 承', charCount: 9_000, order: 1 },
    ],
  };

  /** coverage bootstrap 的骨架条目：归属遍历单元，但 contentKind='skeleton'，不是语义证据 */
  function skeletonHit(href: string): NormalizedSearchResult {
    const hit = bookHit(`skeleton-${href}`, { coverageUnitRef: chapterRef('b1', href) });
    return {
      ...hit,
      snippet: '',
      sourceCoverage: { sourceRef: 'book:b1', coverage: 'partial', reason: 'skeleton_first_paragraph' },
    };
  }

  function bodyHit(href: string): NormalizedSearchResult {
    return bookHit(`body-${href}`, { coverageUnitRef: chapterRef('b1', href) });
  }

  /** 判足桩：supportingAlias 取本批真实候选（Gate 输出校验要求 alias 必须在候选里） */
  const sufficientFor = (input: { candidates: Array<{ alias: string }> }) => ({
    verdict: 'sufficient' as const,
    decisionReason: '证据充分。',
    dimensions: [{
      id: SEED_GAP_ID,
      status: 'supported' as const,
      supportingAliases: [input.candidates[0].alias],
      analysis: 'ok',
    }],
    nextQueries: [],
  });

  /** bootstrap（空 query）交出骨架；覆盖遍历（问题原文 + 单元 targetRefs）交出该章正文 */
  function coverageSearchStub(deps: ResearcherLoopDeps, calls: Array<{ query: string; targetRefs?: string[] }>) {
    deps.toolExecutor.searchBooks = async input => {
      calls.push({ query: input.action.query, targetRefs: input.action.targetRefs });
      if (input.action.query === '') return [skeletonHit('c1.xhtml'), skeletonHit('c2.xhtml')];
      const refs = input.action.targetRefs ?? [];
      return refs
        .map(ref => ref.split(':').slice(2).join(':'))
        .filter(href => href)
        .map(href => bodyHit(href));
    };
  }

  it('coverage 会话零 Researcher 调用：骨架 → 按未覆盖单元补正文 → Gate 判足 → complete', async () => {
    const judge = vi.fn(async (input: { candidates: Array<{ alias: string; contentKind: string }> }) =>
      sufficientFor(input));
    const searchCalls: Array<{ query: string; targetRefs?: string[] }> = [];
    const { deps } = await setup({
      sufficiencyGate: { judge },
      coverageStructure: async () => twoChapterStructure,
    });
    coverageSearchStub(deps, searchCalls);

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // turn 0 是 bootstrap（空 query），turn 1 是两个未覆盖单元的确定性遍历检索。
    expect(searchCalls).toEqual([
      { query: '', targetRefs: ['book:b1'] },
      { query: COVERAGE_QUESTION, targetRefs: [CH1] },
      { query: COVERAGE_QUESTION, targetRefs: [CH2] },
    ]);
    // 遍历动作的出身是 coverage_policy（不是 gate_policy）：门禁据此豁免 canonical gap 闸。
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const traversal = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
      .flatMap(entry => entry.toolCalls)
      .filter(call => call.acquisition?.origin === 'coverage_policy');
    expect(traversal).toHaveLength(2);
    expect(traversal.every(call => call.acquisition?.gapId === undefined)).toBe(true);
  });

  it('骨架不算语义证据：只有骨架时不问判官（Gate 跳过），改由覆盖遍历推进', async () => {
    const judge = vi.fn(async (input: { candidates: Array<{ alias: string; contentKind: string }> }) =>
      sufficientFor(input));
    const searchCalls: Array<{ query: string; targetRefs?: string[] }> = [];
    const { deps } = await setup({
      sufficiencyGate: { judge },
      coverageStructure: async () => twoChapterStructure,
    });
    coverageSearchStub(deps, searchCalls);
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    // 判官只在正文候选出现之后被问；骨架轮（turn 1 开始时）不问。
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge.mock.calls[0][0].candidates.every(candidate => candidate.contentKind === 'body')).toBe(true);
    // §3.7 末段第 4 条：跳过必须留下结构化原因，而不是沉默。
    expect(traceSpies.traceV2SufficiencyGateSkipped).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
      reason: 'no_semantic_candidates',
    }));
  });

  it('覆盖未完（有未触达单元）时，即便语义充分也继续覆盖而不是 complete', async () => {
    const judge = vi.fn(async (input: { candidates: Array<{ alias: string; contentKind: string }> }) =>
      sufficientFor(input));
    const searchCalls: Array<{ query: string; targetRefs?: string[] }> = [];
    const { deps } = await setup({
      sufficiencyGate: { judge },
      coverageStructure: async () => twoChapterStructure,
    });
    // bootstrap 只覆盖 c1（模拟骨架截断 / 降级取样），c2 恒无候选 → 政策不通过
    deps.toolExecutor.searchBooks = async input => {
      searchCalls.push({ query: input.action.query, targetRefs: input.action.targetRefs });
      if (input.action.query === '') return [skeletonHit('c1.xhtml')];
      const refs = input.action.targetRefs ?? [];
      return refs.includes(CH1) ? [bodyHit('c1.xhtml')] : [];
    };

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    // 语义早已判足，但 c2 始终未触达 → 不允许 complete，最终按 guard 口径 partial 收口。
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    // 未覆盖单元 c2 被反复列为遍历目标（直到动作已消费/预算耗尽），而不是被忽略。
    expect(searchCalls.some(call => call.targetRefs?.includes(CH2))).toBe(true);
  });

  it('批次幂等：每个 {revision, batch} 至多一次模型调用，恢复重跑不重复问判官', async () => {
    const judge = vi.fn(async (input: { candidates: Array<{ alias: string; contentKind: string }> }) =>
      sufficientFor(input));
    const searchCalls: Array<{ query: string; targetRefs?: string[] }> = [];
    const { deps } = await setup({
      sufficiencyGate: { judge },
      coverageStructure: async () => twoChapterStructure,
    });
    coverageSearchStub(deps, searchCalls);
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });
    const callsAfterRun = judge.mock.calls.length;

    await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });
    expect(judge).toHaveBeenCalledTimes(callsAfterRun);

    // 判定随 assistant 记录落库时带上批次号，canonical 合并据此按 {revision, batch} 去重。
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const assessments = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && Boolean(entry.gateAssessment))
      .map(entry => entry.gateAssessment!);
    expect(assessments.length).toBeGreaterThan(0);
    expect(assessments.every(assessment => Boolean(assessment.batchId))).toBe(true);
  });
});
