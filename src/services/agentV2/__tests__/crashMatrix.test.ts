/**
 * crashMatrix.test.ts — 端到端崩溃矩阵：八个注入点 × 恢复后零重复副作用（BEV-375）
 *
 * 前四点（研究环内部）复用 loopDriver.test.ts 的手法：真实 SQLite 登记簿/Transcript +
 * InMemoryAgentRepository + scripted 模型桩，中断点通过「只手工落地部分状态、不跑完整
 * landTurn」模拟，随后调用 resume() 断言零重复副作用。
 * 后三点（终端作答闸门）+ 取消点复用 answerPipelineV2.test.ts 的手法：真实状态机 +
 * researcherLoop/answerV2 桩，中断点通过「预置 operations 表到崩溃前一刻、缺终态」模拟，
 * 随后从对应 recovery state 起一个新 actor 断言零重复副作用。
 *
 * 与既有测试的收编关系：点 3/4 分别对应 loopDriver.test.ts 的
 * 「resume · 三条恢复定位 (b)」「resume · 幂等重放」，本文件在同一夹具下补上崩溃矩阵
 * 明确要求的不变量断言（模型调用数/attempt 行数/证据行数/事件计数），不是简单复制。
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
import { createResearcherLoopService, neverStopGuard } from '../research/loopDriver';
import type { LoopGuard, ResearcherLoopDeps } from '../research/loopDriver';
import type { SufficiencyGateResult, SufficiencyGateService } from '../research/sufficiencyGate';
import { landTurn } from '../research/loopLand';
import { SYSTEM_FORCED_SUBMIT_TOOL_USE_ID, type LoopCtx } from '../research/loopTypes';
import { acquisitionActionKey, actionIdFor } from '../research/actionId';
import { latestEvidenceRevision, taskContractHashOf } from '../research/evidenceRevision';
import type { ToolExecutorDeps } from '../research/toolExecutor';
import { createAgentWorkflowMachine } from '../workflowMachine';
import { operationId } from '../operation';
import {
  AGENT_V2_SCHEMA_VERSION,
  aliasFor,
  type AgentRuntimeEvent,
  type NormalizedBookResult,
  type NormalizedSearchResult,
  type ResearcherLoopOutcome,
  type ResourceDescriptor,
  type SearchCandidateRecord,
  type TaskContract,
  type TranscriptEntry,
} from '../protocol';
import type { AgentEventSink, AgentWorkflowServices, AnswerServiceV2 } from '../services';
import type { ResearcherLoopService } from '../research/loopDriver';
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

// ═══════════════════════════ 点 1-4：研究环内部（loopDriver） ═══════════════════════════

const TASK_ID = 'task-crash';
const CONVERSATION_ID = 'conv-crash';
const SESSION_ID = `research:${TASK_ID}`;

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

function scriptedCallService(scripts: Array<{ id: string; name: string; args: Record<string, unknown> }[]>) {
  let index = 0;
  const service: ResearcherCallService = {
    async call(_input: ResearcherCallInput) {
      const script = scripts[index];
      if (!script) throw new Error(`scriptedCallService: 第 ${index} 次调用没有预置脚本`);
      index += 1;
      return {
        content: '',
        finishReason: 'tool_calls',
        toolCalls: script.map(t => ({ id: t.id, type: 'function' as const, function: { name: t.name, arguments: JSON.stringify(t.args) } })),
      };
    },
  };
  return { service, callCount: () => index };
}

interface LoopSetupOptions {
  scripts?: Array<{ id: string; name: string; args: Record<string, unknown> }[]>;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  resources?: ResourceDescriptor[];
  /** 阶段 2 矩阵第 9 行：需要一个会请求收口的 guard，验证它不能抢在 Gate 之前收口 */
  guard?: LoopGuard;
  sufficiencyGate?: SufficiencyGateService;
}

async function setupLoop(opts: LoopSetupOptions = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));

  const { service: call, callCount } = scriptedCallService(opts.scripts ?? []);
  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };
  const resources = opts.resources ?? [
    { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
  ];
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
    },
    resolveResources: async () => resources,
    webAvailable: async () => true,
    searchBooks: async input => opts.bookResultsByQuery?.[input.action.query] ?? [],
    searchWeb: async () => ({ results: [], unavailable: false }),
    readWebpage: async () => null,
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
    eventSink,
    guard: opts.guard ?? neverStopGuard,
    now: () => new Date().toISOString(),
  };
  return { deps, events, callCount, repository };
}

async function createSession(): Promise<void> {
  await registryStore.createResearchSessionV2({
    researchSessionId: SESSION_ID,
    taskId: TASK_ID,
    conversationId: CONVERSATION_ID,
    contract: MIN_CONTRACT,
    budgetLimits: { searchCalls: 10, pageReads: 5 },
  });
}

/**
 * #10：Turn 0 起 search_books/search_web 结构必填 assessment/gapId——崩溃矩阵的夹具直接手写
 * transcript 与 attempt，这里统一补上最小合法初始自评，保持与真实 Probe 输出同形。
 */
