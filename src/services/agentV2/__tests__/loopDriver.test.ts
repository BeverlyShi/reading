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
import type { ActionResolverService } from '../research/actionResolver';
import { FORCED_CLOSURE_MAX_TOKENS } from '../research/researcherCall';
import { assembleMessages } from '../research/loopMessages';
import { deriveEntranceAssessment } from '../research/evidenceAssessment';
import { deriveResearchProgress } from '../research/researchProgress';
import type { LlmMessage } from '../../llm/types';
import type { ResearcherCallInput, ResearcherCallService } from '../services';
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
} = {}): Extract<ProbeDecision, { kind: 'investigate' }> {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: '作者为什么反对经验主义？',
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

interface ScriptTurn {
  content?: string;
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}

/**
 * #16：search_books/search_web 从研究环第 1 轮起结构必填 assessment/gapId。绝大多数脚本
 * 测的是这道机制之外的行为，逐个手写 assessment 会淹没测试意图——脚本没显式带 assessment
 * 时统一补一份满足闸门的最小默认值（gapId 同步跟上，除非脚本自己已指定）；显式带了
 * assessment 的脚本（P0-3 相关用例）原样透传，不覆盖。
 */
const DEFAULT_TEST_ASSESSMENT = SEED_ASSESSMENT;

const DEFAULT_COMPLETE_ASSESSMENT = {
  answerDimensions: SEED_ASSESSMENT.answerDimensions.map(dimension => ({
    ...dimension,
    status: 'supported' as const,
    supportingAliases: ['src_1'],
  })),
  verdict: 'sufficient_complete' as const,
};

function withDefaultAssessment(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (name === 'submit_answer' && args.coverage === 'complete' && args.assessment === undefined) {
    return typeof args.answerDraft === 'string' && args.answerDraft.includes('[[cite:src_1]]')
      ? { ...args, assessment: DEFAULT_COMPLETE_ASSESSMENT }
      : { ...args, coverage: 'partial', limitations: args.limitations ?? ['测试夹具没有可验证证据'] };
  }
  if ((name !== 'search_books' && name !== 'search_web') || args.assessment !== undefined) return args;
  return { ...args, gapId: args.gapId ?? 'd1' };
}

function scriptedCallService(scripts: ScriptTurn[]) {
  const capturedCalls: ResearcherCallInput[] = [];
  let index = 0;
  const service: ResearcherCallService = {
    async call(input) {
      capturedCalls.push(input);
      const script = scripts[index];
      if (!script) throw new Error(`scriptedCallService: 第 ${index} 次调用没有预置脚本`);
      index += 1;
      return {
        content: script.content ?? '',
        finishReason: 'tool_calls',
        toolCalls: script.toolCalls.map(t => ({
          id: t.id,
          type: 'function',
          function: { name: t.name, arguments: JSON.stringify(withDefaultAssessment(t.name, t.args)) },
        })),
      };
    },
  };
  return { service, capturedCalls, callCount: () => index };
}

interface SetupOptions {
  scripts?: ScriptTurn[];
  guard?: LoopGuard;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  resources?: ResourceDescriptor[];
  sufficiencyGate?: SufficiencyGateService;
  /** WP-13：可选 Action Resolver（只在意图不可映射 / 首次 no-revision 换向时被问） */
  actionResolver?: ActionResolverService;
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

  const { service: call, capturedCalls, callCount } = scriptedCallService(opts.scripts ?? []);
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
    call,
    ...(opts.sufficiencyGate ? { sufficiencyGate: opts.sufficiencyGate } : {}),
    ...(opts.actionResolver ? { actionResolver: opts.actionResolver } : {}),
    ...(opts.coverageStructure ? { coverageStructure: opts.coverageStructure } : {}),
    eventSink,
    guard: opts.guard ?? neverStopGuard,
    now: () => new Date().toISOString(),
  };

  return { deps, events, capturedCalls, callCount, repository, searchBooksCalls };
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

// ── 1. 单跳快速路径 ─────────────────────────────────────────────────────

describe('run · 单跳快速路径', () => {
  // WP-13：本例是**旧 Researcher 通道**（未装配 Gate）的既有语义，原样保留。
  it('旧通道：relevance 的 Turn 0 只登记清单，第一条实际搜索由 Researcher 在下一轮发起', async () => {
    const { deps, searchBooksCalls, capturedCalls } = await setup({
      scripts: [
        {
          toolCalls: [{
            id: 'tu-search',
            name: 'search_books',
            args: { query: 'q1', gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT },
          }],
        },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    expect(searchBooksCalls).toEqual([{ query: 'q1', targetRefs: ['book:b1'] }]);
    const firstMessages = JSON.stringify(capturedCalls[0].messages);
    expect(firstMessages).toContain('begin_research');
    expect(firstMessages).toContain('回答所需的核心证据');
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(entry => entry.kind === 'assistant' && entry.turnIndex === 0);
    expect(seed && seed.kind === 'assistant' ? seed.toolCalls.map(call => call.tool) : []).toEqual(['begin_research']);
  });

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
      nextAcquisitions: [],
    }));
    const { deps, callCount, searchBooksCalls } = await setup({
      // 目标书与用户问题同为中文：合成 query 直接用 resolvedQuestion（语言一致，闸门放行）
      resourceLanguage: 'zh',
      sufficiencyGate: { judge },
      // 合成的 query 就是冻结契约里的 resolvedQuestion
      bookResultsByQuery: { '作者为什么反对经验主义？': [bookHit('c1')] },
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
    expect(callCount()).toBe(0);
  });

  it('Policy 通道：首搜 query 与目标资源语言明显不符时不合成（避开第 5 道闸硬拒），交 Resolver 起步', async () => {
    // 用户问题是中文、目标书是英文：合成 query 必被 query_language_mismatch 拒死，白烧一轮。
    // 复用同一个机械判据提前放弃，改由 Resolver 按 resourceLanguage 给出第一条 query。
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '已覆盖。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
      }],
      nextAcquisitions: [],
    }));
    const resolve: ActionResolverService['resolve'] = vi.fn(async () => ({
      kind: 'search' as const,
      gapId: SEED_GAP_ID,
      query: 'why the author rejects empiricism',
      queryLanguage: 'en' as const,
      rationale: '按目标资料语言起步。',
    }));
    const { deps, callCount, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      actionResolver: { resolve },
      bookResultsByQuery: { 'why the author rejects empiricism': [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    expect(seed?.toolCalls.map(call => call.tool)).toEqual(['begin_research']);
    expect(vi.mocked(resolve).mock.calls[0][0]).toMatchObject({ cause: 'no_revision_redirect' });
    expect(searchBooksCalls.map(call => call.query)).toEqual(['why the author rejects empiricism']);
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    expect(callCount()).toBe(0);
  });

  it('旧通道（Gate 未装配）不合成首搜：既有语义不回归', async () => {
    const { deps, searchBooksCalls } = await setup({
      // 阶段 5（§3.7）：判据收窄后，「无唯一资源语言」已不再退回旧通道（宽松模式，见下方
      // 「语言判不出仍走 Policy 通道」用例）。旧通道只剩「Gate 未装配」这一个可达面——
      // 本用例改为不装配 Gate，被测行为（旧通道不合成首搜、由模型自主检索）逐字不变。
      scripts: [
        { toolCalls: [{ id: 'tu-search', name: 'search_books', args: { query: 'q1', gapId: SEED_GAP_ID } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const seed = transcript.find(
      (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
        entry.kind === 'assistant' && entry.turnIndex === 0,
    );
    expect(seed?.toolCalls.map(call => call.tool)).toEqual(['begin_research']);
    expect(searchBooksCalls.map(call => call.query)).toEqual(['q1']);
  });

  it('begin_research 后崩溃再 resume：从 transcript 重建完全相同的入口 assessment 与消息前缀', async () => {
    const { deps } = await setup({
      guard: {
        check() {
          throw new Error('simulated process crash after turn 0 persistence');
        },
      },
    });
    const firstProcess = createResearcherLoopService(deps);
    await expect(firstProcess.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    })).rejects.toThrow('simulated process crash');

    const persistedTranscript = await transcriptStore.loadTranscript(SESSION_ID);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('crash 后研究会话未持久化');
    expect(deriveEntranceAssessment(persistedTranscript)).toEqual(SEED_ASSESSMENT);
    const expectedMessages = assembleMessages(session, persistedTranscript);

    let resumedInput: ResearcherCallInput | undefined;
    deps.guard = neverStopGuard;
    deps.call = {
      async call(input) {
        resumedInput = input;
        return {
          content: '',
          finishReason: 'tool_calls',
          toolCalls: [{
            id: 'tu-submit-after-resume',
            type: 'function',
            function: {
              name: 'submit_answer',
              arguments: JSON.stringify({ coverage: 'partial', answerDraft: '可恢复回答', limitations: ['无证据'] }),
            },
          }],
        };
      },
    };
    const secondProcess = createResearcherLoopService(deps);
    await expect(secondProcess.resume({
      researchSessionId: SESSION_ID,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ kind: 'answer_submitted', answerDraft: '可恢复回答' });

    // 阶段 3（§3.5）：canonical 进度快照作为**尾部**消息追加（同 Gate 判足时的 handoff），
    // 前缀逐字节不变——恢复重建的前缀仍与崩溃前完全一致，只是尾部多一条系统维护的进度。
    expect(resumedInput?.messages.slice(0, expectedMessages.length)).toEqual(expectedMessages);
    expect(resumedInput?.messages).toHaveLength(expectedMessages.length + 1);
    expect(resumedInput?.messages[expectedMessages.length]).toMatchObject({ role: 'user' });
    expect(String(resumedInput?.messages[expectedMessages.length].content))
      .toContain('研究进度（由系统依据受校验的证据判定维护');
    expect(deriveEntranceAssessment(await transcriptStore.loadTranscript(SESSION_ID))).toEqual(SEED_ASSESSMENT);
  });

  it('coverage 无 initialSearchCalls：代码先执行空 query bootstrap，下一轮模型才被调用', async () => {
    const { deps, callCount, capturedCalls, searchBooksCalls } = await setup({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: { coverage: 'complete', answerDraft: '概述 [[cite:src_1]]' },
        }],
      }],
      bookResultsByQuery: { '': [bookHit('coverage-c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    expect(searchBooksCalls).toEqual([{ query: '', targetRefs: ['book:b1'] }]);
    expect(callCount()).toBe(1);
    expect(JSON.stringify(capturedCalls[0].messages)).toContain('snippet-coverage-c1');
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
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: { coverage: 'partial', answerDraft: '概述', limitations: ['三本书的 bootstrap 均零命中'] },
        }],
      }],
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

    expect(outcome.kind).toBe('answer_submitted');
    // 3 次 bootstrap 全部落在 turn 0，每次目标不同、query 均为空串（coverage 结构直读）
    expect(searchBooksCalls).toEqual([
      { query: '', targetRefs: ['book:b1'] },
      { query: '', targetRefs: ['book:b2'] },
      { query: '', targetRefs: ['book:b3'] },
    ]);
    // 核心断言：3 次 bootstrap 全部不计入补搜预算（deriveBudgetState 的 spentSearchCalls 排除
    // coverage 会话 turn 0 的 search_books 消耗，见 persistence/registryAttemptStore.ts）。
    const state = await registryStore.deriveBudgetState(SESSION_ID);
    expect(state.spentSearchCalls).toBe(0);
    expect(state.limits.searchCalls).toBe(4); // 补搜预算本身不因 bootstrap 目标数而变化
  });

  it('section 结构范围（5 章同书）合并成一次 bootstrap 调用，不被 slice(0,3) 截断', async () => {
    const sectionChapterRefs = [5, 6, 7, 8, 9].map(n => chapterRef('b1', `${n}.xhtml`));
    const coverageSearch = vi.fn(async (input: { actionId: string; targetRef: string; targetRefs?: string[] }) => ({
      results: (input.targetRefs ?? [input.targetRef]).map(ref => bookHit(`ch-${ref}`)),
      contextText: '本部分包含以下章节：\n- 5\n- 6\n- 7\n- 8\n- 9\n\n注意：以此结构为准，并在回答中指出差异。',
    }));
    const { deps } = await setup({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: { coverage: 'complete', answerDraft: '概述 [[cite:src_1]]' },
        }],
      }],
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
    // 5 章合并进同一次 search_books 调用，只产生 1 条 attempt，不是 5 条也不被截到 3 条
    expect(searchBooksCalls).toHaveLength(1);
    expect(searchBooksCalls[0].targetRefs).toEqual(sectionChapterRefs);
    // 底层 searchCoverageBooks 只被调用一次，携带全部 5 个成员章节 ref（共享预算，非 5 次独立读取）
    expect(coverageSearch).toHaveBeenCalledTimes(1);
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
    const { deps, callCount } = await setup({
      scripts: [
        {
          toolCalls: [{
            id: 'tu-gap',
            name: 'search_books',
            args: { query: '治疗机制缺口', targetRefs: ['book:b1'] },
          }],
        },
        {
          toolCalls: [{
            id: 'tu-submit',
            name: 'submit_answer',
            args: { coverage: 'complete', answerDraft: '概述 [[cite:src_1]] [[cite:src_2]]' },
          }],
        },
      ],
    });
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
    expect(callCount()).toBe(2);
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
        entry.kind === 'tool_result' && entry.toolUseId === 'tu-gap',
    );
    expect(bootstrapResult?.content).toContain('目录结构');
    expect(relevanceResult?.content).not.toContain('目录结构');
    expect((await registryStore.loadResearchSessionV2(SESSION_ID))?.contract.evidenceGoal).toBe('coverage');
    expect(await registryStore.citableCandidatesForSession(SESSION_ID)).toHaveLength(2);
  });

  it('种子检索 + 1 次模型调用返回 submit_answer(complete) → answer_pending，模型调用数=1', async () => {
    const { deps, callCount, searchBooksCalls, capturedCalls } = await setup({
      scripts: [{
        toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' } }],
      }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete', researchSessionId: SESSION_ID });
    expect(callCount()).toBe(1);
    expect(searchBooksCalls).toEqual([{ query: 'q1', targetRefs: ['book:b1'] }]);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
    // 延迟优化第二轮：非 coverage（relevance）会话不受 coverage 预算硬闸影响，searchCalls 仍是默认 12
    expect(session?.budgetLimits.searchCalls).toBe(12);
    // 延迟优化第三轮：正常研究轮不传 maxTokens 覆盖，沿用默认实现的 4000
    expect(capturedCalls[0].maxTokens).toBeUndefined();
  });

  it('P0-3：submit_answer 携带 sufficient assessment → closureReason=semantic_sufficient（落库路径之一）', async () => {
    const { deps } = await setup({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: {
            coverage: 'complete',
            answerDraft: '答案 [[cite:src_1]]',
            assessment: DEFAULT_COMPLETE_ASSESSMENT,
          },
        }],
      }],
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
    expect(session?.submissionOrigin).toBe('legacy_researcher');
    expect(session?.closureReason).toBe('semantic_sufficient');
  });

  it('阶段3：submit_answer complete 不带 assessment 且 prior 仍 missing → 不进入 answer_pending', async () => {
    const { deps } = await setup({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit', name: 'submit_answer',
          args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]', assessment: null },
        }],
      }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await expect(svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    })).rejects.toThrow('coverage=complete');

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).not.toBe('answer_pending');
  });

  it('complexity=single_point：会话预算硬闸——searchCalls 从默认 12 收紧到 5', async () => {
    const { deps } = await setup({
      scripts: [{
        toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' } }],
      }],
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
      scripts: [{
        toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' } }],
      }],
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
      scripts: [{
        toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' } }],
      }],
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

describe('run · 多轮', () => {
  it('首批结果 → 再发 2 个检索 → submit_answer(partial) 带 limitations；transcript 轮次递增；messages 前缀稳定', async () => {
    const { deps, callCount, capturedCalls } = await setup({
      scripts: [
        {
          toolCalls: [
            { id: 'tu-2', name: 'search_books', args: { query: 'q2' } },
            { id: 'tu-3', name: 'search_web', args: { query: 'q3' } },
          ],
        },
        {
          toolCalls: [{
            id: 'tu-submit',
            name: 'submit_answer',
            args: { coverage: 'partial', answerDraft: '部分答案', limitations: ['未查到最新数据'] },
          }],
        },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
      webResultsByQuery: { q3: [{ resultRef: 'res:web:1', actionId: 'n/a', questionId: 'loop', source: 'web', title: 'T', snippet: 'S', citable: true, web: { url: 'http://a.com' } }] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial', limitations: ['未查到最新数据'] });
    expect(callCount()).toBe(2);

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const turnIndexes = new Set(transcript.map(e => e.turnIndex));
    expect(turnIndexes).toEqual(new Set([0, 1, 2]));

    // 前缀稳定性：第 2 次模型调用看到的 messages 是第 1 次的严格前缀 + 尾部追加。
    // 阶段 3（§3.5）起每轮尾部多挂一条 canonical 进度消息（同 Gate 判足时的 handoff），它不
    // 落 transcript、逐轮重算，所以「共享前缀」是**去掉这条尾巴之后**的部分——历史消息仍然
    // 一个字节都没被改写，这正是自动前缀缓存要的性质。
    const first = capturedCalls[0].messages;
    const second = capturedCalls[1].messages;
    const firstBody = first.slice(0, first.length - 1);
    expect(String(first[first.length - 1].content)).toContain('研究进度（由系统依据受校验的证据判定维护');
    expect(String(second[second.length - 1].content)).toContain('研究进度（由系统依据受校验的证据判定维护');
    expect(second.slice(0, firstBody.length)).toEqual(firstBody);
    expect(second.length).toBeGreaterThan(first.length);
  });
});

// ── 3. 工具注册状态机 ────────────────────────────────────────────────────

describe('run · 工具注册状态机', () => {
  it('正常轮：tools 含 search_books/search_web/read_page/submit_answer，toolChoice=required', async () => {
    const { deps, capturedCalls } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] }],
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    const names = (capturedCalls[0].tools as Array<{ function: { name: string } }>).map(t => t.function.name).sort();
    // 阶段 3：工具面不再有 update_research_progress（canonical 状态由 Gate 判定唯一写入）
    expect(names).toEqual(['read_page', 'search_books', 'search_web', 'submit_answer']);
    expect(capturedCalls[0].toolChoice).toBe('required');
  });

  it('guard 返回 force_closure：tools 仅 submit_answer，toolChoice 为 named submit_answer', async () => {
    let calls = 0;
    const guard: LoopGuard = {
      check: () => { calls += 1; return calls >= 1 ? { forceClosure: { dimension: 'max_turns' } } : 'continue'; },
    };
    const { deps, capturedCalls } = await setup({
      guard,
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: 'x [[cite:src_1]]', limitations: ['d1 尚未获得完整支持'],
      } }] }],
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

    const names = (capturedCalls[0].tools as Array<{ function: { name: string } }>).map(t => t.function.name);
    expect(names).toEqual(['submit_answer']);
    expect(capturedCalls[0].toolChoice).toEqual({ type: 'function', function: { name: 'submit_answer' } });
  });

  it('guard 返回 blocked：session → blocked，outcome blocked', async () => {
    const guard: LoopGuard = { check: () => ({ blocked: { reasonCode: 'budget_exhausted', message: '预算耗尽' } }) };
    const { deps } = await setup({ guard, scripts: [] });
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
      nextAcquisitions: [],
    }));
    const { deps, callCount } = await setup({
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
    expect(callCount()).toBe(0);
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
      action: 'submit_answer_only',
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
        nextAcquisitions: [{
          kind: 'search' as const,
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
        nextAcquisitions: [],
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
    const { deps, searchBooksCalls, callCount } = await setup({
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
    // WP-13：常规 insufficient → 继续取证 → 判足 → complete 全程零 Researcher 调用
    expect(callCount()).toBe(0);
    expect(searchBooksCalls.map(call => call.query)).toEqual(['coffee alcohol pattern', nextQuery]);
    expect(searchBooksCalls[1].targetRefs).toEqual(['book:b1']);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenNthCalledWith(1, SESSION_ID, expect.objectContaining({
      verdict: 'insufficient', action: 'auto_search',
    }));
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenNthCalledWith(2, SESSION_ID, expect.objectContaining({
      verdict: 'sufficient', action: 'submit_answer_only',
    }));
    // 阶段 2（§3.12 故障矩阵第 11 行）：第二批证据形成新 revision，R0 的判定不被复用——
    // 两次 Gate 各绑一个 revision，收口用的是最新那一份。
    const revisions = traceSpies.traceV2SufficiencyGate.mock.calls
      .map(call => (call[1] as { evidenceRevisionId: string }).evidenceRevisionId);
    expect(new Set(revisions).size).toBe(2);
  });

  // WP-13：意图无法安全映射（这里：该 gap 的检索模板缺 targetRefs 以外的信息 / 意图指向的
  // 动作已消费）不再 fail-open 回 Researcher，而是交给可选 Action Resolver 换一次方向。
  it('不足判定无法安全映射 → 交 Action Resolver 换向，动作 origin=action_resolver', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce({
        verdict: 'insufficient',
        decisionReason: '仍缺少核心证据。',
        dimensions: [{
          id: SEED_GAP_ID, status: 'missing', supportingAliases: [], analysis: '仍未覆盖。',
        }],
        // 这条意图会被映射并执行，但检索返回空 → 无新 revision；下一轮复用同一份 assessment 时
        // 它已在 consumedActionKeys 里被剔除，Runtime 因此再也判不出安全动作（§3.1 优先级 6）。
        nextAcquisitions: [{
          kind: 'search', gapId: SEED_GAP_ID, query: 'unmappable', queryLanguage: 'en', rationale: 'x',
        }],
      })
      .mockResolvedValueOnce({
        verdict: 'sufficient',
        decisionReason: '已覆盖。',
        dimensions: [{
          id: SEED_GAP_ID, status: 'supported', supportingAliases: ['src_2'], analysis: '完整。',
        }],
        nextAcquisitions: [],
      });
    const resolve: ActionResolverService['resolve'] = vi.fn(async () => ({
      kind: 'search' as const,
      gapId: SEED_GAP_ID,
      query: 'author critique of empiricism evidence',
      queryLanguage: 'en' as const,
      rationale: '换个角度补查直接论证。',
    }));
    const { deps, callCount, searchBooksCalls } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      actionResolver: { resolve },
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
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(vi.mocked(resolve).mock.calls[0][0]).toMatchObject({
      cause: 'no_mappable_intent',
      consumedQueries: ['q1', 'unmappable'],
    });
    expect(callCount()).toBe(0);
    expect(searchBooksCalls.map(call => call.query))
      .toEqual(['q1', 'unmappable', 'author critique of empiricism evidence']);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const resolved = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
      .flatMap(entry => entry.toolCalls)
      .filter(call => call.acquisition?.origin === 'action_resolver');
    expect(resolved).toHaveLength(1);
    expect(resolved[0].input).toMatchObject({ gapId: SEED_GAP_ID, query: 'author critique of empiricism evidence' });
  });

  it('Resolver 换向至多一次：第二次仍不可映射时按现有降级收 partial，不回旧 Researcher', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'insufficient' as const,
      decisionReason: '仍缺少核心证据。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。',
      }],
      nextAcquisitions: [{
        kind: 'search' as const, gapId: SEED_GAP_ID, query: 'unmappable', queryLanguage: 'en' as const, rationale: 'x',
      }],
    }));
    const resolve = vi.fn(async () => ({
      kind: 'search' as const,
      gapId: SEED_GAP_ID,
      query: 'author critique of empiricism evidence',
      queryLanguage: 'en' as const,
      rationale: '换个角度。',
    }));
    const { deps, callCount } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      actionResolver: { resolve },
      // 换向后的 query 命中同一段材料 → 无新 revision、无新 assessment，换向额度已用尽
      bookResultsByQuery: { q1: [bookHit('c1')], 'author critique of empiricism evidence': [bookHit('c1')] },
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    expect(resolve).toHaveBeenCalledTimes(1); // MAX_RESOLVER_REDIRECTS = 1
    expect(callCount()).toBe(0);
    expect(outcome).toMatchObject({
      kind: 'answer_submitted',
      coverage: 'partial',
      researchOutcome: expect.objectContaining({
        submissionOrigin: 'evidence_agent',
        packageTrigger: 'guard_limit',
      }),
    });
    // partial 的 limitations 由开放 required 缺口生成（内容性说明，不写过程叙事）
    expect(outcome.kind === 'answer_submitted' && outcome.limitations)
      .toEqual(['未能取得支撑「回答所需的核心证据」的证据']);
  });

  it('Gate 调用失败时 fail-safe：不回旧 Researcher，按现有降级收 partial', async () => {
    const { deps, callCount } = await setup({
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
    // 研究不被阻断（证据保住、走正常答案链），但也不把决策权交回旧 Researcher
    expect(callCount()).toBe(0);
  });

  it('同一 revision 重放复用已完成 Gate operation，不二次调用判官', async () => {
    // WP-13：驱动第二轮的不再是模型的不服从轮，而是 Resolver 换向——换向后的 query 只命中
    // 已有别名（无新 revision），第三轮因此复用同一份 Gate operation，判官仍只被问一次。
    const judge = vi.fn(async () => ({
      verdict: 'insufficient' as const,
      decisionReason: '仍缺少核心证据。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。',
      }],
      nextAcquisitions: [{
        kind: 'search' as const, gapId: SEED_GAP_ID, query: 'unmappable', queryLanguage: 'en' as const, rationale: 'x',
      }],
    }));
    const { deps, callCount } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      actionResolver: {
        resolve: vi.fn(async () => ({
          kind: 'search' as const,
          gapId: SEED_GAP_ID,
          query: 'q2',
          queryLanguage: 'en' as const,
          rationale: '换向。',
        })),
      },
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

    expect(outcome.kind).toBe('answer_submitted');
    expect(callCount()).toBe(0);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenCalledTimes(1);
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
      nextAcquisitions: [],
    }));
    const { deps, callCount } = await setup({
      sufficiencyGate: { judge },
      scripts: [],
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
    expect(callCount()).toBe(0);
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
    nextAcquisitions: [{
      kind: 'search' as const,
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
    nextAcquisitions: [],
  };
  const SUBMIT = {
    id: 'tu-submit', name: 'submit_answer',
    args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]' },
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
      scripts: [{ toolCalls: [SUBMIT] }],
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

  // WP-13：驱动 read_page 的不再是模型自主调用，而是 Action Resolver 的换向建议（模型自主
  // 取证面已在 Policy 驱动通道里切断）。断言的核心不变：读页产出新别名 → 新 revision →
  // Gate 恰好再判一次，Gate 次数 === revision 数。
  it('故障矩阵第 8 行：read_page 产出新别名 → 新 revision → Gate 恰好 1 次（合计 2 次 = revision 数）', async () => {
    const judge = vi.fn()
      .mockResolvedValueOnce(insufficientUnmappable)
      .mockResolvedValueOnce(sufficient);
    const { deps } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      actionResolver: {
        resolve: vi.fn(async () => ({
          kind: 'expand_page' as const, gapId: SEED_GAP_ID, targetAlias: 'src_2', rationale: '读正文。',
        })),
      },
      // 种子检索同时带回一条 web 命中：让登记簿里有可展开的 web 别名，同时**不产生**
      // search_web 的 gap 模板——否则 Gate 的下一条 query 会被确定性映射成自动检索轮，
      // 走不到换向路径（search_books 模板缺 targetRefs，Gate 侧恒不可映射）。
      bookResultsByQuery: { q1: [bookHit('c1'), webHit('a', 'https://example.com/a')] },
      pageByUrl: {
        'https://example.com/a': {
          title: '经验主义批评',
          content: [
            '作者反对经验主义的核心理由在于，经验主义把可观察经验当作全部知识的来源，'
            + '因而无法解释理论概念的形成过程。',
            '本站还提供其他与本主题无关的读书笔记与生活随笔，内容涉及旅行、烹饪与摄影等日常话题。',
          ].join('\n\n'),
        },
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
    // 读页登记了新的可引用别名 → 新 revision → 第二次（也是最后一次）Gate
    const candidates = await registryStore.citableCandidatesForSession(SESSION_ID);
    expect(candidates.some(candidate => candidate.origin === 'read_page')).toBe(true);
    expect(judge).toHaveBeenCalledTimes(2);
    // relevance 模式：Gate 调用次数 === revision 数，且每个 revision 只被评估一次
    const revisionIds = revisionIdsOf();
    expect(revisionIds).toHaveLength(2);
    expect(new Set(revisionIds).size).toBe(2);
  });

  it('故障矩阵第 8 行（intent 驱动版）：Gate 的 expand_page 直接合成 read_page，新证据再判足收口', async () => {
    // WP-9 §3.6 精读快速路径：Gate 说「这条 web 摘要的正文可能补上缺口」，Runtime 校验来源、
    // 已读状态与 pageReads 预算后自己合成 read_page——这一轮不问模型（callCount 只记提交轮）。
    const expandPage = {
      verdict: 'insufficient' as const,
      decisionReason: '摘要不足，正文可能有机制。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。',
      }],
      nextAcquisitions: [{
        kind: 'expand_page' as const,
        gapId: SEED_GAP_ID,
        targetAlias: 'src_2',
        rationale: '摘要只有结论，正文应有论证。',
      }],
    };
    const judge = vi.fn()
      .mockResolvedValueOnce(expandPage)
      .mockResolvedValueOnce(sufficient);
    const { deps, callCount, events } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1'), webHit('a', 'https://example.com/a')] },
      pageByUrl: {
        'https://example.com/a': {
          title: '经验主义批评',
          content: [
            '作者反对经验主义的核心理由在于，经验主义把可观察经验当作全部知识的来源，'
            + '因而无法解释理论概念的形成过程。',
            '本站还提供其他与本主题无关的读书笔记与生活随笔，内容涉及旅行、烹饪与摄影等日常话题。',
          ].join('\n\n'),
        },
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

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // WP-13：合成取证轮与判足收口轮都不经模型——整条路径的 Researcher 调用数为 0
    expect(callCount()).toBe(0);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const synthesized = transcript.filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
      entry.kind === 'assistant').flatMap(entry => entry.toolCalls)
      .filter(call => call.tool === 'read_page');
    expect(synthesized).toHaveLength(1);
    expect(synthesized[0].input).toEqual({ alias: 'src_2' });
    // WP-10：动作出身读结构化 origin，不再靠 toolUseId 前缀（`sufficiency-*`）反推；
    // gapId 在 acquisition 元信息上承载，不进 input（input 必须与模型自己调用时逐字相同）。
    expect(synthesized[0].acquisition).toEqual({
      origin: 'gate_policy',
      gapId: SEED_GAP_ID,
      actionKey: acquisitionActionKey('read_page', { alias: 'src_2' }),
    });
    // 读页登记新别名 → 新 revision → 第二次 Gate 判足
    const candidates = await registryStore.citableCandidatesForSession(SESSION_ID);
    expect(candidates.some(candidate => candidate.origin === 'read_page')).toBe(true);
    expect(judge).toHaveBeenCalledTimes(2);
    expect(new Set(revisionIdsOf()).size).toBe(2);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenNthCalledWith(1, SESSION_ID, expect.objectContaining({
      verdict: 'insufficient', action: 'auto_read_page',
    }));
    // Trace 对账（§3.10）：Gate 记的 auto_read_page 与相位事件的 origin、transcript 里落库的
    // acquisition.origin 必须是同一件事的三处呈现，任何一处靠猜都会让评测口径分叉。
    const acquiring = events.filter(event => event.type === 'research_agent_phase_started'
      && event.phase === 'acquiring');
    expect(acquiring.filter(event => 'acquisitionOrigin' in event
      && event.acquisitionOrigin === 'gate_policy')).toHaveLength(1);
  });

  it('expand_page 指向书内别名（非法 intent）→ 判定不进入路由，fail-safe 到确定性收口', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'insufficient' as const,
      decisionReason: '摘要不足。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '仍未覆盖。',
      }],
      nextAcquisitions: [{
        // src_1 是书内候选：§3.4 只允许精读 web 来源，解析当场拒绝
        kind: 'expand_page' as const, gapId: SEED_GAP_ID, targetAlias: 'src_1', rationale: '读正文。',
      }],
    }));
    const { deps, callCount } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1'), webHit('a', 'https://example.com/a')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    // 校验不过的输出既不落 Trace，也不生成任何动作。WP-13：不再回到 Researcher 自主取证，
    // 而是（没有 Resolver 时）按 Policy 同一口径确定性收口，证据仍进答案链。
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    expect(traceSpies.traceV2SufficiencyGate).not.toHaveBeenCalled();
    expect(callCount()).toBe(0);
  });

  it('故障矩阵第 4 行：新 query 只返回登记簿已有候选 → 消耗调用预算、无新 revision、Gate 不重复', async () => {
    // WP-13：第二条 query 由 Gate intent 直接映射（模型自主检索面已切断），其余断言不变。
    const judge = vi.fn(async () => ({
      ...insufficientUnmappable,
      nextAcquisitions: [{
        kind: 'search' as const, gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en' as const, rationale: '换个说法。',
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

    expect(outcome.kind).toBe('answer_submitted');
    expect(searchBooksCalls.map(call => call.query)).toEqual(['q1', 'q2']);
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(2); // 真实工具预算照常消耗
    const candidates = await registryStore.citableCandidatesForSession(SESSION_ID);
    expect(candidates).toHaveLength(1); // 没有新别名 → 没有新 revision
    expect(judge).toHaveBeenCalledTimes(1); // 判官不因同一批证据被问第二次
    expect(new Set(revisionIdsOf()).size).toBe(1);
  });
});

// ── 4. 协议错误 ──────────────────────────────────────────────────────────

describe('run · 协议错误', () => {
  it('零工具调用 → 一次修复重试成功', async () => {
    const { deps, callCount } = await setup({
      scripts: [
        { toolCalls: [] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] },
      ],
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(2);
  });

  it('零工具调用重试仍零 → blocked invalid_researcher_output', async () => {
    const { deps, callCount } = await setup({ scripts: [{ toolCalls: [] }, { toolCalls: [] }] });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'blocked', reasonCode: 'invalid_researcher_output' });
    expect(callCount()).toBe(2);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('blocked');
  });

  it('未知工具名 → 结构化拒绝 tool_result（unknown_tool），兄弟合法调用正常执行', async () => {
    const { deps, events } = await setup({
      scripts: [
        {
          toolCalls: [
            { id: 'tu-unknown', name: 'search_wikipedia', args: { query: 'q1' } },
            { id: 'tu-books', name: 'search_books', args: { query: 'q1' } },
          ],
        },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    type ToolResultEntry = Extract<TranscriptEntry, { kind: 'tool_result' }>;
    const unknownResult = transcript.find(
      (e): e is ToolResultEntry => e.kind === 'tool_result' && e.toolUseId === 'tu-unknown',
    );
    const booksResult = transcript.find(
      (e): e is ToolResultEntry => e.kind === 'tool_result' && e.toolUseId === 'tu-books',
    );
    expect(unknownResult).toMatchObject({ errorCode: 'unknown_tool', isError: true });
    expect(booksResult?.isError).toBeFalsy();
    expect(events.some(e => e.type === 'research_turn_violation' && e.violation === 'unknown_tool')).toBe(true);
  });

  it('submit_answer 与其他工具同轮 → 其余调用以 research_ended 拒绝 + 违规事件', async () => {
    const { deps, events } = await setup({
      scripts: [{
        toolCalls: [
          { id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } },
          { id: 'tu-books', name: 'search_books', args: { query: 'q1' } },
        ],
      }],
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const rejected = transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-books');
    expect(rejected).toMatchObject({ errorCode: 'research_ended', isError: true });
    expect(events.some(e => e.type === 'research_turn_violation' && e.violation === 'research_ended')).toBe(true);
  });

  it('submit_answer 参数非法（partial 无 limitations）→ 一次修复重试', async () => {
    const { deps, callCount } = await setup({
      scripts: [
        { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'partial', answerDraft: 'x' } }] },
        { toolCalls: [{ id: 'tu-2', name: 'submit_answer', args: { coverage: 'partial', answerDraft: 'x', limitations: ['缺A'] } }] },
      ],
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({ taskId: TASK_ID, conversationId: CONVERSATION_ID, decision: investigateDecision(), signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial', limitations: ['缺A'] });
    expect(callCount()).toBe(2);
  });
});

// ── 5. forced 轮执行层设防（BEV-368 P0-2）─────────────────────────────────

describe('forced 轮设防', () => {
  it('canonical required 全 supported 时 forced 只接受 complete，不走 system fallback', async () => {
    let guardCalls = 0;
    const guard: LoopGuard = { check: () => {
      guardCalls += 1;
      return guardCalls === 1 ? 'continue' : { forceClosure: { dimension: 'max_turns' } };
    } };
    const { deps, callCount } = await setup({
      guard,
      scripts: [
        { toolCalls: [{ id: 'tu-progress-search', name: 'search_books', args: {
          query: 'q2', gapId: 'd1', assessment: DEFAULT_COMPLETE_ASSESSMENT,
        } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'complete', answerDraft: '答案 [[cite:src_1]]',
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    expect(callCount()).toBe(2);
    expect((await registryStore.loadResearchSessionV2(SESSION_ID))?.submissionOrigin).toBe('legacy_researcher');
  });

  it('forced 且无可引用证据时直接 blocked，不调用收口模型', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps, callCount } = await setup({ guard, scripts: [] });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'blocked', reasonCode: 'no_usable_evidence' });
    expect(callCount()).toBe(0);
  });

  it('模型在首次 forced 轮仍调用非 submit_answer 工具 → 拒绝后直接系统收口，不再调用模型', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps, events, callCount, capturedCalls } = await setup({
      guard,
      scripts: [
        { toolCalls: [{ id: 'tu-bad', name: 'search_books', args: { query: 'q2' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{
          toolUseId: 'seed-1',
          tool: 'search_books',
          input: { query: 'q1' },
        }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    expect(callCount()).toBe(1);
    // 延迟优化第三轮：forced 轮的模型调用 maxTokens 收紧到 FORCED_CLOSURE_MAX_TOKENS
    expect(capturedCalls[0].maxTokens).toBe(FORCED_CLOSURE_MAX_TOKENS);

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const rejected = transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-bad');
    expect(rejected).toMatchObject({ errorCode: 'research_closure_only', isError: true });

    // 只有 seed 检索扣费；forced 轮的 q2 未被执行
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(1);

    expect(events.find(e => e.type === 'research_forced_closure')).toMatchObject({
      type: 'research_forced_closure',
      reason: 'max_turns',
      turnIndex: 1,
      budgetSnapshot: {
        spentSearchCalls: 1,
        spentPageReads: 0,
        turnCount: 1,
      },
    });

    expect(events.some(
      e => e.type === 'research_turn_violation' && e.violation === 'closure_only_tool_dropped' && e.dropped === 1,
    )).toBe(true);
  });

  it('resume 补执行落在强制收口轮（termination_reason 已标记）→ pending 调用被拒，不真正执行；'
    + '证据边界收口修复：forced 标记随 session 传入 mainLoop，下一轮无需模型配合即直接系统代提交',
  async () => {
    const { deps, callCount, searchBooksCalls } = await setup({
      // scripts 留空：mainLoop 下一轮应直接因 forced 标记 + 已有一次收口失败而系统代提交，
      // 不应该再调用模型——若脚本被消费，说明 forced 标记在 mainLoop 里丢失（回归）。
      scripts: [],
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
    // 这里用 neverStopGuard 桩才第一次把这条路径暴露出来。
    expect(callCount()).toBe(0);
  });

  it('对照：termination_reason 为空 → resume 的 pending 调用照常执行', async () => {
    const { deps, searchBooksCalls } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] }],
      bookResultsByQuery: { q2: [bookHit('c2')] },
    });
    await seedTurnZero(deps);
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{
        toolUseId: 'tu-2', tool: 'search_books',
        input: { query: 'q2', gapId: 'd1', assessment: DEFAULT_TEST_ASSESSMENT },
      }],
    });

    const svc = createResearcherLoopService(deps);
    await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(searchBooksCalls.map(c => c.query)).toEqual(['q2']);
  });
});

// ── 5b. 搜索 assessment 不再推导强制收口 ──────────────────────────────────

describe('搜索 assessment 与最终提交停止语义分离', () => {
  it('旧/越界 search verdict=sufficient_complete 不再触发 runtime 强制收口', async () => {
    const entranceAssessment = {
      answerDimensions: [{
        id: 'definition', label: '核心定义', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [],
      }],
      verdict: 'insufficient' as const,
    };
    const assessment = {
      answerDimensions: [{
        id: 'definition', label: '核心定义', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [],
      }],
      verdict: 'sufficient_complete' as const,
    };
    const { deps, capturedCalls, callCount } = await setup({
      scripts: [
        { toolCalls: [{ id: 'tu-search', name: 'search_books', args: { query: 'q1', gapId: 'definition', assessment } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'complete', answerDraft: '答案 [[cite:src_1]]',
          assessment: {
            answerDimensions: [{
              id: 'definition', label: '核心定义', necessity: 'required', status: 'supported', supportingAliases: ['src_1'],
            }],
            verdict: 'insufficient',
          },
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialAssessment: entranceAssessment }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    expect(callCount()).toBe(2);
    // 结构化 tool schema 已禁止该 verdict；这里模拟旧 transcript/越界 provider 输出，证明 runtime
    // 不再从搜索 verdict 推导停止。第二轮仍暴露完整研究工具集，由模型主动 submit_answer。
    const secondTurnTools = (capturedCalls[1].tools as Array<{ function: { name: string } }>).map(t => t.function.name).sort();
    expect(secondTurnTools).toEqual([
      'read_page', 'search_books', 'search_web', 'submit_answer',
    ]);
    expect(capturedCalls[1].toolChoice).toBe('required');

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const searchResult = transcript.find(
      (e): e is Extract<TranscriptEntry, { kind: 'tool_result' }> => e.kind === 'tool_result' && e.toolUseId === 'tu-search',
    );
    expect(searchResult?.isError).toBeFalsy();

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.terminationReason).toBeUndefined();
    expect(session?.closureReason).toBeUndefined();
    expect(session?.submissionOrigin).toBe('legacy_researcher');
  });

  it('all_required_supported 仍按维度 status 工作，不依赖 search verdict=complete', async () => {
    const entranceAssessment = {
      answerDimensions: [{
        id: 'definition', label: '核心定义', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [],
      }],
      verdict: 'insufficient' as const,
    };
    const assessment = {
      answerDimensions: [{
        id: 'definition', label: '核心定义', necessity: 'required' as const, status: 'supported' as const, supportingAliases: ['src_1'],
      }],
      verdict: 'insufficient' as const,
    };
    const { deps, capturedCalls, callCount } = await setup({
      scripts: [
        { toolCalls: [{ id: 'tu-search', name: 'search_books', args: { query: 'q2', gapId: 'definition', assessment } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'complete', answerDraft: '答案 [[cite:src_1]]', assessment,
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: entranceAssessment,
        initialSearchCalls: [{
          toolUseId: 'seed-1', tool: 'search_books',
          input: { query: 'q1', gapId: 'definition', assessment: entranceAssessment },
        }],
      }),
      signal: new AbortController().signal,
    });

    expect(callCount()).toBe(2);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const rejected = transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-search');
    expect(rejected).toMatchObject({ errorCode: 'all_required_supported', isError: true });
    const secondTurnTools = (capturedCalls[1].tools as Array<{ function: { name: string } }>).map(t => t.function.name).sort();
    expect(secondTurnTools).toEqual([
      'read_page', 'search_books', 'search_web', 'submit_answer',
    ]);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.terminationReason).toBeUndefined();
  });
});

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
        nextAcquisitions: [{
          kind: 'search' as const, gapId: 'd2', query: 'mechanism evidence', queryLanguage: 'en',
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
        nextAcquisitions: [],
      });
    const { deps, callCount } = await setup({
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
    expect(callCount()).toBe(0);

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
        nextAcquisitions: [{
          kind: 'search' as const, gapId: 'd2', query: 'mechanism explanation evidence',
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
        nextAcquisitions: [{
          kind: 'search' as const, gapId: 'd1', query: 'definition again', queryLanguage: 'en', rationale: '重搜。',
        }],
      });
    const { deps, callCount } = await setup({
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

    expect(judge).toHaveBeenCalledTimes(2);
    expect(callCount()).toBe(0);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const knownAliases = await registryStore.knownAliasOrdinals(SESSION_ID);
    const progress = deriveResearchProgress(transcript, knownAliases);
    expect(progress?.answerDimensions[0]).toMatchObject({ status: 'supported', supportingAliases: ['src_1'] });
    // WP-13：canonical 不回退的第二处可观测——第二次判定想回头重搜已 supported 的 d1，
    // 该意图不在 canonical 开放缺口里，Runtime 拒绝合成动作，本轮按现有降级收口而不是重搜。
    const queries = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
      .flatMap(entry => entry.toolCalls)
      .filter(call => call.tool === 'search_books')
      .map(call => call.input.query);
    expect(queries).toEqual(['q1', 'mechanism explanation evidence']);
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
  });

  it('逐 gap 尝试上限判死剩余缺口 → 强制收口走 partial 出口，closureReason 落库', async () => {
    const { deps, capturedCalls } = await setup({
      scripts: [
        { toolCalls: [{ id: 'tu-2', name: 'search_books', args: { query: 'q2', gapId: SEED_GAP_ID, targetRefs: [] } }] },
        { toolCalls: [{ id: 'tu-3', name: 'search_books', args: { query: 'q3', gapId: SEED_GAP_ID, targetRefs: [] } }] },
        {
          toolCalls: [{
            id: 'tu-submit', name: 'submit_answer',
            args: {
              coverage: 'partial',
              answerDraft: '要点 [[cite:src_1]]',
              limitations: [`${SEED_GAP_ID} 反复检索仍未取到证据`],
            },
          }],
        },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')], q3: [bookHit('c3')] },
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
    // 第三个模型轮是收口轮：只剩 submit_answer
    expect((capturedCalls[2].tools as Array<{ function: { name: string } }>).map(tool => tool.function.name))
      .toEqual(['submit_answer']);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBe('gap_attempt_limit');
    expect(session?.terminationReason).toBe('forced_closure:gap_attempt_limit');
  });
});

describe('阶段4 · turn-level progress update', () => {
  const twoGapEntrance = {
    answerDimensions: [
      { id: 'd1', label: '机制名称', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [] },
      { id: 'd2', label: '机制解释', necessity: 'required' as const, status: 'missing' as const, supportingAliases: [] },
    ],
    verdict: 'insufficient' as const,
  };

  it('update 与更新后仍开放 gap 的搜索同轮出现才成功；update 不占搜索预算', async () => {
    const finalAssessment = {
      answerDimensions: [
        { ...twoGapEntrance.answerDimensions[0], status: 'supported' as const, supportingAliases: ['src_1'] },
        { ...twoGapEntrance.answerDimensions[1], status: 'supported' as const, supportingAliases: ['src_2'] },
      ],
      verdict: 'sufficient_complete' as const,
    };
    const { deps } = await setup({
      scripts: [
        { toolCalls: [
          { id: 'tu-update', name: 'update_research_progress', args: {
            patches: [{ dimensionId: 'd1', supportingAliases: ['src_1'] }],
          } },
          { id: 'tu-search', name: 'search_books', args: { query: 'q2', targetRefs: [], gapId: 'd2' } },
        ] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'complete', answerDraft: '答案 [[cite:src_1,src_2]]', assessment: finalAssessment,
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: twoGapEntrance,
        initialSearchCalls: [{
          toolUseId: 'seed-1', tool: 'search_books',
          input: { query: 'q1', gapId: 'd1', assessment: twoGapEntrance },
        }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const updateResult = transcript.find(entry => entry.kind === 'tool_result' && entry.toolUseId === 'tu-update');
    expect(updateResult?.kind === 'tool_result' ? updateResult.isError : true).toBeFalsy();
    const searchResult = transcript.find(entry => entry.kind === 'tool_result' && entry.toolUseId === 'tu-search');
    expect(searchResult?.kind === 'tool_result' ? searchResult.isError : true).toBeFalsy();
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(2);
  });

  it('progress-only 留有其他 required gap 时拒绝，不能白耗一轮更新清单', async () => {
    const { deps } = await setup({
      scripts: [
        { toolCalls: [{ id: 'tu-update', name: 'update_research_progress', args: {
          patches: [{ dimensionId: 'd1', supportingAliases: ['src_1'] }],
        } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'partial', answerDraft: '现有证据 [[cite:src_1]]', limitations: ['机制解释未确认'],
          assessment: twoGapEntrance,
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialAssessment: twoGapEntrance,
        initialSearchCalls: [{
          toolUseId: 'seed-1', tool: 'search_books',
          input: { query: 'q1', gapId: 'd1', assessment: twoGapEntrance },
        }],
      }),
      signal: new AbortController().signal,
    });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.find(entry => entry.kind === 'tool_result' && entry.toolUseId === 'tu-update'))
      .toMatchObject({ isError: true, errorCode: 'progress_search_required' });
  });

  it('progress-only 若会使全部 required supported 则拒绝，并要求直接 submit_answer', async () => {
    const { deps } = await setup({
      scripts: [
        { toolCalls: [{ id: 'tu-update', name: 'update_research_progress', args: {
          patches: [{ dimensionId: 'd1', supportingAliases: ['src_1'] }],
        } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'partial', answerDraft: '现有证据 [[cite:src_1]]', limitations: ['测试拒绝后的终态'],
          assessment: SEED_ASSESSMENT,
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const updateResult = transcript.find(entry => entry.kind === 'tool_result' && entry.toolUseId === 'tu-update');
    expect(updateResult).toMatchObject({ isError: true, errorCode: 'progress_submit_required' });
    expect(updateResult?.kind === 'tool_result' ? updateResult.content : '')
      .toContain('立即调用 submit_answer');
  });
});

// ── 6. 三条恢复定位 ──────────────────────────────────────────────────────

describe('resume · 三条恢复定位', () => {
  /**
   * WP-13 升级期的旧会话恢复：会话在切断前创建、transcript 里已有 Researcher 自主取证轮，
   * 进程重启后跑的是新代码（Gate 已装配）。恢复必须既不丢数据、也不崩——已落库的候选与
   * 判定照常参与，后续由 Policy 驱动收口，不再问 Researcher。
   */
  it('旧会话（transcript 已有 Researcher 轮）在新代码下恢复：证据保留，后续零 Researcher 调用', async () => {
    const { deps, callCount, searchBooksCalls } = await setup({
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
    const callsBeforeUpgrade = callCount();

    // 重启后的新代码：Gate 装配到位，同一会话续跑
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '旧证据已足够。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '完整。',
      }],
      nextAcquisitions: [],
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
    expect(callCount()).toBe(callsBeforeUpgrade);
  });

  it('(a) assistant 已持久化、工具未完成 → resume 不新调模型、只补执行', async () => {
    const { deps, callCount } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] }],
      bookResultsByQuery: { q2: [bookHit('c2')] },
    });
    await seedTurnZero(deps);
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: { query: 'q2' } }],
    });

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.some(e => e.kind === 'tool_result' && e.toolUseId === 'tu-2')).toBe(true);
  });

  it('(b) 整轮结果已持久化 → resume 直接下一轮模型调用', async () => {
    const { deps, callCount, events } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] }],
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

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1);
    // 已完成的第 1 轮不应再触发它的 tool_started/finished
    expect(events.some(e => e.type === 'research_tool_started')).toBe(false);
  });

  it('(c) answer_pending → resume 不调模型、直接返回 answer_submitted', async () => {
    const { deps, callCount } = await setup({ scripts: [] });
    await seedTurnZero(deps, [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: { coverage: 'complete', answerDraft: '已完成' } }]);

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete', answerDraft: '已完成' });
    expect(callCount()).toBe(0);
  });

  it('(c) BEV-378 P0：answer_pending → resume 必须把 citationQuotes 一并重建', async () => {
    const { deps } = await setup({ scripts: [] });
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

describe('resume · 幂等重放', () => {
  it('completed 的 researcher operation 重放不调模型，不产生重复 transcript 行', async () => {
    const { deps, repository, callCount } = await setup({ scripts: [] });
    await seedTurnZero(deps);

    const now = new Date().toISOString();
    const operationId = `researcher:${SESSION_ID}:1`;
    await repository.claimOperation({
      schemaVersion: 1, operationId, idempotencyKey: operationId, taskId: TASK_ID,
      runId: `run-${TASK_ID}`, phase: 'research', status: 'running', attempt: 0, updatedAt: now,
    }, true);
    await repository.completeOperation(operationId, {
      toolCalls: [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: {
        coverage: 'partial', answerDraft: 'cached', limitations: ['恢复测试不声明完整覆盖'],
      } }],
    }, now);

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', answerDraft: 'cached' });
    expect(callCount()).toBe(0);

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const turn1Assistant = transcript.filter(e => e.kind === 'assistant' && e.turnIndex === 1);
    expect(turn1Assistant).toHaveLength(1);
  });
});

// ── 8. 事件 ──────────────────────────────────────────────────────────────

describe('事件', () => {
  it('完整跑一遍：事件序列覆盖全点位，且不含内部 ID 前缀', async () => {
    const { deps, events } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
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
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] }],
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
  it('多轮中途 abort → session cancelled、outcome cancelled、已扣预算不回退', async () => {
    const controller = new AbortController();
    let guardCalls = 0;
    const guard: LoopGuard = {
      check: () => {
        guardCalls += 1;
        if (guardCalls === 1) controller.abort();
        return 'continue';
      },
    };
    const { deps } = await setup({
      guard,
      scripts: [{ toolCalls: [{ id: 'tu-2', name: 'search_books', args: { query: 'q2' } }] }],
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
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(2);
  });

  it('cancel() 幂等：对已 cancelled 会话再调不报错、状态不变', async () => {
    const { deps } = await setup({ scripts: [] });
    await seedTurnZero(deps);
    await registryStore.setSessionStatusV2(SESSION_ID, 'cancelled');

    const svc = createResearcherLoopService(deps);
    await expect(svc.cancel(SESSION_ID)).resolves.toBeUndefined();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('cancelled');
  });

  it('answer_pending 后 cancel() → cancelled', async () => {
    const { deps } = await setup({ scripts: [] });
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
  it('book_only 单书全文直读：首个模型轮就已经是 submit-only 收口轮，closureReason=sources_exhausted 落库', async () => {
    const { deps, capturedCalls, callCount } = await setup({
      scripts: [{
        toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '核心论点 [[cite:src_1]]' } }],
      }],
      bookResultsByQuery: { q1: [directReadBookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        sourceConstraint: { mode: 'book_only' },
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // 第一次真正的模型调用（turn 0 seed 轮之后）就已经收窄到只剩 submit_answer——
    // 不需要先经历一轮全拒才收口，这就是层 3「turn 0 全 directRead → 首个模型轮即
    // submit-only」的观测口径：由层 1 的坍缩检测在 mainLoop 第一次迭代天然覆盖。
    const names = (capturedCalls[0].tools as Array<{ function: { name: string } }>).map(t => t.function.name);
    expect(names).toEqual(['submit_answer']);
    expect(capturedCalls[0].toolChoice).toEqual({ type: 'function', function: { name: 'submit_answer' } });
    expect(callCount()).toBe(1);

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBe('sources_exhausted');
    expect(session?.terminationReason).toBe('forced_closure:sources_exhausted');
  });

  it('sources_exhausted 专属措辞：不再说"预算已耗尽"，改说来源已完整读取', async () => {
    const { deps, capturedCalls } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x [[cite:src_1]]' } }] }],
      bookResultsByQuery: { q1: [directReadBookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        sourceConstraint: { mode: 'book_only' },
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    const description = (capturedCalls[0].tools as Array<{ function: { description: string } }>)[0].function.description;
    expect(description).toContain('来源已完整读取');
    expect(description).not.toContain('检索预算已耗尽');
  });

  it('模型不服从（forced 轮仍发 search_books）→ 不再经历多轮全拒，1 次拒绝后即系统代提交收口', async () => {
    const { deps, capturedCalls, callCount } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-bad-search', name: 'search_books', args: { query: '换个问法再搜一次' } }] }],
      bookResultsByQuery: { q1: [directReadBookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        sourceConstraint: { mode: 'book_only' },
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    const names = (capturedCalls[0].tools as Array<{ function: { name: string } }>).map(t => t.function.name);
    expect(names).toEqual(['submit_answer']);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const rejected = transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-bad-search');
    expect(rejected).toMatchObject({ errorCode: 'research_closure_only', isError: true });
    // P0-1 既有升级机制：本轮判定 forced 后收口失败即升级系统代提交，不再多问模型
    expect(callCount()).toBe(1);
    expect(outcome.kind).toBe('answer_submitted');

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBe('sources_exhausted');
  });

  it('多目标部分直读（一书全文一书检索）→ 不触发坍缩，走常规循环', async () => {
    const resources: ResourceDescriptor[] = [
      { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
      { ref: 'book:b2', label: '《许三观卖血记》', kind: 'book' as const, availability: 'available' as const },
    ];
    const { deps, capturedCalls } = await setup({
      resources,
      scripts: [{
        toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'partial', answerDraft: 'x [[cite:src_1]]', limitations: ['另一目标仍需更多证据'],
        } }],
      }],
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
    // 未坍缩：第一次真正的模型调用仍拿到全量研究工具集，toolChoice 仍是 'required'
    const names = (capturedCalls[0].tools as Array<{ function: { name: string } }>).map(t => t.function.name);
    expect(names).toContain('search_books');
    expect(capturedCalls[0].toolChoice).toBe('required');
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.closureReason).toBeUndefined();
  });

  it('崩溃恢复：resume 补执行落在 sources_exhausted 强制收口轮 → pending 调用被拒，P0-1 直接系统代提交', async () => {
    // 证据边界收口修复后：持久化 forced 标记在 mainLoop 生效（alreadyForced），resume 拒完
    // pending 即构成一个全拒收口失败轮，P0-1 升级链立即触发系统代提交——不再多烧一次模型
    // 调用（此前 callCount===1 的预期依赖"mainLoop 丢失持久化标记"这一 bug）。
    const { deps, callCount, searchBooksCalls } = await setup({
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'partial', answerDraft: 'x', limitations: ['缺A'] } }] }],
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
    expect(callCount()).toBe(0);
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
  it('模型自主判足提交 → legacy_researcher + gate_sufficient，evidenceAliases 取 canonical 支持别名', async () => {
    const { deps } = await setup({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit', name: 'submit_answer',
          args: {
            coverage: 'complete',
            answerDraft: '答案 [[cite:src_1]]',
            assessment: DEFAULT_COMPLETE_ASSESSMENT,
            citationQuotes: [{ alias: 'src_1', quote: 'book 原文片段-c1' }],
          },
        }],
      }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    if (outcome.kind !== 'answer_submitted') throw new Error(`预期 answer_submitted，实得 ${outcome.kind}`);
    expect(outcome.researchOutcome).toMatchObject({
      status: 'complete',
      submissionOrigin: 'legacy_researcher',
      packageTrigger: 'gate_sufficient',
      limitations: [],
    });
    expect(outcome.researchOutcome?.evidenceAliases).toEqual(['src_1']);
  });

  it('guard 强制收口轮的模型提交 → legacy_researcher + guard_limit，limitations 原样带出', async () => {
    let guardCalls = 0;
    const guard: LoopGuard = {
      check: () => { guardCalls += 1; return guardCalls >= 1 ? { forceClosure: { dimension: 'max_turns' } } : 'continue'; },
    };
    const { deps } = await setup({
      guard,
      scripts: [{
        toolCalls: [{
          id: 'tu-submit', name: 'submit_answer',
          args: {
            coverage: 'partial',
            answerDraft: 'x [[cite:src_1]]',
            limitations: ['d1 尚未获得完整支持'],
          },
        }],
      }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });

    if (outcome.kind !== 'answer_submitted') throw new Error(`预期 answer_submitted，实得 ${outcome.kind}`);
    expect(outcome.researchOutcome).toMatchObject({
      status: 'partial',
      submissionOrigin: 'legacy_researcher',
      packageTrigger: 'guard_limit',
      limitations: ['d1 尚未获得完整支持'],
    });
  });

  it('恢复路径（answer_pending 会话 resume）重建同一份 outcome：closureReason 决定 packageTrigger', async () => {
    const { deps } = await setup({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit', name: 'submit_answer',
          args: {
            coverage: 'complete',
            answerDraft: '答案 [[cite:src_1]]',
            assessment: DEFAULT_COMPLETE_ASSESSMENT,
          },
        }],
      }],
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
      submissionOrigin: 'legacy_researcher',
      // 模型自判 sufficient_* → 会话 closureReason=semantic_sufficient → gate_sufficient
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
    nextAcquisitions: [],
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
    const { deps, callCount } = await setup({
      sufficiencyGate: { judge },
      coverageStructure: async () => twoChapterStructure,
      scripts: [],
    });
    coverageSearchStub(deps, searchCalls);

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ evidenceGoal: 'coverage', initialAssessment: SEED_ASSESSMENT }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // 零 Researcher 调用：整条链只有 Gate 一个模型调用面。
    expect(callCount()).toBe(0);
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
      scripts: [],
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
      scripts: [],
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
      scripts: [],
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
