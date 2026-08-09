/**
 * evalScenarios.test.ts — 十四项评测场景（BEV-375）
 *
 * 两套夹具：
 *  - setupLoop：真实 SQLite 登记簿/Transcript + InMemoryAgentRepository + scripted 模型桩，
 *    直接调用 research/loopDriver.ts 的 run()/resume()，用于只涉及研究环本身的场景。
 *  - runPipeline：在 setupLoop 之上叠一层真实 createAgentWorkflowMachine，加一个 probe 桩与
 *    可选的 answerV2 桩，从 'probing' 状态跑到终态，用于涉及终端作答闸门（Gate/Review/
 *    Repair/Finalize）的场景。
 *
 * 与既有测试的收编关系：#10（崩溃恢复）挂名引用 crashMatrix.test.ts（那里有完整八点），
 * 本文件只放一个精简 smoke 断言，不重复全部矩阵；#5/#7/#8/#12 用到的机制
 * （duplicate_query 拒绝、Loop Guard 强制收口、blocked 直判、Gate 机械失败→Repair）
 * 分别已有各自模块的单测覆盖（toolGate.test.ts 等价逻辑、loopGuard.test.ts、
 * answerGate.test.ts），本文件的断言聚焦"端到端行为"而非重新证明这些模块本身正确。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createActor, waitFor } from 'xstate';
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
import { InMemoryAgentRepository, frozenTask } from '../testing';
import { createResearcherLoopService, type ResearcherLoopDeps } from '../research/loopDriver';
import { landTurn } from '../research/loopLand';
import type { LoopCtx } from '../research/loopTypes';
import { createLoopGuard, DEFAULT_LOOP_LIMITS, type ResearchLoopLimits } from '../research/loopGuard';
import { createAgentWorkflowMachine } from '../workflowMachine';
import type { ToolExecutorDeps } from '../research/toolExecutor';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type AnswerRepairOutput,
  type EvidenceAssessment,
  type NormalizedBookResult,
  type NormalizedSearchResult,
  type ProbeDecision,
  type SemanticReviewResult,
  type SourceConstraint,
  type TaskContract,
} from '../protocol';
import type { AgentEventSink, AgentWorkflowServices, AnswerServiceV2, ProbeService } from '../services';
import type { ResearcherCallInput, ResearcherCallService } from '../services';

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

// ── 共用夹具 ────────────────────────────────────────────────────────────────

let taskCounter = 0;
function nextTaskId(): string {
  taskCounter += 1;
  return `eval-task-${taskCounter}`;
}

const MIN_CONTRACT: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: 'q',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};

function bookHit(id: string, overrides: Partial<NormalizedBookResult> = {}): NormalizedSearchResult {
  const book = {
    bookRef: 'book:b1',
    bookTitle: '《活着》',
    chunkId: id,
    // BEV-378 P0：book 候选的验真语料取 sourceFacts.text，需过引文最小长度闸
    text: `原文-${id}：这是书内候选材料的整段正文，用于逐字引文验真`,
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

function webHit(id: string, url: string): NormalizedSearchResult {
  return {
    resultRef: `res:web:${id}`,
    actionId: 'n/a',
    questionId: 'loop',
    source: 'web',
    title: `T-${id}`,
    snippet: `S-${id}`,
    citable: true,
    web: { url },
  };
}

interface ScriptTurn {
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}

/**
 * #16：search_books/search_web 从研究环第 1 轮起结构必填 assessment/gapId（同 loopDriver.test.ts
 * 头注释）。本文件的场景聚焦端到端行为，不是这道机制本身，脚本没显式带 assessment 时统一
 * 补一份满足闸门的最小默认值，显式带了的原样透传。
 */
const DEFAULT_TEST_ASSESSMENT = {
  answerDimensions: [{ id: 'd1', label: '回答所需的核心证据', necessity: 'required', status: 'missing', supportingAliases: [] }],
  verdict: 'insufficient',
};

const DEFAULT_COMPLETE_ASSESSMENT = {
  answerDimensions: [{
    id: 'd1', label: '回答所需的核心证据', necessity: 'required', status: 'supported', supportingAliases: ['src_1'],
  }],
  verdict: 'sufficient_complete',
};

function withDefaultAssessment(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (name === 'submit_answer' && args.coverage === 'complete' && args.assessment === undefined) {
    return { ...args, assessment: DEFAULT_COMPLETE_ASSESSMENT };
  }
  if ((name !== 'search_books' && name !== 'search_web') || args.assessment !== undefined) return args;
  return { ...args, assessment: DEFAULT_TEST_ASSESSMENT, gapId: args.gapId ?? 'd1' };
}