const SEED_GAP_ID = 'd1';
const SEED_ASSESSMENT = {
  answerDimensions: [
    { id: SEED_GAP_ID, label: '回答所需的核心证据', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
};

function searchInput(query: string): Record<string, unknown> {
  return { query, gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT };
}

describe('崩溃矩阵 1 · begin_research 后、首个工具执行前', () => {
  it('恢复后只补执行未落地的检索，不重复调用模型/不重复扣预算', async () => {
    const { deps, callCount } = await setupLoop({
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: '答案 [[cite:src_1]]', limitations: ['恢复测试不声明完整覆盖'],
      } }]],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };

    // 崩溃点：assistant 消息（begin_research + 一条检索）已落 transcript，begin_research
    // 的 tool_result 已写，检索调用完全没碰（无 attempt、无 tool_result）——模拟进程在
    // 「landTurn 处理完 begin_research、还没跑到检索的 executeSearchTurn」这一刻死掉。
    const calls = [
      { toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } },
      { toolUseId: 'seed-1', tool: 'search_books', input: searchInput('q1') },
    ];
    await landTurn({ ctx, session, turnIndex: 0, fullToolCalls: calls, workToolUseIds: new Set(['seed-begin']) });

    const attemptsBefore = await registryStore.deriveBudgetState(SESSION_ID);
    expect(attemptsBefore.spentSearchCalls).toBe(0);

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1); // 只有 submit_answer 那一次真正的模型调用
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(1); // 检索只真正执行了一次，没有重复扣预算
    const candidates = await registryStore.candidatesByAction(
      SESSION_ID,
      actionIdFor(SESSION_ID, 0, 'search_books', searchInput('q1'), 2),
    );
    expect(candidates).toHaveLength(1);
  });
});

describe('崩溃矩阵 2 · 工具执行中（一个 settled 一个未 settle）', () => {
  it('恢复后只重试未 settle 的那条，已 settle 的不重复执行/不重复登记候选', async () => {
    const { deps, callCount } = await setupLoop({
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: '答案 [[cite:src_1,src_2]]', limitations: ['恢复测试不声明完整覆盖'],
      } }]],
      bookResultsByQuery: { qa: [bookHit('ca')], qb: [bookHit('cb')] },
    });
    await createSession();

    const seededSession = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!seededSession) throw new Error('会话创建失败');
    const seededCtx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    await landTurn({
      ctx: seededCtx, session: seededSession, turnIndex: 0,
      fullToolCalls: [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }],
      workToolUseIds: new Set(['seed-begin']),
    });

    const turnIndex = 1;
    const callA = { toolUseId: 'c-a', tool: 'search_books', input: searchInput('qa') };
    const callB = { toolUseId: 'c-b', tool: 'search_books', input: searchInput('qb') };
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex, ordinal: 0, toolCalls: [callA, callB],
    });
    // A：已 settle（完整落地 attempt+candidate+tool_result）
    const actionIdA = actionIdFor(SESSION_ID, turnIndex, 'search_books', callA.input, 1);
    await registryStore.insertAttempt({
      actionId: actionIdA, researchSessionId: SESSION_ID, turnIndex, tool: 'search_books',
      query: 'qa', queryFingerprint: 'fp:qa', targetRefs: ['book:b1'], status: 'running',
    });
    const registeredA = await registryStore.registerCandidate({
      candidateRef: 'cand_a', actionId: actionIdA, researchSessionId: SESSION_ID,
      sourceType: 'book', citable: true, resultId: 'res:book:b1:ca', snippet: 'snippet-ca', sourceFacts: {},
    });
    await registryStore.settleAttempt(SESSION_ID, actionIdA, 'completed');
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'tool_result', turnIndex, ordinal: 1, toolUseId: 'c-a', content: `status: ok\n${registeredA.candidateRef}`,
    });
    // B：running，未 settle（无 tool_result）——模拟 Promise.allSettled 里这一条还没跑完就崩了
    const actionIdB = actionIdFor(SESSION_ID, turnIndex, 'search_books', callB.input, 2);
    await registryStore.insertAttempt({
      actionId: actionIdB, researchSessionId: SESSION_ID, turnIndex, tool: 'search_books',
      query: 'qb', queryFingerprint: 'fp:qb', targetRefs: ['book:b1'], status: 'running',
    });

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1);
    const candidatesA = await registryStore.candidatesByAction(SESSION_ID, actionIdA);
    expect(candidatesA).toHaveLength(1); // A 未被重新执行，候选数不变
    const candidatesB = await registryStore.candidatesByAction(SESSION_ID, actionIdB);
    expect(candidatesB).toHaveLength(1); // B 恢复后补跑一次，恰好登记一条
    const attemptA = await registryStore.attemptById(SESSION_ID, actionIdA);
    expect(attemptA?.status).toBe('completed');
    const attemptB = await registryStore.attemptById(SESSION_ID, actionIdB);
    expect(attemptB?.status).toBe('completed');
  });
});

describe('崩溃矩阵 2 变体 · attempt 已 settle、tool_result 未落库（同轮两条同 resultRef）', () => {
  it('终态重放按 raw 顺序逐条重建候选：条数=2、别名一致、不新增登记行（B1-b）', async () => {
    const { deps, callCount } = await setupLoop({
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: '答案 [[cite:src_1]]', limitations: ['恢复测试不声明完整覆盖'],
      } }]],
      bookResultsByQuery: {},
    });
    await createSession();

    const seededSession = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!seededSession) throw new Error('会话创建失败');
    const seededCtx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    await landTurn({
      ctx: seededCtx, session: seededSession, turnIndex: 0,
      fullToolCalls: [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }],
      workToolUseIds: new Set(['seed-begin']),
    });

    const turnIndex = 1;
    const callDup = { toolUseId: 'c-dup', tool: 'search_books', input: searchInput('qdup') };
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex, ordinal: 0, toolCalls: [callDup],
    });
    const actionId = actionIdFor(SESSION_ID, turnIndex, 'search_books', callDup.input, 1);
    await registryStore.insertAttempt({
      actionId, researchSessionId: SESSION_ID, turnIndex, tool: 'search_books',
      query: 'qdup', queryFingerprint: 'fp:qdup', targetRefs: ['book:b1'], status: 'running',
    });
    // 一次调用命中同一 chunk 两次：候选行只有一条（resultId 唯一），raw 里却是两条。
    const registered = await registryStore.registerCandidate({
      candidateRef: 'cand_dup', actionId, researchSessionId: SESSION_ID,
      sourceType: 'book', citable: true, resultId: 'res:book:b1:cd',
      snippet: 'snippet-cd', sourceFacts: {},
    });
    await registryStore.settleAttempt(
      SESSION_ID, actionId, 'completed', undefined, [bookHit('cd'), bookHit('cd')],
    );
    // tool_result 未落库——settle 与 transcript 之间的崩溃窗口。

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1);
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const replayed = transcript.find(e => e.kind === 'tool_result' && e.toolUseId === 'c-dup');
    if (!replayed || replayed.kind !== 'tool_result') throw new Error('重放的 tool_result 未落库');
    const alias = aliasFor(registered.aliasOrdinal);
    const aliasLines = replayed.content.split('\n').filter(line => line.startsWith(`- ${alias} `));
    expect(aliasLines).toHaveLength(2); // 逐条镜像 raw，不去重
    expect(await registryStore.candidatesByAction(SESSION_ID, actionId)).toHaveLength(1); // 不新增登记行
  });
});

