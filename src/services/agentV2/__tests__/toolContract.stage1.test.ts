/**
 * toolContract.stage1.test.ts — 迁移期工具契约（方案 §3.12，§五-阶段1 第 7 条）
 *
 * 阶段 1 的最低契约测试包：把「工具面暴露了什么」「dispatch 认得什么」「来源模式硬约束」
 * 「旧 transcript 还能不能恢复」四件事钉死，作为阶段 2-4 拆分 Action Resolver / 删除旧
 * 工具面时的保护网。工具面快照一律用显式列表（不用 vitest snapshot 文件）——review diff
 * 时必须能直接看见集合增删。
 *
 * 桩/夹具手法沿用 loopDriver.test.ts / toolExecutor.test.ts：agentDb() 换 node:sqlite 跑真实
 * 迁移，registry/transcript 走真实持久层，模型调用与检索深度全部打桩，不依赖 .env、不打网络。
 *
 * WP-13 起：Action Resolver 已落地（research/actionResolver.ts），§3.12 第 1/4 条的
 * 「不暴露 submit_answer / update_research_progress」「伪造 verdict/submit 必须被忽略」改由
 * actionResolver.test.ts 覆盖（Resolver 是 JSON 协议，没有工具面，无从暴露工具）。本文件继续
 * 守研究环工具面本身：判足专用的 submitAnswerOnlyTools 已随「判足免问 Researcher」删除，
 * 收口工具面只剩 guard 强制收口一条路径（且只有旧 Researcher 通道可达）。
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

import { registryStore, transcriptStore, conversationStore } from '../persistence';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  ProtocolValidationError,
  type AgentRuntimeEvent,
  type EvidenceAssessment,
  type NormalizedSearchResult,
  type ProbeDecision,
  type ResearchSessionV2,
  type ResourceDescriptor,
  type SearchAttemptRecord,
  type SourceConstraint,
  type TaskContract,
  type TranscriptEntry,
} from '../protocol';
import type { AgentEventSink, ResearcherCallInput, ResearcherCallService } from '../services';
import {
  FIRST_TURN_TOOLS,
  forcedClosureTools,
  researchPhaseTools,
} from '../research/toolDefinitions';
import { executeSearchTurn, type ExecuteTurnCall, type ToolExecutorDeps } from '../research/toolExecutor';
import { landTurn } from '../research/loopLand';
import { createResearcherLoopService, neverStopGuard } from '../research/loopDriver';
import type { LoopGuard, ResearcherLoopDeps } from '../research/loopDriver';
import type { LoopCtx } from '../research/loopTypes';
import { locateResumePoint } from '../research/registryRecovery';
import { deriveResearchProgress } from '../research/researchProgress';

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

// ── 夹具 ─────────────────────────────────────────────────────────────────

const TASK_ID = 'task-1';
const CONVERSATION_ID = 'conv-1';
const SESSION_ID = `research:${TASK_ID}`;
const GAP_A = 'd1';
const GAP_B = 'd2';

const SEED_ASSESSMENT = {
  answerDimensions: [
    { id: GAP_A, label: '回答所需的核心证据', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
} satisfies EvidenceAssessment;

const TWO_GAP_ASSESSMENT = {
  answerDimensions: [
    { id: GAP_A, label: '核心定义', necessity: 'required', status: 'missing', supportingAliases: [] },
    { id: GAP_B, label: '典型表现', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
} satisfies EvidenceAssessment;

const RESOURCES: ResourceDescriptor[] = [
  { ref: 'book:b1', label: '《活着》', kind: 'book', availability: 'available' },
];

function toolNames(tools: object[]): string[] {
  return tools.map(tool => (tool as { function: { name: string } }).function.name);
}

function bookHit(id: string): NormalizedSearchResult {
  return {
    resultRef: `res:book:b1:${id}`,
    actionId: 'n/a',
    questionId: 'loop',
    source: 'book',
    title: '《活着》',
    snippet: `snippet-${id}`,
    citable: true,
    book: {
      bookRef: 'book:b1',
      bookTitle: '《活着》',
      chunkId: id,
      text: `原文-${id}`,
      cfiStart: `epubcfi(/6/4!/${id})`,
    },
  };
}

function contractFor(sourceConstraint: SourceConstraint): TaskContract {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: '作者为什么反对经验主义？',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    sourceConstraint,
    answerRequirements: [],
  };
}

async function seedSession(sourceConstraint: SourceConstraint = { mode: 'none' }): Promise<ResearchSessionV2> {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  await registryStore.createResearchSessionV2({
    researchSessionId: SESSION_ID,
    taskId: TASK_ID,
    conversationId: CONVERSATION_ID,
    contract: contractFor(sourceConstraint),
    budgetLimits: { searchCalls: 10, pageReads: 5 },
  });
  const session = await registryStore.loadResearchSessionV2(SESSION_ID);
  if (!session) throw new Error('seedSession: 会话创建失败');
  return session;
}

interface StubOptions {
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
}

function makeToolExecutorDeps(opts: StubOptions = {}): ToolExecutorDeps {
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
    resolveResources: async () => RESOURCES,
    webAvailable: async () => true,
    searchBooks: async input => opts.bookResultsByQuery?.[input.action.query] ?? [],
    searchWeb: async action => ({ results: opts.webResultsByQuery?.[action.query] ?? [], unavailable: false }),
    readWebpage: async () => null,
  };
}

interface ScriptTurn {
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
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
        content: '',
        finishReason: 'tool_calls',
        toolCalls: script.toolCalls.map(t => ({
          id: t.id,
          type: 'function',
          function: { name: t.name, arguments: JSON.stringify(t.args) },
        })),
      };
    },
  };
  return { service, capturedCalls, callCount: () => index };
}

async function makeLoopDeps(opts: StubOptions & { scripts?: ScriptTurn[]; guard?: LoopGuard } = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));
  const toolExecutor = makeToolExecutorDeps(opts);
  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };
  const { service: call, capturedCalls, callCount } = scriptedCallService(opts.scripts ?? []);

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
    eventSink,
    guard: opts.guard ?? neverStopGuard,
    now: () => new Date().toISOString(),
  };
  return { deps, events, capturedCalls, callCount, repository };
}

function ctxFor(deps: ResearcherLoopDeps): LoopCtx {
  return { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
}

/** Turn 0：begin_research 落地（canonical ResearchProgress 的唯一来源） */
async function landBeginResearch(
  deps: ResearcherLoopDeps,
  session: ResearchSessionV2,
  assessment: EvidenceAssessment = SEED_ASSESSMENT,
): Promise<void> {
  const calls = [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment } }];
  await landTurn({
    ctx: ctxFor(deps),
    session,
    turnIndex: 0,
    fullToolCalls: calls,
    workToolUseIds: new Set(calls.map(c => c.toolUseId)),
  });
}