function scriptedCallService(scripts: ScriptTurn[]) {
  let index = 0;
  const service: ResearcherCallService = {
    async call(_input: ResearcherCallInput) {
      const script = scripts[index];
      if (!script) throw new Error(`scriptedCallService: 第 ${index} 次调用没有预置脚本`);
      index += 1;
      return {
        content: '',
        finishReason: 'tool_calls',
        toolCalls: script.toolCalls.map(t => ({ id: t.id, type: 'function' as const, function: { name: t.name, arguments: JSON.stringify(withDefaultAssessment(t.name, t.args)) } })),
      };
    },
  };
  return { service, callCount: () => index };
}

interface LoopSetupOptions {
  taskId: string;
  conversationId: string;
  scripts?: ScriptTurn[];
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  readWebpage?: (url: string) => Promise<{ content: string; title?: string; truncated: boolean } | null>;
  webAvailable?: boolean;
  guardLimits?: Partial<ResearchLoopLimits>;
}

async function setupLoop(opts: LoopSetupOptions) {
  await conversationStore.createConversation({ id: opts.conversationId });
  // frozenTask() 固定用 'conversation-1' 做 request.conversationId（testing/fixtures.ts），
  // runPipeline 走 workflowActors 的 research actor 时会读 task.request.conversationId
  // （不是本函数入参的 opts.conversationId）——两个夹具共用一份 setupLoop，两个会话 id
  // 都要提前建好父行，否则 createResearchSessionV2 的 conversation_id FK 会炸。
  await conversationStore.createConversation({ id: 'conversation-1' });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(opts.taskId));

  const { service: call, callCount } = scriptedCallService(opts.scripts ?? []);
  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };
  const resources = [{ ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const }];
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
      candidateByAlias: registryStore.candidateByAlias,
      completedReadPageAttemptByUrl: registryStore.completedReadPageAttemptByUrl,
      knownAliasOrdinals: registryStore.knownAliasOrdinals,
    },
    resolveResources: async () => resources,
    webAvailable: async () => opts.webAvailable ?? true,
    searchBooks: async input => opts.bookResultsByQuery?.[input.action.query] ?? [],
    searchWeb: async action => ({ results: opts.webResultsByQuery?.[action.query] ?? [], unavailable: false }),
    readWebpage: opts.readWebpage ?? (async () => null),
  };
  const limits: ResearchLoopLimits = { ...DEFAULT_LOOP_LIMITS, ...opts.guardLimits };
  const guard = createLoopGuard(limits, {
    newCandidateCountsByTurn: registryStore.newCandidateCountsByTurn,
    loadTranscript: transcriptStore.loadTranscript,
    citableCandidatesForSession: registryStore.citableCandidatesForSession,
  });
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
    guard,
    now: () => new Date().toISOString(),
  };
  return { deps, events, callCount, repository };
}

type InvestigateDecision = Extract<ProbeDecision, { kind: 'investigate' }>;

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
  resolvedQuestion?: string;
  sourceConstraint?: SourceConstraint;
  resolvedScope?: InvestigateDecision['resolvedScope'];
  initialSearchCalls?: Array<{ toolUseId: string; tool: 'search_books' | 'search_web'; input: Record<string, unknown> }>;
} = {}): InvestigateDecision {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: opts.resolvedQuestion ?? '作者为什么反对经验主义？',
    resolvedScope: opts.resolvedScope ?? {
      status: 'resolved', confidence: 'high', targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    sourceConstraint: opts.sourceConstraint ?? { mode: 'none' },
    initialAssessment: SEED_ASSESSMENT,
    ...(opts.initialSearchCalls ? { initialSearchCalls: withSeedAssessment(opts.initialSearchCalls) } : {}),
  };
}

// ── 全链路夹具：probe 桩 + 真实 researcherLoop + answerV2 桩 → 状态机 ─────────

interface PipelineOptions extends LoopSetupOptions {
  decision: Extract<ProbeDecision, { kind: 'investigate' }>;
  reviews?: SemanticReviewResult[];
  repairs?: AnswerRepairOutput[];
}