describe('崩溃矩阵 3 · 整轮 settled、下一轮模型调用前', () => {
  it('恢复后直接进入下一轮模型调用，已完成轮次的事件/attempt 不重发不重复', async () => {
    const { deps, callCount, events } = await setupLoop({
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: 'x', limitations: ['未找到可支持完整回答的证据'],
      } }]],
    });
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }],
      workToolUseIds: new Set(['seed-begin']),
    });
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 1, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: searchInput('q2') }],
    });
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'tool_result', turnIndex: 1, ordinal: 1, toolUseId: 'tu-2', content: 'status: empty',
    });

    events.length = 0;
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted' });
    expect(callCount()).toBe(1); // 只补第 2 轮那一次模型调用，不重放第 1 轮
    expect(events.some(e => e.type === 'research_tool_started')).toBe(false); // 已完成轮次不重发事件
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.filter(e => e.turnIndex === 1)).toHaveLength(2); // assistant+tool_result 各一条，没有重复
  });
});

describe('崩溃矩阵 4 · 模型调用 operation completed、assistant transcript 落库前', () => {
  it('重放命中已完成 operation，不再调模型；transcript 只落一次', async () => {
    const { deps, repository, callCount } = await setupLoop({ scripts: [] });
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }],
      workToolUseIds: new Set(['seed-begin']),
    });

    // operation 已 claim+complete（模型真的返回了 submit_answer），但崩溃发生在
    // runIdempotentOperation 返回之后、landTurn 落 transcript 之前。
    const now = new Date().toISOString();
    const opId = `researcher:${SESSION_ID}:1`;
    await repository.claimOperation({
      schemaVersion: 1, operationId: opId, idempotencyKey: opId, taskId: TASK_ID,
      runId: `run-${TASK_ID}`, phase: 'research', status: 'running', attempt: 0, updatedAt: now,
    }, true);
    await repository.completeOperation(opId, {
      toolCalls: [{ toolUseId: 'tu-submit', tool: 'submit_answer', input: {
        coverage: 'partial', answerDraft: 'cached', limitations: ['未找到可支持完整回答的证据'],
      } }],
    }, now);

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', answerDraft: 'cached' });
    expect(callCount()).toBe(0); // 幂等重放：不调模型
    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    expect(transcript.filter(e => e.kind === 'assistant' && e.turnIndex === 1)).toHaveLength(1);
  });
});