async function toolResultFor(toolUseId: string) {
  const transcript = await transcriptStore.loadTranscript(SESSION_ID);
  return transcript.find(entry => entry.kind === 'tool_result' && entry.toolUseId === toolUseId);
}

async function landSingleCall(
  deps: ResearcherLoopDeps,
  session: ResearchSessionV2,
  turnIndex: number,
  call: { toolUseId: string; tool: string; input: Record<string, unknown> },
) {
  return landTurn({
    ctx: ctxFor(deps),
    session,
    turnIndex,
    fullToolCalls: [call],
    workToolUseIds: new Set([call.toolUseId]),
  });
}

// ── §3.12 第 1 条：工具面精确性 ────────────────────────────────────────────

describe('§3.12 第 1 条 · 工具面精确性（显式白名单快照）', () => {
  it('Probe 首轮工具面恰好是四个路由工具，不含任何研究工具', () => {
    expect(toolNames(FIRST_TURN_TOOLS)).toEqual([
      'answer_direct',
      'request_clarification',
      'report_restricted',
      'begin_research',
    ]);
  });

  // 阶段 3（§五-阶段3 第 3 项、§3.12 第 5 条）：新运行不再暴露 update_research_progress——
  // canonical 状态的唯一写入者是受校验的 Gate 判定。这是预期中的契约变化；旧 transcript 里的
  // 该工具仍必须可恢复重放，见本文件最后一节。
  it("Researcher 研究轮工具面（sourceConstraint='none'）= 四个工具，不含 update_research_progress", () => {
    expect(toolNames(researchPhaseTools('none'))).toEqual([
      'search_books',
      'search_web',
      'read_page',
      'submit_answer',
    ]);
  });

  it("sourceConstraint='book_only' → 分化的工具面：无 search_web / read_page", () => {
    const names = toolNames(researchPhaseTools('book_only'));
    expect(names).toEqual(['search_books', 'submit_answer']);
    expect(names).not.toContain('search_web');
    expect(names).not.toContain('read_page');
    expect(names).not.toContain('update_research_progress');
  });

  it.each(['web_required', 'no_retrieval'] as const)(
    "sourceConstraint='%s' → 与 none 同一全集（现状不再细分）",
    mode => {
      expect(toolNames(researchPhaseTools(mode))).toEqual(toolNames(researchPhaseTools('none')));
    },
  );

  // WP-13：判足出口不再问模型（Runtime 直出 evidence_agent submit_answer），
  // submitAnswerOnlyTools 已删；只剩 guard 强制收口这一条模型收口路径，且仅旧通道可达。
  it('收口工具面只剩 submit_answer（guard 强制收口一条路径）', () => {
    expect(toolNames(forcedClosureTools())).toEqual(['submit_answer']);
    expect(toolNames(forcedClosureTools('sources_exhausted'))).toEqual(['submit_answer']);
  });

  it('现状冻结：evidenceGoal 不参与工具面分化——researchPhaseTools 只接受 sourceConstraint.mode', () => {
    // 方案 §3.12 第 1 条要求「Probe 工具面保持精确」，现状的分化维度只有来源约束一维；
    // coverage / relevance 会话拿到的是同一份工具面。阶段 2 若按 evidenceGoal 分化，本例应改写。
    expect(researchPhaseTools.length).toBe(1);
  });

  it('模型实际收到的工具面按会话来源约束收窄（wire 级：book_only 会话）', async () => {
    const { deps, capturedCalls } = await makeLoopDeps({
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: { coverage: 'partial', answerDraft: '要点', limitations: ['夹具无证据'] },
        }],
      }],
    });
    const decision: Extract<ProbeDecision, { kind: 'investigate' }> = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: '作者为什么反对经验主义？',
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
      },
      sourceConstraint: { mode: 'book_only' },
      evidenceGoal: 'relevance',
      initialAssessment: SEED_ASSESSMENT,
    };
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision,
      signal: new AbortController().signal,
    });

    expect(toolNames(capturedCalls[0].tools as object[]))
      .toEqual(['search_books', 'submit_answer']);
  });
});