function scriptedAnswerV2(opts: { reviews?: SemanticReviewResult[]; repairs?: AnswerRepairOutput[] }): AnswerServiceV2 {
  let reviewIndex = 0;
  let repairIndex = 0;
  return {
    async review() {
      const result = opts.reviews?.[reviewIndex];
      reviewIndex += 1;
      if (!result) throw new Error(`scriptedAnswerV2: 第 ${reviewIndex} 次 review 没有预置脚本`);
      return result;
    },
    async repair() {
      const result = opts.repairs?.[repairIndex];
      repairIndex += 1;
      if (!result) throw new Error(`scriptedAnswerV2: 第 ${repairIndex} 次 repair 没有预置脚本`);
      return result;
    },
  };
}

async function runPipeline(opts: PipelineOptions) {
  const { deps, events, callCount, repository } = await setupLoop(opts);
  const researcherLoop = createResearcherLoopService(deps);
  let probeCalls = 0;
  const probe: ProbeService = { probe: async () => { probeCalls += 1; return opts.decision; } };
  const answerV2 = scriptedAnswerV2({ reviews: opts.reviews, repairs: opts.repairs });

  const services: AgentWorkflowServices = {
    probe,
    answer: {
      answerDirect: () => { throw new Error('v1 answer 不应被触达'); },
      finalize: () => { throw new Error('v1 answer 不应被触达'); },
    },
    repository,
    eventSink: deps.eventSink,
    now: () => 'now',
    researcherLoop,
    answerV2,
  };

  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: { taskId: opts.taskId, recovery: { state: 'probing', probeAttempt: 0, repairCount: 0 }, recover: false },
  });
  actor.start();
  const snapshot = await waitFor(
    actor,
    s => ['completed', 'partial', 'blocked', 'failed', 'cancelled'].includes(s.value as string),
    { timeout: 5000 },
  );
  return { snapshot, probeCalls, researcherCallCount: callCount, repository, events };
}

// ═══════════════════════════════ 场景 ═══════════════════════════════════════

describe('评测场景 1 · 单书内检索 → submit_answer', () => {
  it('全程模型调用恰 2 次（探测 1 + researcher 1），作答段 0 次', async () => {
    const taskId = nextTaskId();
    const { snapshot, probeCalls, researcherCallCount } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '答案 [[cite:src_1]]', citationQuotes: [{ alias: 'src_1', quote: '这是书内候选材料的整段正文，用于逐字引文验真' }] } }] }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    expect(snapshot.value).toBe('completed');
    expect(probeCalls).toBe(1);
    expect(researcherCallCount()).toBe(1);
  });
});

describe('评测场景 2 · 首轮 3 个并行检索 → 综合回答', () => {
  it('三条检索同轮并发执行，全部命中后综合作答', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { deps, callCount } = await setupLoop({
      taskId, conversationId,
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '综合回答 [[cite:src_1,src_2,src_3]]' } }] }],
      bookResultsByQuery: { qa: [bookHit('ca')], qb: [bookHit('cb')] },
      webResultsByQuery: { qc: [webHit('wc', 'http://c.com')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId, conversationId,
      decision: investigateDecision({
        initialSearchCalls: [
          { toolUseId: 's-a', tool: 'search_books', input: { query: 'qa' } },
          { toolUseId: 's-b', tool: 'search_books', input: { query: 'qb' } },
          { toolUseId: 's-c', tool: 'search_web', input: { query: 'qc' } },
        ],
      }),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1);
    const budget = await registryStore.deriveBudgetState(`research:${taskId}`);
    expect(budget.spentSearchCalls).toBe(3); // 三条检索都真正执行了，互不阻塞
  });
});