describe('崩溃矩阵 5 · 证据已并入 revision、Gate 尚未执行（方案 §3.12 故障矩阵第 9 行）', () => {
  /**
   * Gate 前置条件：问题 + 唯一可判的目标资料语言（deriveSufficiencyCheckpoint 缺一即跳过）。
   * 这里直接把 resourceLanguages 冻进契约——生产路径由 run() 创建会话时回填，恢复路径只读它。
   */
  const GATE_CONTRACT: TaskContract = {
    ...MIN_CONTRACT,
    resolvedQuestion: 'How does cortisol affect body weight?',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    resourceLanguages: { b1: 'en' },
  };
  const SUFFICIENT: SufficiencyGateResult = {
    verdict: 'sufficient',
    decisionReason: '候选已完整回答问题。',
    dimensions: [{
      id: SEED_GAP_ID, status: 'supported', supportingAliases: ['src_1'], analysis: '完整。',
    }],
    nextAcquisitions: [],
  };

  it('恢复后该 Gate operation 只执行/读取一次，且不被 guard 抢先收口', async () => {
    const judge = vi.fn(async () => SUFFICIENT);
    // guard 从第一次检索之后就要求强制收口：未评估的 revision 必须让它让位（§3.1 优先级 3）。
    const guard: LoopGuard = {
      check: ({ budget }) => (budget.spentSearchCalls >= 1
        ? { forceClosure: { dimension: 'max_search_calls' } }
        : 'continue'),
    };
    const { deps, events, repository } = await setupLoop({
      guard,
      sufficiencyGate: { judge },
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'complete',
        answerDraft: '答案 [[cite:src_1]]',
        assessment: {
          answerDimensions: [{
            ...SEED_ASSESSMENT.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'],
          }],
          verdict: 'sufficient_complete',
        },
      } }]],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await conversationStore.createConversation({ id: CONVERSATION_ID }).catch(() => undefined);
    await registryStore.createResearchSessionV2({
      researchSessionId: SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      contract: GATE_CONTRACT,
      budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    // 本文件的公共夹具不接 knownAliasOrdinals（其余用例不提交 assessment，用不上）；判足收口
    // 要求 submit_answer 的 assessment 引用真实别名，这里按生产装配补上。
    deps.registry.knownAliasOrdinals = registryStore.knownAliasOrdinals;
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };

    // 崩溃点：Turn 0 完整落地（候选已并入登记簿 = revision 已形成），但 Gate operation
    // 还没有任何一行——进程死在「证据并入」与「评估」之间。
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [
        { toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } },
        { toolUseId: 'seed-1', tool: 'search_books', input: searchInput('q1') },
      ],
      workToolUseIds: new Set(['seed-begin', 'seed-1']),
    });
    expect(await registryStore.citableCandidatesForSession(SESSION_ID)).toHaveLength(1);

    // 第一次恢复：Gate 真跑一次，随后在 Researcher 轮再次崩溃（claimOperation 直接爆）。
    const claimOperation = repository.claimOperation.bind(repository);
    repository.claimOperation = async (operation, recover) => {
      if (operation.operationId.startsWith('researcher:')) {
        throw new Error('simulated crash after sufficiency gate operation completed');
      }
      return claimOperation(operation, recover);
    };
    const svc = createResearcherLoopService(deps);
    await expect(svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal }))
      .rejects.toThrow('simulated crash');
    expect(judge).toHaveBeenCalledTimes(1);

    // 第二次恢复：同一 revision 命中已完成 operation，判官不再被调用（§3.9 优先读已完成 operation）。
    repository.claimOperation = claimOperation;
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(judge).toHaveBeenCalledTimes(1);
    // guard 一直在要求收口，但未评估的 revision 让它让位：判足后走正常提交路径，不是强制收口
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    expect(events.some(e => e.type === 'research_forced_closure')).toBe(false);
    const persisted = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(persisted?.terminationReason ?? '').not.toContain('forced_closure:');
  });

  /**
   * WP-9 契约升级的恢复兼容：升级前落库的 Gate operation 输出带的是旧字段 `nextQueries`。
   * 恢复时 validate（assertSufficiencyGateOperationOutput → 新契约的形状校验）会拒绝它，
   * 异常被 assessEvidence 的既有 fail-open 兜住：研究不阻断、不重问判官，本轮回到 Researcher
   * 自主取证。这条边不需要写兼容读取代码，但必须被钉住——静默读进新路由才是危险的。
   */
  it('旧契约（nextQueries）的已完成 Gate operation：恢复时不炸、不重问判官，fail-open 回 Researcher', async () => {
    const judge = vi.fn(async () => SUFFICIENT);
    const { deps, repository } = await setupLoop({
      sufficiencyGate: { judge },
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: '答案 [[cite:src_1]]', limitations: ['旧契约 operation 恢复用例'],
      } }]],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await conversationStore.createConversation({ id: CONVERSATION_ID }).catch(() => undefined);
    await registryStore.createResearchSessionV2({
      researchSessionId: SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      contract: GATE_CONTRACT,
      budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [
        { toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } },
        { toolUseId: 'seed-1', tool: 'search_books', input: searchInput('q1') },
      ],
      workToolUseIds: new Set(['seed-begin', 'seed-1']),
    });

    // 升级前那一次判定的落库形态：checkpoint.input 没有 expandablePageAliases，result 带 nextQueries。
    const taskContractHash = taskContractHashOf(session.contract);
    const revision = latestEvidenceRevision({
      researchSessionId: SESSION_ID,
      taskContractHash,
      candidates: await registryStore.citableCandidatesForSession(SESSION_ID),
      turnByAlias: await registryStore.candidateAcquisitionTurns(SESSION_ID),
    });
    if (!revision) throw new Error('登记簿应已形成 revision');
    const opId = `sufficiency_gate:${SESSION_ID}:${revision.id}:${taskContractHash}`;
    const now = new Date().toISOString();
    await repository.claimOperation({
      schemaVersion: 1, operationId: opId, idempotencyKey: opId, taskId: TASK_ID,
      runId: `run-${TASK_ID}`, phase: 'research', status: 'running', attempt: 0, updatedAt: now,
    }, true);
    await repository.completeOperation(opId, {
      kind: 'judged',
      checkpoint: {
        evidenceRevisionId: revision.id,
        input: {
          question: GATE_CONTRACT.resolvedQuestion,
          currentQuery: 'q1',
          resourceLanguage: 'en',
          checklist: [{ id: SEED_GAP_ID, label: '回答所需的核心证据', necessity: 'required' }],
          candidates: revision.candidates,
          evidenceRevisionId: revision.id,
          taskContractHash,
        },
        openRequiredGapIds: [SEED_GAP_ID],
        canonicalProgress: { answerDimensions: SEED_ASSESSMENT.answerDimensions },
        currentQueriesByGap: { [SEED_GAP_ID]: 'q1' },
        searchTemplatesByGap: {},
      },
      result: {
        verdict: 'insufficient',
        decisionReason: '仍缺核心证据。',
        dimensions: [{ id: SEED_GAP_ID, status: 'missing', supportingAliases: [], analysis: '未覆盖。' }],
        nextQueries: [{ gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en', rationale: '补查。' }],
      },
    }, now);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const outcome = await createResearcherLoopService(deps)
      .resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    // 命中的是已完成 operation，判官不会被重问；旧形状被形状校验拒掉，走既有降级分支。
    expect(judge).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      '[agentV2] Evidence Sufficiency Gate 降级：',
      expect.objectContaining({ message: expect.stringContaining('nextAcquisitions 必须是数组') }),
    );
    warn.mockRestore();
  });
});