// ── §3.12 第 2 条：注册—解析—dispatch 完备性 ──────────────────────────────

/**
 * 研究环侧暴露过的全部工具名（研究轮全集 + book_only 分化面 + 强制收口面 + Turn 0 由
 * loopDriver 代 Probe 落地的 begin_research）。dispatch 反查以这份集合为准。
 * WP-13：判足专用的 submitAnswerOnlyTools 已删（判足免问模型），集合本身不变——
 * submit_answer 仍由研究轮工具面与强制收口面覆盖。
 */
const RESEARCH_TOOL_SURFACE = [...new Set([
  ...toolNames(researchPhaseTools('none')),
  ...toolNames(researchPhaseTools('book_only')),
  ...toolNames(forcedClosureTools()),
  'begin_research',
  // 阶段 3 起已从模型工具面下架，但落地层必须继续认得：旧 transcript 里必然有它，
  // 恢复重放不能报 unknown_tool（§3.12 第 5 条）。
  'update_research_progress',
])].sort();

const WELL_FORMED_INPUT: Record<string, Record<string, unknown>> = {
  begin_research: { assessment: SEED_ASSESSMENT },
  search_books: { query: '经验主义 批判', targetRefs: [], gapId: GAP_A },
  search_web: { query: '经验主义 批判 综述', gapId: GAP_A },
  read_page: { alias: 'src_1' },
  update_research_progress: { patches: [{ dimensionId: GAP_A, supportingAliases: ['src_1'] }] },
  submit_answer: { coverage: 'partial', answerDraft: '要点 一', limitations: ['夹具无证据'] },
};

