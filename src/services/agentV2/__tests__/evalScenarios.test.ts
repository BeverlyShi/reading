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
} from '../protocol';
import type { AgentEventSink, AgentWorkflowServices, AnswerServiceV2, ProbeService } from '../services';
import type { SufficiencyGateResult, SufficiencyGateService } from '../research/sufficiencyGate';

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
    // 阶段 6：终稿由净室 compose 依据 candidate.snippet 成文并给引文依据——snippet 必须是
    // 验真语料（sourceFacts.text）里真实存在的逐字原文，且过得了最小长度闸（≥16 字符），
    // 否则闸门必判 quote_unverified / quote_too_short。直接取整段正文最省心。
    snippet: book.text,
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
    snippet: `S-${id}：这是网页检索摘要，长度足以承载一次逐字引文核对`,
    citable: true,
    web: { url },
  };
}

/**
 * 判官桩：按顺序出牌，最后一份重复使用。阶段 6 起研究环由判官（Evidence Decision Policy）
 * 驱动——「下一步做什么」不再来自 Researcher 脚本，而是判定 + Runtime 的确定性映射。
 */
function scriptedJudge(results: SufficiencyGateResult[]) {
  let index = 0;
  const judge = vi.fn(async () => {
    const result = results[Math.min(index, results.length - 1)];
    index += 1;
    if (!result) throw new Error('scriptedJudge: 没有预置判定');
    return result;
  });
  return { gate: { judge } satisfies SufficiencyGateService, judge };
}

/** 判足：列出的别名全部支持 d1 */
function sufficientOn(aliases: string[]): SufficiencyGateResult {
  return {
    verdict: 'sufficient',
    decisionReason: '候选已完整回答问题。',
    dimensions: [{ id: SEED_GAP_ID, status: 'supported', supportingAliases: aliases, analysis: '直接命中。' }],
    nextAcquisitions: [],
  };
}

/** 不足 + 一条下一取证意图（search 或 expand_page） */
function insufficientWith(next: SufficiencyGateResult['nextAcquisitions'][number]): SufficiencyGateResult {
  return {
    verdict: 'insufficient',
    decisionReason: '仍缺直接支持的正文。',
    dimensions: [{ id: SEED_GAP_ID, status: 'missing', supportingAliases: [], analysis: '尚未覆盖。' }],
    nextAcquisitions: [next],
  };
}

interface LoopSetupOptions {
  taskId: string;
  conversationId: string;
  sufficiencyGate?: SufficiencyGateService;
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
    ...(opts.sufficiencyGate ? { sufficiencyGate: opts.sufficiencyGate } : {}),
    eventSink,
    guard,
    now: () => new Date().toISOString(),
  };
  return { deps, events, repository };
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
  /** 净室成文桩要写出的终稿正文（缺省=引用全部可引用证据的最小合法终稿） */
  composeDraft?: string;
}