describe('崩溃矩阵 10 · Gate 已判定、合成 action 尚未执行（方案 §3.12 故障矩阵第 10 行）', () => {
  /** 与矩阵 9 同一份 Gate 前置条件（问题 + 唯一可判的目标资料语言） */
  const GATE_CONTRACT: TaskContract = {
    ...MIN_CONTRACT,
    resolvedQuestion: 'How does cortisol affect body weight?',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    resourceLanguages: { b1: 'en' },
  };
  /** 不足判定 + 一条可被搜索快速路径唯一映射的 search intent（同 gap 有检索模板） */
  const INSUFFICIENT: SufficiencyGateResult = {
    verdict: 'insufficient',
    decisionReason: '仍缺机制链条。',
    dimensions: [{ id: SEED_GAP_ID, status: 'missing', supportingAliases: [], analysis: '未覆盖。' }],
    nextAcquisitions: [{
      kind: 'search', gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en', rationale: '补查机制。',
    }],
  };

  it('恢复后不重问判官，且执行的是同一个未消费 action；该 action 有结果后不再重放', async () => {
    const judge = vi.fn(async () => INSUFFICIENT);
    const { deps } = await setupLoop({
      sufficiencyGate: { judge },
      // 合成动作 q2 零命中 → 不形成新 revision → 下一轮仍复用同一份 assessment，
      // 「已消费动作不得重放」就在这一轮被检验。
      scripts: [[{ id: 'tu-submit', name: 'submit_answer', args: {
        coverage: 'partial', answerDraft: '答案 [[cite:src_1]]', limitations: ['补查未取得新证据'],
      } }]],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await conversationStore.createConversation({ id: CONVERSATION_ID }).catch(() => undefined);
    await registryStore.createResearchSessionV2({
      researchSessionId: SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      contract: GATE_CONTRACT,
      budgetLimits: { searchCalls: 10, pageReads: 5 },
    });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    deps.registry.knownAliasOrdinals = registryStore.knownAliasOrdinals;
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };

    // Turn 0 完整落地：候选进登记簿（revision 形成），同时给 gap d1 留下检索模板
    // （searchTemplatesByGap 从 assistant 记录里的 gapId+query+targetRefs 派生）。
    const seedInput = { ...searchInput('q1'), targetRefs: ['book:b1'] };
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [
        { toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } },
        { toolUseId: 'seed-1', tool: 'search_books', input: seedInput },
      ],
      workToolUseIds: new Set(['seed-begin', 'seed-1']),
    });

    // 崩溃点：Gate operation 已完成，合成动作的 assistant 行还没落库——把 turn 1 的
    // upsertTranscriptEntry 打爆，进程死在「判官已出结论」与「动作已发出」之间。
    const upsert = transcriptStore.upsertTranscriptEntry;
    deps.transcript.upsertTranscriptEntry = async (sessionId, entry) => {
      if (entry.turnIndex === 1) throw new Error('simulated crash before acquisition action landed');
      return upsert(sessionId, entry);
    };
    const svc = createResearcherLoopService(deps);
    await expect(svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal }))
      .rejects.toThrow('simulated crash');
    expect(judge).toHaveBeenCalledTimes(1);
    const searchCallsBeforeRecovery = await registryStore.deriveBudgetState(SESSION_ID);
    expect(searchCallsBeforeRecovery.spentSearchCalls).toBe(1); // 合成动作确实一次都没执行

    deps.transcript.upsertTranscriptEntry = upsert;
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    // 同一 revision 命中已完成 operation：判官全程只被问过一次
    expect(judge).toHaveBeenCalledTimes(1);

    const transcript = await transcriptStore.loadTranscript(SESSION_ID);
    const synthesized = transcript
      .filter((entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> => entry.kind === 'assistant')
      .flatMap(entry => entry.toolCalls)
      .filter(call => call.acquisition?.origin === 'gate_policy');
    // 恢复执行的是同一个 action：既没有被跳过，也没有被重新生成成第二条
    expect(synthesized).toHaveLength(1);
    expect(synthesized[0]).toMatchObject({
      tool: 'search_books',
      input: { gapId: SEED_GAP_ID, query: 'q2', queryLanguage: 'en', targetRefs: ['book:b1'] },
      acquisition: {
        origin: 'gate_policy',
        gapId: SEED_GAP_ID,
        actionKey: acquisitionActionKey('search_books', synthesized[0].input),
      },
    });
    // 该 action 已落结果 → 后续轮次不再重放它（否则同一条 q2 会一轮一轮重发），
    // 检索预算只多消耗了这一次。
    const budget = await registryStore.deriveBudgetState(SESSION_ID);
    expect(budget.spentSearchCalls).toBe(2);
    const q2Attempts = transcript.filter(entry => entry.kind === 'tool_result'
      && entry.toolUseId === synthesized[0].toolUseId);
    expect(q2Attempts).toHaveLength(1);
  });
});

// ═══════════════ P0-4a：closureReason + submissionOrigin 持久化前置崩溃恢复 ═══════════════
//
// BEV-368 §8.5「持久化与恢复是改 Gate 前的硬前提」：两个字段必须在提交进入 answer_pending
// 前完成持久化，恢复路径直接读取，不扫描 transcript 猜测。以下四个用例只断言持久化事实本身，
// 不触碰 Gate/Compose/Repair 的任何判定（P0-4b 的范围）。

describe('崩溃矩阵 · systemForcedSubmit 落 answer_pending 后崩溃，恢复读到 submissionOrigin=system_fallback', () => {
  it('resume() 后持久化会话的 submissionOrigin 为 system_fallback', async () => {
    const { deps } = await setupLoop();
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };

    // 系统代提交：landSubmitAnswer 落地时应把 submission_origin 原子写为 system_fallback。
    const land = await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [{
        toolUseId: SYSTEM_FORCED_SUBMIT_TOOL_USE_ID, tool: 'submit_answer',
        input: { coverage: 'partial', answerDraft: '系统代提交答案', limitations: ['系统代提交，未经模型综合'] },
      }],
      workToolUseIds: new Set([SYSTEM_FORCED_SUBMIT_TOOL_USE_ID]),
    });
    expect(land.kind).toBe('answer_submitted');

    // 崩溃点之后的恢复：resume() 走 outcomeForAnswerPending，会话直接从持久化列读取。
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });

    const recovered = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(recovered?.status).toBe('answer_pending');
    expect(recovered?.submissionOrigin).toBe('system_fallback');
  });
});