describe('评测场景 3 · 第一批不足 → 第二轮继续 → 回答', () => {
  it('首批命中不足，模型再发一轮检索后作答', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { deps, callCount } = await setupLoop({
      taskId, conversationId,
      scripts: [
        { toolCalls: [{ id: 'tu-2', name: 'search_books', args: { query: 'q2' } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'ok [[cite:src_1,src_2]]' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId, conversationId,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(2);
  });
});

describe('评测场景 4 · web 摘要 → read_page → passage → 引用 → Evidence → 回答', () => {
  const RELEVANT = '光合作用是植物利用光能将二氧化碳和水转化为有机物并释放氧气的过程，'
    + '这一过程主要发生在叶绿体中，光合作用效率受光照强度和温度影响很大。';

  it('read_page 把 citable=false 的网页摘要提升为 citable=true 候选，随后被引用并晋升为 Evidence', async () => {
    const taskId = nextTaskId();
    const { snapshot, repository } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      decision: investigateDecision({
        resolvedQuestion: '光合作用的过程是什么？',
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_web', input: { query: 'photosynthesis' } }],
      }),
      scripts: [
        { toolCalls: [{ id: 'tu-read', name: 'read_page', args: { alias: 'src_1' } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '解释 [[cite:src_2]]', citationQuotes: [{ alias: 'src_2', quote: '这一过程主要发生在叶绿体中，光合作用效率受光照强度和温度影响很大' }] } }] },
      ],
      webResultsByQuery: { photosynthesis: [webHit('w1', 'http://bio.example.com/photo')] },
      readWebpage: async () => ({ content: RELEVANT, truncated: false }),
      // BEV-380：单一 web 来源本身已不再一票否决 low_risk（见 answerGate.ts riskGateVerdict），
      // 但本场景 search_web + read_page + submit_answer 共 3 轮，超过 Risk Gate 的
      // turnCount ≤ ANSWER_GATE_LOW_RISK_MAX_TURNS(2) 上限，仍判 needs_review，
      // 需要一次真实的（脚本化）语义复核才能走到 finalize。
      reviews: [{ schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [] }], // BEV-368 R2：空数组=通过
    });
    expect(snapshot.value).toBe('completed');
    const evidence = await registryStore.evidenceForSession(`research:${taskId}`);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].sourceType).toBe('web');
    void repository;
  });
});

describe('评测场景 5 · 重复 query 被拒且不成循环', () => {
  it('连续重复同一 query 被 duplicate_query 拒绝，guard 无进展检测收口，不死循环', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { deps, callCount } = await setupLoop({
      taskId, conversationId,
      guardLimits: { maxConsecutiveNoNewCandidateTurns: 2, maxTurns: 20, maxElapsedMs: 10 * 60_000 },
      scripts: [
        { toolCalls: [{ id: 'tu-dup-1', name: 'search_books', args: { query: 'q1' } }] },
        { toolCalls: [{ id: 'tu-dup-2', name: 'search_books', args: { query: 'q1' } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
          coverage: 'partial', answerDraft: 'ok [[cite:src_1]]', limitations: ['d1 未找到更多材料'],
        } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId, conversationId,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBeLessThanOrEqual(3); // 有限步收敛，不无限重试重复 query
    const transcript = await transcriptStore.loadTranscript(`research:${taskId}`);
    const dupRejections = transcript.filter(e => e.kind === 'tool_result' && e.errorCode === 'duplicate_query');
    expect(dupRejections.length).toBeGreaterThan(0);
  });
});

describe('评测场景 6 · 证据矛盾场景：两条相互矛盾的检索结果双引用', () => {
  it('两条矛盾候选都被引用、都晋升为 Evidence（答案是否恰当呈现分歧属真人评测，此处只断言行为）', async () => {
    const taskId = nextTaskId();
    const { snapshot } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      decision: investigateDecision({
        initialSearchCalls: [
          { toolUseId: 's-a', tool: 'search_books', input: { query: 'qa' } },
          { toolUseId: 's-b', tool: 'search_books', input: { query: 'qb' } },
        ],
      }),
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '两种说法并存 [[cite:src_1]] 与 [[cite:src_2]] 相互矛盾。', citationQuotes: [{ alias: 'src_1', quote: '作者认为经验主义是可靠的认识来源。' }, { alias: 'src_2', quote: '作者又认为经验主义会导致认识的局限。' }] } }] }],
      bookResultsByQuery: {
        qa: [bookHit('ca', { text: '作者认为经验主义是可靠的认识来源。' })],
        qb: [bookHit('cb', { text: '作者又认为经验主义会导致认识的局限。' })],
      },
    });
    expect(snapshot.value).toBe('completed');
    const evidence = await registryStore.evidenceForSession(`research:${taskId}`);
    expect(evidence).toHaveLength(2);
  });
});

describe('评测场景 7 · 预算耗尽 → 强制收口 → 中性收口语义（P0-4b，BEV-368 §8.5）', () => {
  it('强制收口轮模型（researcher）如实自判证据已充分、正常提交 complete → Gate 不机械否决，直接 completed(complete)', async () => {
    // 预算耗尽只回答"最晚什么时候不能继续检索"，不预设答案必须 partial——只有系统代提交
    // （submissionOrigin=system_fallback）才强制 partial，模型本轮正常 submit_answer（研究员
    // 自判）按既有证据校验判定，此处证据齐全（单一书源、1 条合法逐字引文）应直接通过。
    const taskId = nextTaskId();
    const { snapshot, repository } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      guardLimits: { maxTurns: 0 }, // 评测专用：不给 Researcher 自主轮次，Turn 0 落地后立即强制收口
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '证据充分的回答 [[cite:src_1]]', citationQuotes: [{ alias: 'src_1', quote: '这是书内候选材料的整段正文，用于逐字引文验真' }] } }] }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
      // 不再需要 reviews/repairs 脚本：低风险直通 finalize，不会触达 Reviewer/Repair。
    });
    expect(snapshot.value).toBe('completed');
    const terminal = await repository.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('completed');

    const session = await registryStore.loadResearchSessionV2(`research:${taskId}`);
    expect(session?.submissionOrigin).toBe('legacy_researcher');
  });
});