function scriptedAnswerV2(
  opts: { reviews?: SemanticReviewResult[]; repairs?: AnswerRepairOutput[]; composeDraft?: string },
): AnswerServiceV2 {
  let reviewIndex = 0;
  let repairIndex = 0;
  return {
    // 阶段 6：研究环出口只带结构化 outcome（answerDraft 是占位），终稿一律由 Compose 成文——
    // 桩按「引用全部可引用证据」写一份最小合法终稿，让闸门/复核链路照常可测。
    async compose(input) {
      return {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: opts.composeDraft
          ?? `综合回答 ${input.evidence.map(e => `[[cite:${e.alias}]]`).join(' ')}`,
        coverage: input.outcome.status === 'complete' ? 'complete' : 'partial',
        ...(input.outcome.limitations.length > 0 ? { limitations: input.outcome.limitations } : {}),
        citationQuotes: input.evidence.map(e => ({ alias: e.alias, quote: e.quote })),
      };
    },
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
  const { deps, events, repository } = await setupLoop(opts);
  const researcherLoop = createResearcherLoopService(deps);
  let probeCalls = 0;
  const probe: ProbeService = { probe: async () => { probeCalls += 1; return opts.decision; } };
  const answerV2 = scriptedAnswerV2({
    reviews: opts.reviews,
    repairs: opts.repairs,
    ...(opts.composeDraft ? { composeDraft: opts.composeDraft } : {}),
  });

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
  return { snapshot, probeCalls, repository, events };
}

// ═══════════════════════════════ 场景 ═══════════════════════════════════════

describe('评测场景 1 · 单书内检索 → 判足收口', () => {
  it('全程研究段模型调用恰 2 次（探测 1 + 判官 1），零 Researcher 调用', async () => {
    const taskId = nextTaskId();
    const { gate, judge } = scriptedJudge([sufficientOn(['src_1'])]);
    const { snapshot, probeCalls } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      sufficiencyGate: gate,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    expect(snapshot.value).toBe('completed');
    expect(probeCalls).toBe(1);
    expect(judge).toHaveBeenCalledTimes(1);
  });
});

describe('评测场景 2 · 首轮 3 个并行检索 → 综合回答', () => {
  it('三条检索同轮并发执行，全部命中后综合作答', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { gate, judge } = scriptedJudge([sufficientOn(['src_1', 'src_2', 'src_3'])]);
    const { deps } = await setupLoop({
      taskId, conversationId,
      sufficiencyGate: gate,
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
    expect(judge).toHaveBeenCalledTimes(1);
    const budget = await registryStore.deriveBudgetState(`research:${taskId}`);
    expect(budget.spentSearchCalls).toBe(3); // 三条检索都真正执行了，互不阻塞
  });
});

describe('评测场景 3 · 第一批不足 → 第二轮继续 → 回答', () => {
  it('首批命中不足，判官给出的新 query 被直接映射成下一轮检索后作答', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { gate, judge } = scriptedJudge([
      insufficientWith({ kind: 'search', gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'zh', rationale: '换一个更具体的说法。' }),
      sufficientOn(['src_1', 'src_2']),
    ]);
    const { deps } = await setupLoop({
      taskId, conversationId,
      sufficiencyGate: gate,
      bookResultsByQuery: { q1: [bookHit('c1')], q2: [bookHit('c2')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId, conversationId,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(judge).toHaveBeenCalledTimes(2);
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
      sufficiencyGate: scriptedJudge([
        insufficientWith({ kind: 'expand_page', gapId: SEED_GAP_ID, targetAlias: 'src_1', rationale: '正文里应有完整过程。' }),
        sufficientOn(['src_2']),
      ]).gate,
      webResultsByQuery: { photosynthesis: [webHit('w1', 'http://bio.example.com/photo')] },
      readWebpage: async () => ({ content: RELEVANT, truncated: false }),
      // BEV-380：单一 web 来源本身已不再一票否决 low_risk（见 answerGate.ts riskGateVerdict），
      // 但本场景 search_web + read_page + submit_answer 共 3 轮，超过 Risk Gate 的
      // turnCount ≤ ANSWER_GATE_LOW_RISK_MAX_TURNS(2) 上限，仍判 needs_review，
      // 需要一次真实的（脚本化）语义复核才能走到 finalize。
      reviews: [{ schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [] }], // BEV-368 R2：空数组=通过
    });
    expect(snapshot.value).toBe('completed');
    // 精读产物（src_2）与原摘要（src_1）都是 web 候选，终稿引用后都晋升为 Evidence：
    // 本场景要钉的是「read_page 的正文能进证据链」，不是引用条数。
    const evidence = await registryStore.evidenceForSession(`research:${taskId}`);
    expect(evidence.length).toBeGreaterThanOrEqual(1);
    expect(evidence.every(e => e.sourceType === 'web')).toBe(true);
    void repository;
  });
});

// [阶段 6 删除]「评测场景 5 · 重复 query 被拒且不成循环」：这条场景的产生路径是**模型自己
//   一轮又一轮重发同一条 query**，随旧 Researcher 决策面消失——Runtime 合成动作按 actionKey
//   去重（见 loopTypes.acquisitionActionOf / sufficiencyCheckpoint 的 consumedActionKeys），
//   判官给出的新 query 也被协议校验强制不同于该 gap 的旧 query。duplicate_query 闸门本身
//   仍在，由 toolGate.test.ts 覆盖（见本文件头注释的收编关系）。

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
      sufficiencyGate: scriptedJudge([sufficientOn(['src_1', 'src_2'])]).gate,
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

describe('评测场景 7 · 预算耗尽 → 最后一批证据先评估 → 中性收口语义（P0-4b，BEV-368 §8.5）', () => {
  it('预算耗尽当轮判官判足 → 走正常提交路径 complete，不被机械否决为 partial', async () => {
    // 预算耗尽只回答"最晚什么时候不能继续检索"，不预设答案必须 partial——最后一批新证据
    // 必须先经判官评估（§3.12 故障矩阵第一行），判足就是正常提交路径。
    const taskId = nextTaskId();
    const { snapshot, repository } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      guardLimits: { maxTurns: 0 }, // 评测专用：Turn 0 落地后立即要求收口
      sufficiencyGate: scriptedJudge([sufficientOn(['src_1'])]).gate,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      bookResultsByQuery: { q1: [bookHit('c1')] },
      // 不再需要 reviews/repairs 脚本：低风险直通 finalize，不会触达 Reviewer/Repair。
    });
    expect(snapshot.value).toBe('completed');
    const terminal = await repository.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('completed');

    // WP-13：判足收口由 Runtime 直接组装，产物出身是 evidence_agent（不再是 legacy_researcher）
    const session = await registryStore.loadResearchSessionV2(`research:${taskId}`);
    expect(session?.submissionOrigin).toBe('evidence_agent');
  });
});

describe('评测场景 8 · 全部检索失败 → guard blocked no_usable_evidence → blocked', () => {
  it('会话内无任何 citable 候选，guard 直接判 blocked，不产生无依据回答', async () => {
    const taskId = nextTaskId();
    const { gate, judge } = scriptedJudge([sufficientOn(['src_1'])]);
    const { snapshot } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      guardLimits: { maxTurns: 0 },
      sufficiencyGate: gate,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      bookResultsByQuery: {}, // 种子检索零命中
    });
    expect(snapshot.value).toBe('blocked');
    // 一条可引用候选都没有：连判官都不该被问（没有 revision 可评），更不会产生回答草稿
    expect(judge).not.toHaveBeenCalled();
  });
});