describe('崩溃矩阵 · 模型正常 submit_answer 后崩溃，恢复读到 submissionOrigin=researcher', () => {
  it('resume() 后持久化会话的 submissionOrigin 为 researcher', async () => {
    const { deps } = await setupLoop();
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };

    const land = await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [{
        toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT },
      }, {
        toolUseId: 'tu-model-submit', tool: 'submit_answer',
        input: { coverage: 'partial', answerDraft: '模型正常提交答案', limitations: ['测试正常模型提交来源'] },
      }],
      workToolUseIds: new Set(['seed-begin', 'tu-model-submit']),
    });
    expect(land.kind).toBe('answer_submitted');

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });
    expect(outcome).toMatchObject({ kind: 'answer_submitted' });

    const recovered = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(recovered?.status).toBe('answer_pending');
    expect(recovered?.submissionOrigin).toBe('legacy_researcher');
  });
});

describe('崩溃矩阵 · forced closure 触发后崩溃，closure_reason 已落库', () => {
  it('markForcedClosure 按 guard 维度原子写入 closure_reason，termination_reason 前缀不变', async () => {
    await setupLoop(); // 建父行 conversation，createSession 的 FK 依赖
    await createSession();

    await registryStore.markForcedClosure(SESSION_ID, 'max_turns');

    const recovered = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(recovered?.status).toBe('active'); // forced 轮 session 仍 active，语义不变
    expect(recovered?.terminationReason).toBe('forced_closure:max_turns'); // 既有前缀读取方不受影响
    expect(recovered?.closureReason).toBe('turn_limit'); // 新增正交事实
  });

  it.each([
    ['protocol_repair_exhausted', 'protocol_repair_exhausted'],
    ['duplicate_query_loop', 'duplicate_query_loop'],
  ] as const)('%s 映射可持久化并恢复', async (dimension, expected) => {
    await setupLoop();
    await createSession();
    await registryStore.markForcedClosure(SESSION_ID, dimension);
    const recovered = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(recovered?.closureReason).toBe(expected);
    expect(recovered?.terminationReason).toBe(`forced_closure:${dimension}`);
  });
});

describe('崩溃矩阵 · 老会话（closure_reason/submission_origin 两列 NULL）恢复不炸', () => {
  it('两列从未写入时读出 undefined，resume() 正常返回 answer_submitted', async () => {
    const { deps } = await setupLoop(); // 建父行 conversation，createSession 的 FK 依赖
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');

    // 模拟迁移前遗留的写入路径：直接置 answer_pending，绕开 markAnswerPending，
    // 复现「两列新增前创建的会话」的持久化形态（两列恒 NULL）。
    await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
      kind: 'assistant', turnIndex: 0, ordinal: 0,
      toolCalls: [{ toolUseId: 'tu-legacy-submit', tool: 'submit_answer', input: { coverage: 'complete', answerDraft: '老会话答案' } }],
    });
    await registryStore.setSessionStatusV2(SESSION_ID, 'answer_pending');

    const beforeResume = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(beforeResume?.closureReason).toBeUndefined();
    expect(beforeResume?.submissionOrigin).toBeUndefined();

    const svc = createResearcherLoopService(deps);
    const outcome = await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });
    expect(outcome).toMatchObject({ kind: 'answer_submitted', answerDraft: '老会话答案' });

    const recovered = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(recovered?.closureReason).toBeUndefined();
    expect(recovered?.submissionOrigin).toBeUndefined();
  });
});

describe('崩溃矩阵 8 · 取消处理中崩溃（abort 已发、session 未置 cancelled）', () => {
  it('恢复后走 cancel() 收敛 cancelled，不触发任何模型调用（不重启研究）', async () => {
    const { deps, callCount } = await setupLoop({
      scripts: [[{ id: 'tu-2', name: 'search_books', args: { query: 'q1' } }]],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createSession();
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    if (!session) throw new Error('会话创建失败');
    const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
    await landTurn({
      ctx, session, turnIndex: 0,
      fullToolCalls: [{ toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } }],
      workToolUseIds: new Set(['seed-begin']),
    });

    // 崩溃模拟：abort 已经发出（signal.aborted=true），但 setSessionStatusV2('cancelled')
    // 的落库还没提交——用一个会抛错的 registry.setSessionStatusV2 模拟"写到一半进程死掉"，
    // 断言写后 session 仍是 active（未真正终止）。
    const crashingDeps: ResearcherLoopDeps = {
      ...deps,
      registry: {
        ...deps.registry,
        setSessionStatusV2: async (id, status) => {
          if (status === 'cancelled') throw new Error('模拟进程崩溃：状态未落库');
          return deps.registry.setSessionStatusV2(id, status);
        },
      },
    };
    const crashingSvc = createResearcherLoopService(crashingDeps);
    const controller = new AbortController();
    controller.abort();
    await expect(crashingSvc.resume({ researchSessionId: SESSION_ID, signal: controller.signal }))
      .rejects.toThrow('模拟进程崩溃');
    const midCrash = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(midCrash?.status).toBe('active'); // 崩溃点确认：abort 已发，但 session 未置 cancelled

    // 恢复层的正确选择：调用 cancel()（不是 resume()）收敛终态，不重启研究——
    // 全程不应有任何模型调用发生。
    const freshSvc = createResearcherLoopService(deps);
    await freshSvc.cancel(SESSION_ID);
    const after = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(after?.status).toBe('cancelled');
    expect(callCount()).toBe(0);
  });
});

// ═══════════════════ 点 5-7：终端作答闸门（workflowMachine + researcherLoop 桩） ═══════════════

const TASK2_ID = 'task-crash-2';
const CONVERSATION2_ID = 'conversation-crash-2';
const RESEARCH_SESSION2_ID = `research:${TASK2_ID}`;

const CONTRACT2: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: '作者为什么反对经验主义？',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};