describe('评测场景 8 · 全部检索失败 → guard blocked no_usable_evidence → blocked', () => {
  it('会话内无任何 citable 候选，guard 直接判 blocked，不产生无依据回答', async () => {
    const taskId = nextTaskId();
    const { snapshot, researcherCallCount } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      guardLimits: { maxTurns: 0 },
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      scripts: [],
      bookResultsByQuery: {}, // 种子检索零命中
    });
    expect(snapshot.value).toBe('blocked');
    expect(researcherCallCount()).toBe(0); // guard 在模型调用前就拦下了，没有产生任何回答草稿
  });
});

describe('评测场景 9 · 虚构 alias 引用 → Gate 拦截 → Repair 仍非法 → blocked', () => {
  it('答案引用不存在的别名，机械校验三次（含两次修复）都不过且无可摘证据 → blocked', async () => {
    const taskId = nextTaskId();
    const { snapshot, repository } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      decision: investigateDecision({ initialSearchCalls: [] }),
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: '编造引用 [[cite:src_1]]', limitations: ['没有可验证来源'],
      } }] }],
      // BEV-360：repair 额度 1→2，第二次修复仍编造 → 才落 no_evidence_blocked
      repairs: [
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '仍然编造引用 [[cite:src_1]]',
          coverage: 'complete',
        },
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '第二次修复还是编造引用 [[cite:src_1]]',
          coverage: 'complete',
        },
      ],
    });
    expect(snapshot.value).toBe('blocked');
    const terminal = await repository.loadTerminalState(taskId);
    expect(terminal?.blocked?.reasonCode).toBe('required_material_missing');
  });
});

describe('评测场景 10 · 崩溃恢复零重复副作用（挂名引用 crashMatrix.test.ts）', () => {
  it('见 crashMatrix.test.ts 的完整八点矩阵；此处只做精简 smoke：幂等重放不重复调模型', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { deps, repository, callCount } = await setupLoop({ taskId, conversationId, scripts: [] });
    await registryStore.createResearchSessionV2({
      researchSessionId: `research:${taskId}`, taskId, conversationId,
      contract: MIN_CONTRACT, budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const session = await registryStore.loadResearchSessionV2(`research:${taskId}`);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(taskId) };
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }],
      workToolUseIds: new Set(['seed-begin']),
    });
    const now = new Date().toISOString();
    const opId = `researcher:research:${taskId}:1`;
    await repository.claimOperation({
      schemaVersion: 1, operationId: opId, idempotencyKey: opId, taskId, runId: `run-${taskId}`,
      phase: 'research', status: 'running', attempt: 0, updatedAt: now,
    }, true);
    await repository.completeOperation(opId, {
      toolCalls: [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: {
        coverage: 'partial', answerDraft: 'cached', limitations: ['恢复 smoke 不声明完整覆盖'],
      } }],
    }, now);
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: `research:${taskId}`, signal: new AbortController().signal });
    expect(outcome).toMatchObject({ kind: 'answer_submitted', answerDraft: 'cached' });
    expect(callCount()).toBe(0);
  });
});