describe('§3.12 第 2 条 · 每个暴露工具都有 dispatch handler', () => {
  it('工具面枚举与本用例的输入表逐项对应（新增工具必须同步补一条 dispatch 用例）', () => {
    expect(RESEARCH_TOOL_SURFACE).toEqual([
      'begin_research',
      'read_page',
      'search_books',
      'search_web',
      'submit_answer',
      'update_research_progress',
    ]);
    expect(Object.keys(WELL_FORMED_INPUT).sort()).toEqual(RESEARCH_TOOL_SURFACE);
  });

  it.each(RESEARCH_TOOL_SURFACE.filter(name => name !== 'submit_answer'))(
    '%s：landTurn 认得该工具，写出结构化 tool_result 且不是 unknown_tool',
    async tool => {
      const { deps } = await makeLoopDeps();
      const session = await seedSession();
      await landBeginResearch(deps, session);

      const call = { toolUseId: `tu-${tool}`, tool, input: WELL_FORMED_INPUT[tool] };
      const land = await landSingleCall(deps, session, 1, call);

      expect(land.kind).toBe('continue');
      const result = await toolResultFor(call.toolUseId);
      expect(result).toBeDefined();
      expect(result && result.kind === 'tool_result' ? result.errorCode : undefined)
        .not.toBe('unknown_tool');
    },
  );

  it('submit_answer：landTurn 认得该工具，直接返回 answer_submitted 收口（不写 tool_result）', async () => {
    const { deps } = await makeLoopDeps();
    const session = await seedSession();
    await landBeginResearch(deps, session);

    const land = await landSingleCall(deps, session, 1, {
      toolUseId: 'tu-submit',
      tool: 'submit_answer',
      input: WELL_FORMED_INPUT.submit_answer,
    });

    expect(land).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
  });

  it.each(['answer_direct', 'request_clarification', 'report_restricted', 'plan_research'])(
    '反向：%s 不属于研究环角色 → unknown_tool 结构化拒绝，不被静默执行',
    async tool => {
      const { deps } = await makeLoopDeps();
      const session = await seedSession();
      await landBeginResearch(deps, session);

      const call = { toolUseId: `tu-${tool}`, tool, input: {} };
      await landSingleCall(deps, session, 1, call);

      const result = await toolResultFor(call.toolUseId);
      expect(result && result.kind === 'tool_result' ? result.errorCode : undefined).toBe('unknown_tool');
    },
  );
});

describe('§3.12 第 2 条 · 畸形参数一律结构化拒绝，不抛裸异常', () => {
  it.each([
    ['search_books', {}, 'invalid_arguments'],
    ['search_web', {}, 'invalid_arguments'],
    ['read_page', {}, 'not_readable'],
    ['update_research_progress', { patches: 'not-an-array' }, 'invalid_progress_update'],
  ] as const)('%s 畸形参数 → %s', async (tool, input, code) => {
    const { deps } = await makeLoopDeps();
    const session = await seedSession();
    await landBeginResearch(deps, session);

    const call = { toolUseId: `tu-bad-${tool}`, tool, input: input as Record<string, unknown> };
    const land = await landSingleCall(deps, session, 1, call);

    expect(land.kind).toBe('continue');
    const result = await toolResultFor(call.toolUseId);
    expect(result).toMatchObject({ isError: true, errorCode: code });
  });

  it('begin_research 畸形参数（无 assessment）→ 仍写确认型 tool_result，不报错', async () => {
    const { deps } = await makeLoopDeps();
    const session = await seedSession();

    const call = { toolUseId: 'tu-bad-begin', tool: 'begin_research', input: {} };
    await landSingleCall(deps, session, 0, call);

    const result = await toolResultFor(call.toolUseId);
    expect(result).toBeDefined();
    expect(result && result.kind === 'tool_result' ? result.isError : true).toBeFalsy();
  });

  it('submit_answer 畸形参数 → typed ProtocolValidationError（由 loopDriver 收敛），不是裸 Error', async () => {
    const { deps } = await makeLoopDeps();
    const session = await seedSession();
    await landBeginResearch(deps, session);

    await expect(landSingleCall(deps, session, 1, {
      toolUseId: 'tu-bad-submit',
      tool: 'submit_answer',
      input: { coverage: 'maybe' },
    })).rejects.toBeInstanceOf(ProtocolValidationError);
  });
});