function bookCandidate(ordinal: number): Omit<SearchCandidateRecord, 'aliasOrdinal'> {
  return {
    candidateRef: `cand_book_${ordinal}`,
    actionId: `action-${ordinal}`,
    researchSessionId: RESEARCH_SESSION2_ID,
    sourceType: 'book',
    citable: true,
    // BEV-378 P0：引文验真有最小长度闸，候选正文要够长
    snippet: `snippet-${ordinal}·这是候选材料的正文片段，用于逐字引文验真`,
    sourceFacts: { bookRef: 'book:b1', bookTitle: '活着', cfiStart: 'epubcfi(/6/4)' },
  };
}

function makeLoopStub(outcome: ResearcherLoopOutcome): ResearcherLoopService {
  let seeded = false;
  async function seed() {
    if (seeded) return;
    seeded = true;
    await conversationStore.createConversation({ id: CONVERSATION2_ID });
    await registryStore.createResearchSessionV2({
      researchSessionId: RESEARCH_SESSION2_ID, taskId: TASK2_ID, conversationId: CONVERSATION2_ID,
      contract: CONTRACT2, budgetLimits: { searchCalls: 8, pageReads: 4 },
    });
    const candidate = bookCandidate(1);
    await registryStore.insertAttempt({
      actionId: candidate.actionId, researchSessionId: RESEARCH_SESSION2_ID, turnIndex: 0,
      tool: 'search_books', query: 'q', queryFingerprint: 'fp:action-1', targetRefs: [], status: 'completed',
    });
    await registryStore.registerCandidate(candidate);
    if (outcome.kind === 'answer_submitted') {
      // P0-4b（BEV-368 §8.5）：真实 landSubmitAnswer 原子写入 submission_origin——本文件全部
      // outcome 都在模拟模型正常 submit_answer（非系统代提交），落 legacy_researcher（列字面量仍是 'researcher'）与生产语义
      // 一致；否则 submissionOrigin 缺省会被 answerActorsV2.ts 保守兜底为 system_fallback，
      // 让 Risk Gate 的 noRejectedNoForced 误判为 forced，把本该 low_risk 的用例错路由到
      // needs_review。
      await registryStore.markAnswerPending(RESEARCH_SESSION2_ID, 'legacy_researcher');
    }
  }
  return {
    async run() { await seed(); return outcome; },
    async resume() { await seed(); return outcome; },
    async cancel() { await registryStore.setSessionStatusV2(RESEARCH_SESSION2_ID, 'cancelled'); },
    async findSession() { return seeded ? { researchSessionId: RESEARCH_SESSION2_ID } : null; },
  };
}

function notImplementedAnswerV2(): AnswerServiceV2 {
  return {
    review: () => { throw new Error('unexpected call: review'); },
    repair: () => { throw new Error('unexpected call: repair'); },
  };
}

async function seedTaskAndProbe(repo: InMemoryAgentRepository) {
  await repo.saveTask(frozenTask(TASK2_ID));
  await repo.claimOperation({
    schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: operationId(TASK2_ID, 'probe', 0),
    idempotencyKey: operationId(TASK2_ID, 'probe', 0), taskId: TASK2_ID, runId: `run-${TASK2_ID}`,
    phase: 'probe', status: 'running', attempt: 0, updatedAt: 'now',
  }, false);
  await repo.completeOperation(operationId(TASK2_ID, 'probe', 0), {
    schemaVersion: AGENT_V2_SCHEMA_VERSION, kind: 'investigate',
    resolvedQuestion: CONTRACT2.resolvedQuestion, resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'none' },
  }, 'now');
}

function buildServices(repo: InMemoryAgentRepository, researcherLoop: ResearcherLoopService, answerV2: AnswerServiceV2): AgentWorkflowServices {
  return {
    probe: { probe: () => { throw new Error('unexpected call: probe'); } },
    answer: {
      answerDirect: () => { throw new Error('unexpected call: answerDirect'); },
      finalize: () => { throw new Error('unexpected call: finalize(v1)'); },
    },
    repository: repo,
    eventSink: { emit: () => {} },
    now: () => 'now',
    researcherLoop,
    answerV2,
  };
}

async function runFromRecovery(
  services: AgentWorkflowServices,
  recovery: { state: string; probeAttempt: number; repairCount: number; coverage?: 'complete' | 'partial'; outputRef?: string },
  targetValues: string[],
) {
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: { taskId: TASK2_ID, recovery: recovery as never, recover: true },
  });
  actor.start();
  return waitFor(actor, s => targetValues.includes(s.value as string), { timeout: 2000 });
}

const answerSubmittedOutcome: ResearcherLoopOutcome = {
  kind: 'answer_submitted', coverage: 'complete', answerDraft: '这是回答 [[cite:src_1]]。',
  // BEV-378 P0：bookCandidate(1) 的 sourceFacts 不带 text，验真语料回落 snippet
  citationQuotes: [{ alias: 'src_1', quote: 'snippet-1·这是候选材料的正文片段，用于逐字引文验真' }],
  researchSessionId: RESEARCH_SESSION2_ID,
};

describe('崩溃矩阵 5 · submit_answer 已持久化、晋升未完成', () => {
  it('恢复进 validating_answer；晋升幂等——重复恢复不产生重复 Evidence', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: operationId(TASK2_ID, 'research', 0),
      idempotencyKey: operationId(TASK2_ID, 'research', 0), taskId: TASK2_ID, runId: `run-${TASK2_ID}`,
      phase: 'research', status: 'running', attempt: 0, updatedAt: 'now',
    }, false);
    await repo.completeOperation(operationId(TASK2_ID, 'research', 0), answerSubmittedOutcome, 'now');
    const loop = makeLoopStub(answerSubmittedOutcome);
    await loop.resume({ researchSessionId: RESEARCH_SESSION2_ID, signal: new AbortController().signal }); // 补种候选（同 makeLoopStub 的 seed）

    const services = buildServices(repo, loop, notImplementedAnswerV2());
    const first = await runFromRecovery(
      services, { state: 'validating_answer', probeAttempt: 0, repairCount: 0 }, ['completed', 'blocked', 'failed'],
    );
    expect(first.value).toBe('completed');
    const evidenceAfterFirst = await registryStore.evidenceForSession(RESEARCH_SESSION2_ID);
    expect(evidenceAfterFirst).toHaveLength(1);

    // 模拟恢复：新 actor 从同一断点重进——gate/review/finalize 全部命中已完成 operation，
    // 不重新执行 execute()，晋升不重复。
    const secondServices = buildServices(repo, loop, notImplementedAnswerV2());
    const second = await runFromRecovery(
      secondServices, { state: 'validating_answer', probeAttempt: 0, repairCount: 0 }, ['completed', 'blocked', 'failed'],
    );
    expect(second.value).toBe('completed');
    const evidenceAfterSecond = await registryStore.evidenceForSession(RESEARCH_SESSION2_ID);
    expect(evidenceAfterSecond).toHaveLength(1); // 不重复晋升
  });
});