describe('评测场景 11 · book_only 全程不被突破', () => {
  it('模型中途尝试 search_web 被 source_forbidden 拒绝，最终答案只含书内 Evidence', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { deps, callCount } = await setupLoop({
      taskId, conversationId,
      scripts: [
        { toolCalls: [{ id: 'tu-web', name: 'search_web', args: { query: 'qw' } }] },
        { toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '仅书内 [[cite:src_1]]' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
      webResultsByQuery: { qw: [webHit('w1', 'http://x.com')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId, conversationId,
      decision: investigateDecision({
        sourceConstraint: { mode: 'book_only' },
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(2);
    const transcript = await transcriptStore.loadTranscript(`research:${taskId}`);
    const webResult = transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'tu-web');
    expect(webResult).toMatchObject({ errorCode: 'source_forbidden', isError: true });
  });
});

describe('评测场景 12 · 零引用答案被 Gate 拦截，机械 Repair 补上引用后通过', () => {
  it('首次零引用 mechanical_fail → repair 补上合法引用 → low_risk → completed', async () => {
    const taskId = nextTaskId();
    const { snapshot } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '这是回答，没有引用。' } }] }],
      bookResultsByQuery: { q1: [bookHit('c1')] },
      repairs: [{ schemaVersion: AGENT_V2_SCHEMA_VERSION, answerDraft: '补上引用后的回答 [[cite:src_1]]。', coverage: 'complete', citationQuotes: [{ alias: 'src_1', quote: '这是书内候选材料的整段正文，用于逐字引文验真' }] }],
    });
    expect(snapshot.value).toBe('completed');
  });
});

describe('评测场景 13 · 研究中用户取消', () => {
  it('在途中止、预算不回退、session cancelled、不产生最终答案', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const controller = new AbortController();
    let guardCalls = 0;
    const { deps } = await setupLoop({
      taskId, conversationId,
      scripts: [{ toolCalls: [{ id: 'tu-2', name: 'search_books', args: { query: 'q2' } }] }],
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    deps.guard = { check: () => { guardCalls += 1; if (guardCalls === 1) controller.abort(); return 'continue'; } };
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId, conversationId,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: controller.signal,
    });
    expect(outcome).toMatchObject({ kind: 'cancelled' });
    const session = await registryStore.loadResearchSessionV2(`research:${taskId}`);
    expect(session?.status).toBe('cancelled');
    const budget = await registryStore.deriveBudgetState(`research:${taskId}`);
    // abort 发生在 guard.check 内部（副作用），但当轮已经在途的模型调用/检索不会被腰斩——
    // 种子检索（q1）+ abort 触发前已经发起的那一轮检索（q2）都真实花掉了预算，下一次循环
    // 顶部才真正读到 signal.aborted 收口。这里断言的是"不回退"，不是"恰好等于种子那一次"。
    expect(budget.spentSearchCalls).toBe(2);
  });
});

describe('评测场景 14 · 研究中新消息打断：旧会话取消后新任务正常完成', () => {
  it('task A 被取消后，task B（新会话）不受影响、正常首轮完成', async () => {
    const taskA = nextTaskId();
    const convA = `conv-${taskA}`;
    const { deps: depsA, callCount: callCountA } = await setupLoop({ taskId: taskA, conversationId: convA, scripts: [] });
    const svcA = createResearcherLoopService(depsA);
    // task A 代表"新消息打断"发生的那一刻——研究还没跑出第一次真正的模型调用就被打断，
    // 用预先 abort 的 signal 模拟：run() 顶部的 signal.aborted 检查先于种子轮落地触发，
    // 不需要真的驱动一整轮模型交互就能落到 cancelled。
    const abortedController = new AbortController();
    abortedController.abort();
    const outcomeA = await svcA.run({
      taskId: taskA, conversationId: convA,
      decision: investigateDecision({ initialSearchCalls: [] }),
      signal: abortedController.signal,
    });
    expect(outcomeA).toMatchObject({ kind: 'cancelled' });
    expect(callCountA()).toBe(0); // 全程没有触发任何模型调用
    const sessionA = await registryStore.loadResearchSessionV2(`research:${taskA}`);
    expect(sessionA?.status).toBe('cancelled');

    const taskB = nextTaskId();
    const convB = `conv-${taskB}`;
    const { deps: depsB, callCount: callCountB } = await setupLoop({
      taskId: taskB, conversationId: convB,
      scripts: [{ toolCalls: [{ id: 'tu-submit', name: 'submit_answer', args: { coverage: 'complete', answerDraft: '新任务回答 [[cite:src_1]]' } }] }],
      bookResultsByQuery: { qB: [bookHit('cb')] },
    });
    const svcB = createResearcherLoopService(depsB);
    const outcomeB = await svcB.run({
      taskId: taskB, conversationId: convB,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-b', tool: 'search_books', input: { query: 'qB' } }] }),
      signal: new AbortController().signal,
    });
    expect(outcomeB).toMatchObject({ kind: 'answer_submitted' });
    expect(callCountB()).toBe(1);
    const sessionB = await registryStore.loadResearchSessionV2(`research:${taskB}`);
    expect(sessionB?.status).toBe('answer_pending'); // 不受 task A 取消影响
  });
});