// ── §3.12 第 3 条：来源模式硬约束 ─────────────────────────────────────────

describe('§3.12 第 3 条 · book_only 会话的来源硬约束', () => {
  it('search_web 恒被 source_forbidden 拒绝，且不消耗检索预算', async () => {
    const session = await seedSession({ mode: 'book_only' });
    const deps = makeToolExecutorDeps({ webResultsByQuery: { 'q-web': [] } });
    const calls: ExecuteTurnCall[] = [{
      toolUseId: 'tu-web',
      tool: 'search_web',
      input: { query: 'q-web', gapId: GAP_A, assessment: SEED_ASSESSMENT },
      ordinal: 1,
    }];

    const [result] = await executeSearchTurn({ session, turnIndex: 1, calls }, deps);

    expect(result).toMatchObject({ status: 'rejected', rejection: { code: 'source_forbidden' } });
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(0);
  });

  it('read_page 在 book_only 会话恒不可用：书内别名被拒，结果带 pageReadPermanentlyUnavailable', async () => {
    const session = await seedSession({ mode: 'book_only' });
    const deps = makeToolExecutorDeps({ bookResultsByQuery: { 'q-book': [bookHit('c1')] } });

    const [ok] = await executeSearchTurn({
      session,
      turnIndex: 1,
      calls: [{
        toolUseId: 'tu-book',
        tool: 'search_books',
        input: { query: 'q-book', targetRefs: [], gapId: GAP_A, assessment: SEED_ASSESSMENT },
        ordinal: 1,
      }],
    }, deps);
    expect(ok.status).toBe('ok');
    expect(ok.candidates[0].alias).toBe('src_1');

    const [readResult] = await executeSearchTurn({
      session,
      turnIndex: 2,
      calls: [{ toolUseId: 'tu-read', tool: 'read_page', input: { alias: 'src_1' }, ordinal: 1 }],
    }, deps);

    // 现状：book_only 会话根本产不出 web 候选，read_page 的拒因是 not_readable（书内片段）
    // 而不是 source_forbidden——工具面本就不注册 read_page，执行层是第二道设防。
    expect(readResult).toMatchObject({ status: 'rejected', rejection: { code: 'not_readable' } });
    expect(readResult.pageReadPermanentlyUnavailable).toBe(true);
  });

  it('book_only 不影响书内工具：search_books 正常过闸执行并登记候选', async () => {
    const session = await seedSession({ mode: 'book_only' });
    const deps = makeToolExecutorDeps({ bookResultsByQuery: { 'q-book': [bookHit('c1')] } });

    const [result] = await executeSearchTurn({
      session,
      turnIndex: 1,
      calls: [{
        toolUseId: 'tu-book',
        tool: 'search_books',
        input: { query: 'q-book', targetRefs: [], gapId: GAP_A, assessment: SEED_ASSESSMENT },
        ordinal: 1,
      }],
    }, deps);

    expect(result).toMatchObject({ status: 'ok' });
    expect(result.sourcesExhausted).toBeUndefined();
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(1);
  });

  it("允许联网的模式（mode='none'）：search_web 与 search_books 同轮都放行", async () => {
    const session = await seedSession({ mode: 'none' });
    const deps = makeToolExecutorDeps({
      bookResultsByQuery: { 'q-book': [bookHit('c1')] },
      webResultsByQuery: { 'q-web': [] },
    });

    const results = await executeSearchTurn({
      session,
      turnIndex: 1,
      calls: [
        {
          toolUseId: 'tu-book',
          tool: 'search_books',
          input: { query: 'q-book', targetRefs: [], gapId: GAP_A, assessment: SEED_ASSESSMENT },
          ordinal: 1,
        },
        {
          toolUseId: 'tu-web',
          tool: 'search_web',
          input: { query: 'q-web', gapId: GAP_A, assessment: SEED_ASSESSMENT },
          ordinal: 2,
        },
      ],
    }, deps);

    expect(results.map(r => r.status)).toEqual(['ok', 'empty']);
    expect(results.every(r => r.rejection === undefined)).toBe(true);
  });
});