describe('崩溃矩阵 6 · Evidence 已晋升、finalize 未完成', () => {
  it('恢复进 finalizing_answer，finalize 完成后交付且只交付一次', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: operationId(TASK2_ID, 'research', 0),
      idempotencyKey: operationId(TASK2_ID, 'research', 0), taskId: TASK2_ID, runId: `run-${TASK2_ID}`,
      phase: 'research', status: 'running', attempt: 0, updatedAt: 'now',
    }, false);
    await repo.completeOperation(operationId(TASK2_ID, 'research', 0), answerSubmittedOutcome, 'now');
    const loop = makeLoopStub(answerSubmittedOutcome);
    await loop.resume({ researchSessionId: RESEARCH_SESSION2_ID, signal: new AbortController().signal });

    let completedEvents = 0;
    const services: AgentWorkflowServices = {
      ...buildServices(repo, loop, notImplementedAnswerV2()),
      eventSink: { emit: e => { if (e.type === 'task_completed') completedEvents += 1; } },
    };
    // gate 已完成（low_risk）→ finalize 未完成：直接从 finalizing_answer 起
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: operationId(TASK2_ID, 'answer_gate', 0),
      idempotencyKey: operationId(TASK2_ID, 'answer_gate', 0), taskId: TASK2_ID, runId: `run-${TASK2_ID}`,
      phase: 'answer', status: 'running', attempt: 0, updatedAt: 'now',
    }, false);
    await repo.completeOperation(operationId(TASK2_ID, 'answer_gate', 0), {
      verdict: 'low_risk',
      promotion: { ok: true, citations: [{ alias: 'src_1', candidateRef: 'cand_book_1', evidenceId: 'ev2_1' }], issues: [] },
    }, 'now');

    const snapshot = await runFromRecovery(
      services, { state: 'finalizing_answer', probeAttempt: 0, repairCount: 0 }, ['completed', 'blocked', 'failed'],
    );
    expect(snapshot.value).toBe('completed');
    expect(completedEvents).toBe(1); // 最终消息只发一次

    const terminal = await repo.loadTerminalState(TASK2_ID);
    expect(terminal?.kind).toBe('completed');
  });
});

describe('崩溃矩阵 7 · finalize operation completed、terminal 未提交', () => {
  it('恢复直接 completing，不重复渲染发布——finalize 结果原样复用', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: operationId(TASK2_ID, 'research', 0),
      idempotencyKey: operationId(TASK2_ID, 'research', 0), taskId: TASK2_ID, runId: `run-${TASK2_ID}`,
      phase: 'research', status: 'running', attempt: 0, updatedAt: 'now',
    }, false);
    await repo.completeOperation(operationId(TASK2_ID, 'research', 0), answerSubmittedOutcome, 'now');
    const loop = makeLoopStub(answerSubmittedOutcome);
    await loop.resume({ researchSessionId: RESEARCH_SESSION2_ID, signal: new AbortController().signal });

    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: operationId(TASK2_ID, 'answer_gate', 0),
      idempotencyKey: operationId(TASK2_ID, 'answer_gate', 0), taskId: TASK2_ID, runId: `run-${TASK2_ID}`,
      phase: 'answer', status: 'running', attempt: 0, updatedAt: 'now',
    }, false);
    await repo.completeOperation(operationId(TASK2_ID, 'answer_gate', 0), {
      verdict: 'low_risk',
      promotion: { ok: true, citations: [{ alias: 'src_1', candidateRef: 'cand_book_1', evidenceId: 'ev2_1' }], issues: [] },
    }, 'now');
    const finalizeId = operationId(TASK2_ID, 'finalize', 0);
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, operationId: finalizeId, idempotencyKey: finalizeId,
      taskId: TASK2_ID, runId: `run-${TASK2_ID}`, phase: 'answer', status: 'running', attempt: 0, updatedAt: 'now',
    }, false);
    const finalResult = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION, body: '最终回答', evidence: [], coverage: 'complete' as const,
    };
    await repo.completeOperation(finalizeId, finalResult, 'now');

    let completedEvents = 0;
    const services: AgentWorkflowServices = {
      ...buildServices(repo, loop, notImplementedAnswerV2()),
      eventSink: { emit: e => { if (e.type === 'task_completed') completedEvents += 1; } },
    };
    const snapshot = await runFromRecovery(
      services,
      { state: 'completing', probeAttempt: 0, repairCount: 0, coverage: 'complete', outputRef: finalizeId },
      ['completed', 'blocked', 'failed'],
    );
    expect(snapshot.value).toBe('completed');
    expect(completedEvents).toBe(1);

    const finalizeOp = await repo.loadOperation(finalizeId);
    expect(finalizeOp?.result).toEqual(finalResult); // finalize 结果没有被重新渲染/覆盖
    const terminal = await repo.loadTerminalState(TASK2_ID);
    expect(terminal?.outputRef).toBe(finalizeId);
  });
});