describe('评测场景 9 · 虚构 alias 引用 → Gate 拦截 → Repair 仍非法 → 降级到证据摘要', () => {
  it('答案引用不存在的别名，机械校验三次（含两次修复）都不过 → 走 salvage 降级为 partial', async () => {
    const taskId = nextTaskId();
    const { snapshot, repository } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      // 研究段正常取证收口（有一条真候选 src_1），但成文与两次修复都引用了不存在的 src_9：
      // 机械校验三次都不过，且没有可摘的合法引文 → blocked。
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      sufficiencyGate: scriptedJudge([sufficientOn(['src_1'])]).gate,
      bookResultsByQuery: { q1: [bookHit('c1')] },
      composeDraft: '编造引用 [[cite:src_9]]',
      // BEV-360：repair 额度 1→2，第二次修复仍编造 → 才落 no_evidence_blocked
      repairs: [
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '仍然编造引用 [[cite:src_9]]',
          coverage: 'complete',
        },
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '第二次修复还是编造引用 [[cite:src_9]]',
          coverage: 'complete',
        },
      ],
    });
    // 阶段 6：研究段有合法候选（src_1）才谈得上「答案编造别名」——三次都不过后不再是
    // no_evidence_blocked，而是既有的 Evidence Summary 降级链（salvage → partial）。
    // 「无任何 citable 候选 → blocked」由评测场景 8 覆盖。
    expect(snapshot.value).toBe('partial');
    const terminal = await repository.loadTerminalState(taskId);
    expect(terminal?.kind).toBe('partial');
  });
});

// [阶段 6 删除]「评测场景 10 · 崩溃恢复零重复副作用」的 smoke 断言钉的是
//   `researcher:<session>:<turn>` 这个旧 Researcher 模型 operation 的缓存重放，该 operation
//   随旧决策面消失。崩溃恢复矩阵（含判官 operation 的缓存命中）仍由 crashMatrix.test.ts 完整覆盖。

describe('评测场景 11 · book_only 全程不被突破', () => {
  it('模型中途尝试 search_web 被 source_forbidden 拒绝，最终答案只含书内 Evidence', async () => {
    const taskId = nextTaskId();
    const conversationId = `conv-${taskId}`;
    const { gate, judge } = scriptedJudge([sufficientOn(['src_1'])]);
    const { deps } = await setupLoop({
      taskId, conversationId,
      sufficiencyGate: gate,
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
    expect(judge).toHaveBeenCalledTimes(1);
    // book_only 会话的工具面本身就没有 search_web：Runtime 只会合成书内检索，网页检索
    // 连被合成的机会都没有（静态收窄由 toolContract.stage1.test.ts 冻结）。
    const transcript = await transcriptStore.loadTranscript(`research:${taskId}`);
    expect(transcript.some(e => e.kind === 'assistant' && e.toolCalls.some(c => c.tool === 'search_web')))
      .toBe(false);
  });
});

describe('评测场景 12 · 零引用答案被 Gate 拦截，机械 Repair 补上引用后通过', () => {
  it('首次零引用 mechanical_fail → repair 补上合法引用 → low_risk → completed', async () => {
    const taskId = nextTaskId();
    const { snapshot } = await runPipeline({
      taskId, conversationId: `conv-${taskId}`,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      sufficiencyGate: scriptedJudge([sufficientOn(['src_1'])]).gate,
      composeDraft: '这是回答，没有引用。', // 净室成文零引用 → 机械闸门必拦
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
      sufficiencyGate: scriptedJudge([
        insufficientWith({ kind: 'search', gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'zh', rationale: '继续取证。' }),
      ]).gate,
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
    const { deps: depsA } = await setupLoop({ taskId: taskA, conversationId: convA });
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
    const sessionA = await registryStore.loadResearchSessionV2(`research:${taskA}`);
    expect(sessionA?.status).toBe('cancelled');

    const taskB = nextTaskId();
    const convB = `conv-${taskB}`;
    const { gate: gateB, judge: judgeB } = scriptedJudge([sufficientOn(['src_1'])]);
    const { deps: depsB } = await setupLoop({
      taskId: taskB, conversationId: convB,
      sufficiencyGate: gateB,
      bookResultsByQuery: { qB: [bookHit('cb')] },
    });
    const svcB = createResearcherLoopService(depsB);
    const outcomeB = await svcB.run({
      taskId: taskB, conversationId: convB,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-b', tool: 'search_books', input: { query: 'qB' } }] }),
      signal: new AbortController().signal,
    });
    expect(outcomeB).toMatchObject({ kind: 'answer_submitted' });
    expect(judgeB).toHaveBeenCalledTimes(1);
    const sessionB = await registryStore.loadResearchSessionV2(`research:${taskB}`);
    expect(sessionB?.status).toBe('answer_pending'); // 不受 task A 取消影响
  });
});