// ── §3.12 第 5 条：旧 transcript 可恢复 ───────────────────────────────────

/**
 * 阶段 4 会从工具面删除 submit_answer / update_research_progress，新运行不再产生这两类调用；
 * 但历史会话的 transcript 里必然有它们，恢复路径必须继续认得。以下夹具刻意用「旧形状」：
 * 检索调用携带 assessment（阶段 4 的 schema 已不暴露该字段）、独立的 update_research_progress
 * 轮、以及 submit_answer 收口轮。
 */
function legacyTranscript(): TranscriptEntry[] {
  return [
    {
      kind: 'assistant',
      turnIndex: 0,
      ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-begin', tool: 'begin_research', input: { assessment: TWO_GAP_ASSESSMENT } }],
    },
    { kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-begin', content: '研究已开始。' },
    {
      kind: 'assistant',
      turnIndex: 1,
      ordinal: 0,
      toolCalls: [{
        toolUseId: 'tu-search-1',
        tool: 'search_books',
        input: { query: 'q1', targetRefs: [], gapId: GAP_A, assessment: TWO_GAP_ASSESSMENT },
      }],
    },
    { kind: 'tool_result', turnIndex: 1, ordinal: 1, toolUseId: 'tu-search-1', content: 'status: ok' },
    {
      kind: 'assistant',
      turnIndex: 2,
      ordinal: 0,
      toolCalls: [
        {
          toolUseId: 'tu-progress',
          tool: 'update_research_progress',
          input: { patches: [{ dimensionId: GAP_A, supportingAliases: ['src_1'] }] },
        },
        {
          toolUseId: 'tu-search-2',
          tool: 'search_books',
          input: { query: 'q2', targetRefs: [], gapId: GAP_B, assessment: TWO_GAP_ASSESSMENT },
        },
      ],
    },
    {
      kind: 'tool_result',
      turnIndex: 2,
      ordinal: 1,
      toolUseId: 'tu-progress',
      content: 'status: ok\nresearch progress updated',
    },
    { kind: 'tool_result', turnIndex: 2, ordinal: 2, toolUseId: 'tu-search-2', content: 'status: ok' },
  ];
}

describe('§3.12 第 5 条 · 旧 transcript 可恢复（阶段 4 删除旧工具面的保护网）', () => {
  it('deriveResearchProgress 仍能归约旧 update_research_progress：语义不变（d1 supported）', () => {
    const progress = deriveResearchProgress(legacyTranscript(), new Set([1]));
    expect(progress?.answerDimensions).toEqual([
      expect.objectContaining({ id: GAP_A, status: 'supported', supportingAliases: ['src_1'] }),
      expect.objectContaining({ id: GAP_B, status: 'missing', supportingAliases: [] }),
    ]);
  });

  it('locateResumePoint 对含 update_research_progress 的完整旧轮次不报错，续到下一轮模型调用', () => {
    expect(locateResumePoint({ researchSessionId: SESSION_ID, status: 'active' }, legacyTranscript(), []))
      .toEqual({ kind: 'next_model_call', turnIndex: 3 });
  });

  it('locateResumePoint 对未落 tool_result 的旧 submit_answer 轮：给出可续跑的 pending，不抛异常', () => {
    const transcript: TranscriptEntry[] = [
      ...legacyTranscript(),
      {
        kind: 'assistant',
        turnIndex: 3,
        ordinal: 0,
        toolCalls: [{
          toolUseId: 'tu-submit',
          tool: 'submit_answer',
          input: { coverage: 'partial', answerDraft: '要点 [[cite:src_1]]', limitations: ['缺 d2'] },
        }],
      },
    ];
    const point = locateResumePoint({ researchSessionId: SESSION_ID, status: 'active' }, transcript, []);
    expect(point.kind).toBe('pending_tool_executions');
    if (point.kind !== 'pending_tool_executions') throw new Error('unreachable');
    expect(point.pending.map(call => call.tool)).toEqual(['submit_answer']);
    expect(point.pending[0].resumeAction).toBe('retry');
  });

  it('locateResumePoint 对 answer_pending 的旧 submit_answer 会话：直接交给作答环，不重放工具', () => {
    const attempts: SearchAttemptRecord[] = [];
    expect(locateResumePoint({ researchSessionId: SESSION_ID, status: 'answer_pending' }, legacyTranscript(), attempts))
      .toEqual({ kind: 'answer_pending' });
  });

  it('端到端：含 update_research_progress 的会话崩溃后 resume——不报未知工具、进展语义不变、正常收口', async () => {
    const guard: LoopGuard = {
      check: ({ turnCount }) => {
        if (turnCount >= 3) throw new Error('simulated process crash before turn 3');
        return 'continue';
      },
    };
    const { deps } = await makeLoopDeps({
      guard,
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
      scripts: [
        {
          toolCalls: [{
            id: 'tu-search-1',
            name: 'search_books',
            args: { query: 'q1', targetRefs: [], gapId: GAP_A, assessment: TWO_GAP_ASSESSMENT },
          }],
        },
        {
          toolCalls: [
            {
              id: 'tu-progress',
              name: 'update_research_progress',
              args: { patches: [{ dimensionId: GAP_A, supportingAliases: ['src_1'] }] },
            },
            {
              id: 'tu-search-2',
              name: 'search_books',
              args: { query: 'q2', targetRefs: [], gapId: GAP_B, assessment: TWO_GAP_ASSESSMENT },
            },
          ],
        },
      ],
    });

    const decision: Extract<ProbeDecision, { kind: 'investigate' }> = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'investigate',
      resolvedQuestion: '作者为什么反对经验主义？',
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
      },
      sourceConstraint: { mode: 'none' },
      evidenceGoal: 'relevance',
      initialAssessment: TWO_GAP_ASSESSMENT,
    };
    await expect(createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision,
      signal: new AbortController().signal,
    })).rejects.toThrow('simulated process crash');

    // 崩溃前：update_research_progress 被接受（非 isError），旧工具面没有任何 unknown_tool
    const crashed = await transcriptStore.loadTranscript(SESSION_ID);
    const progressResult = crashed.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-progress');
    expect(progressResult).toMatchObject({ content: 'status: ok\nresearch progress updated' });
    expect(crashed.some(e => e.kind === 'tool_result' && e.errorCode === 'unknown_tool')).toBe(false);

    // 恢复点定位：整轮结果都已落库 → 下一次模型调用，不重放工具（无 pending 时与 attempts 无关）
    expect(locateResumePoint({ researchSessionId: SESSION_ID, status: 'active' }, crashed, []))
      .toEqual({ kind: 'next_model_call', turnIndex: 3 });

    // 第二个进程：guard 恢复正常，模型收口
    const { service: resumedCall } = scriptedCallService([{
      toolCalls: [{
        id: 'tu-submit-after-resume',
        name: 'submit_answer',
        args: {
          coverage: 'partial',
          answerDraft: '要点 [[cite:src_1]]',
          limitations: [`${GAP_B} 尚未取证`],
        },
      }],
    }]);
    deps.call = resumedCall;
    deps.guard = neverStopGuard;

    const outcome = await createResearcherLoopService(deps).resume({
      researchSessionId: SESSION_ID,
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });

    // 语义不变：恢复后从同一份 transcript 归约出的进展与崩溃前一致（d1 supported、d2 仍开放）
    const finalTranscript = await transcriptStore.loadTranscript(SESSION_ID);
    const knownAliases = await registryStore.knownAliasOrdinals(SESSION_ID);
    const progress = deriveResearchProgress(finalTranscript, knownAliases);
    expect(progress?.answerDimensions).toEqual([
      expect.objectContaining({ id: GAP_A, status: 'supported', supportingAliases: ['src_1'] }),
      expect.objectContaining({ id: GAP_B, status: 'missing' }),
    ]);
    expect(finalTranscript.some(e => e.kind === 'tool_result' && e.errorCode === 'unknown_tool')).toBe(false);
  });
});
