/**
 * researchPhaseTrace.test.ts — Trace v2 相位事件（方案 §3.10，阶段 1 WP-7b）
 *
 * 只验证观测面：`research_agent_phase_started` 的发射序列、恢复/缓存路径的判重，以及
 * 历史 `research_turn_started` 语义不受影响。研究环的决策行为由 loopDriver.test.ts /
 * loopPhases.test.ts 覆盖，这里一个字都不重复证明。
 *
 * 夹具沿用 loopDriver.test.ts 的手法（node:sqlite 真迁移 + 真持久层 + scripted 模型桩），
 * 但只留本文件需要的最小面，不复制整套场景夹具。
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
  TRACE_SCHEMA_VERSION_V2,
  type AgentRuntimeEvent,
  type EvidenceAssessment,
  type NormalizedSearchResult,
  type ProbeDecision,
  type ResearchAgentTracePhase,
} from '../protocol';
import type { AgentEventSink } from '../services';
import type { ToolExecutorDeps } from '../research/toolExecutor';
import type { LoopGuard, ResearcherLoopDeps } from '../research/loopDriver';
import { createResearcherLoopService, neverStopGuard } from '../research/loopDriver';
import type { SufficiencyGateService } from '../research/sufficiencyGate';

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

const TASK_ID = 'task-1';
const CONVERSATION_ID = 'conv-1';
const SESSION_ID = `research:${TASK_ID}`;
const GAP_ID = 'd1';

const SEED_ASSESSMENT = {
  answerDimensions: [
    { id: GAP_ID, label: '回答所需的核心证据', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
} satisfies EvidenceAssessment;

function investigateDecision(
  initialSearchCalls?: Array<{ toolUseId: string; tool: 'search_books'; input: Record<string, unknown> }>,
): Extract<ProbeDecision, { kind: 'investigate' }> {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: '作者为什么反对经验主义？',
    // 方案 4c：首搜只认 initialQuery（不再回退 resolvedQuestion 原文）。缺了它这些用例会
    // 掉进 §3.6 末段兜底（fallbackBootstrapSearchCalls，toolUseId=tu-fallback-bootstrap-*），
    // 相位序列随之改变——那是 legacy 会话的降级路径，不是本组用例要测的正常循环。
    initialQuery: '作者为什么反对经验主义？',
    queryLanguage: 'zh',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    sourceConstraint: { mode: 'none' },
    evidenceGoal: 'relevance',
    initialAssessment: SEED_ASSESSMENT,
    ...(initialSearchCalls
      ? {
          initialSearchCalls: initialSearchCalls.map(call => ({
            ...call,
            input: { gapId: GAP_ID, assessment: SEED_ASSESSMENT, ...call.input },
          })),
        }
      : {}),
  };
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
      text: `原文-${id}：这是书内候选材料的整段正文，用于逐字引文验真`,
      cfiStart: `epubcfi(/6/4!/${id})`,
    },
  };
}

interface SetupOptions {
  guard?: LoopGuard;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  sufficiencyGate?: SufficiencyGateService;
  /** deriveSufficiencyCheckpoint 要求 contract 有唯一目标书语言，接 Gate 的用例必须给 */
  resourceLanguage?: 'zh' | 'en';
  /** 崩溃注入：写这一轮的 assistant 记录时抛错（模拟落库前进程死掉），可由用例事后关闭 */
  crashOnAssistantTurn?: number;
}

async function setup(opts: SetupOptions = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));
  if (opts.resourceLanguage) repository.seedBookLanguage('b1', opts.resourceLanguage);

  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };
  const crash: { onAssistantTurn?: number } = { onAssistantTurn: opts.crashOnAssistantTurn };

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
      knownAliasOrdinals: registryStore.knownAliasOrdinals,
    },
    resolveResources: async () => [
      { ref: 'book:b1', label: '《活着》', kind: 'book' as const, availability: 'available' as const },
    ],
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
      upsertTranscriptEntry: async (sessionId, entry) => {
        if (entry.kind === 'assistant' && entry.turnIndex === crash.onAssistantTurn) {
          throw new Error('simulated process crash before assistant persistence');
        }
        return transcriptStore.upsertTranscriptEntry(sessionId, entry);
      },
      loadTranscript: transcriptStore.loadTranscript,
    },
    toolExecutor,
    ...(opts.sufficiencyGate ? { sufficiencyGate: opts.sufficiencyGate } : {}),
    eventSink,
    guard: opts.guard ?? neverStopGuard,
    now: () => new Date().toISOString(),
  };

  return { deps, events, crash };
}

type PhaseEvent = Extract<AgentRuntimeEvent, { type: 'research_agent_phase_started' }>;

function phaseEvents(events: AgentRuntimeEvent[]): PhaseEvent[] {
  return events.filter((e): e is PhaseEvent => e.type === 'research_agent_phase_started');
}

function phases(events: AgentRuntimeEvent[]): ResearchAgentTracePhase[] {
  return phaseEvents(events).map(e => e.phase);
}

/** 冻结契约的已消解问题——Runtime 合成首搜时直接拿它当 query（见 loopDriver.bootstrapSearchCalls） */
const BOOTSTRAP_QUERY = '作者为什么反对经验主义？';

const SUFFICIENT = {
  verdict: 'sufficient' as const,
  decisionReason: '现有证据已完整覆盖。',
  dimensions: [{
    id: GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '核心事实完整。',
  }],
  nextQueries: [],
};

function insufficient(nextQuery: string) {
  return {
    verdict: 'insufficient' as const,
    decisionReason: '还缺直接支持的正文。',
    dimensions: [{
      id: GAP_ID, status: 'missing' as const, supportingAliases: [], analysis: '候选只是背景。',
    }],
    nextQueries: [{
      gapId: GAP_ID,
      query: nextQuery,
      queryLanguage: 'zh' as const,
      rationale: '换一个更具体的说法。',
    }],
  };
}

/** 判官桩：按调用顺序出牌，最后一份结果重复使用 */
function scriptedJudge(results: Array<typeof SUFFICIENT | ReturnType<typeof insufficient>>) {
  let index = 0;
  return vi.fn(async () => results[Math.min(index++, results.length - 1)]);
}

// ── 正常循环 ────────────────────────────────────────────────────────────────

describe('Trace v2 · 正常循环的相位序列', () => {
  it('逐轮发 precheck → assessing →（不足）acquiring，且 traceSchemaVersion=2', async () => {
    const judge = scriptedJudge([insufficient('经验主义 批判'), SUFFICIENT]);
    const { deps, events } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: { [BOOTSTRAP_QUERY]: [bookHit('c1')], '经验主义 批判': [bookHit('c2')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });

    expect(phases(events)).toEqual([
      'precheck', 'assessing', 'acquiring',
      'precheck', 'assessing', 'packaging',
    ]);
    expect(phaseEvents(events).every(e => e.traceSchemaVersion === TRACE_SCHEMA_VERSION_V2)).toBe(true);
    // acquisitionIndex 按取证轮计数：turn 0 的合成首搜已经是本会话第 0 次取证。
    expect(phaseEvents(events).filter(e => e.phase === 'acquiring').map(e => e.acquisitionIndex))
      .toEqual([1]);
    // 阶段 6：所有取证动作都由 Runtime 合成，origin 恒有值——「合成 vs 自主」读这个字段，
    // 不猜 toolUseId 前缀；Gate intent 映射出的动作记 gate_policy。
    expect(phaseEvents(events).filter(e => e.phase === 'acquiring').map(e => e.acquisitionOrigin))
      .toEqual(['gate_policy']);
  });

  it('上一轮取证零新证据时补一条 no_revision（revisionId 是登记簿派生的 rev_<hash>）', async () => {
    const judge = scriptedJudge([insufficient('查不到的说法')]);
    const { deps, events } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: { [BOOTSTRAP_QUERY]: [bookHit('c1')], '查不到的说法': [] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });

    // P2-3：判官桩只有一份剧本、恒给出同一条已消费的 query——真实协议校验下这会连续两次判
    // 协议失败，Runtime 原地修正两次（各发一条 assessing）后按协议修复预算耗尽收口，
    // 不再问 Action Resolver（已删除）。
    expect(phases(events)).toEqual([
      'precheck', 'assessing', 'acquiring',
      'no_revision', 'precheck', 'assessing', 'assessing', 'packaging',
    ]);
    const revisionIds = phaseEvents(events)
      .map(e => e.evidenceRevisionId)
      .filter((id): id is string => Boolean(id));
    expect(revisionIds.every(id => /^rev_[0-9a-f]+$/.test(id))).toBe(true);
  });

  it('历史 research_turn_started 语义零变化：仍逐轮一条、只带 turnIndex', async () => {
    const judge = scriptedJudge([insufficient('经验主义 批判'), SUFFICIENT]);
    const { deps, events } = await setup({
      sufficiencyGate: { judge },
      bookResultsByQuery: { [BOOTSTRAP_QUERY]: [bookHit('c1')], '经验主义 批判': [bookHit('c2')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });

    // 阶段 6：只有真正执行取证的轮次才发 research_turn_started，收口轮不再问模型、也不发。
    const turnStarted = events.filter(e => e.type === 'research_turn_started');
    expect(turnStarted.map(e => (e as { turnIndex: number }).turnIndex)).toEqual([1]);
    expect(turnStarted.every(e => !('traceSchemaVersion' in e) && !('phase' in e))).toBe(true);
  });
});

// ── Gate 与收口 ─────────────────────────────────────────────────────────────

describe('Trace v2 · 评估与收口相位', () => {
  it('Gate 判足：precheck → assessing → packaging，assessing 带 revision', async () => {
    const judge = scriptedJudge([SUFFICIENT]);
    const { deps, events } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision([{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }]),
      signal: new AbortController().signal,
    });

    expect(judge).toHaveBeenCalledTimes(1);
    expect(phases(events)).toEqual(['precheck', 'assessing', 'packaging']);
    expect(phaseEvents(events).find(e => e.phase === 'assessing')?.evidenceRevisionId)
      .toMatch(/^rev_[0-9a-f]+$/);
  });

  it('guard 强制收口：precheck → packaging，且仍发既有 research_forced_closure', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps, events } = await setup({
      guard,
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision([{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }]),
      signal: new AbortController().signal,
    });

    expect(phases(events)).toEqual(['precheck', 'packaging']);
    expect(events.some(e => e.type === 'research_forced_closure')).toBe(true);
  });

  it('guard 判 blocked：发 blocked 相位', async () => {
    const guard: LoopGuard = {
      check: () => ({ blocked: { reasonCode: 'budget_exhausted', message: '预算耗尽' } }),
    };
    const { deps, events } = await setup({ guard });
    await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });

    // 合成首搜零结果 → 本轮开头先补一条 no_revision 观测，再按 guard 裁决收口。
    expect(phases(events)).toEqual(['no_revision', 'precheck', 'blocked']);
  });
});

// ── 恢复判重 ────────────────────────────────────────────────────────────────

describe('Trace v2 · 恢复路径不重复发射', () => {
  it('resume 进入主循环的第一轮不发相位事件（宁可少发不可多发）', async () => {
    const bookResultsByQuery = {
      [BOOTSTRAP_QUERY]: [bookHit('c1')],
      '经验主义 批判': [bookHit('c2')],
    };

    // 基线：同一份判定序列全新跑一遍，两轮各发一组相位事件。
    const fresh = await setup({
      sufficiencyGate: { judge: scriptedJudge([insufficient('经验主义 批判'), SUFFICIENT]) },
      bookResultsByQuery,
    });
    await createResearcherLoopService(fresh.deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    });
    expect(phases(fresh.events).filter(phase => phase === 'precheck')).toHaveLength(2);

    // 恢复：turn 0 落库后进程崩溃，resume() 从 next_model_call 续跑同样的两轮。
    holder.db = makeDb();
    await migrate(holder.db as unknown as Parameters<typeof migrate>[0]);
    const crashing = await setup({
      sufficiencyGate: { judge: scriptedJudge([insufficient('经验主义 批判'), SUFFICIENT]) },
      bookResultsByQuery,
      guard: { check() { throw new Error('simulated process crash after turn 0 persistence'); } },
    });
    await expect(createResearcherLoopService(crashing.deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision(),
      signal: new AbortController().signal,
    })).rejects.toThrow('simulated process crash');

    crashing.deps.guard = neverStopGuard;
    crashing.events.length = 0;
    await createResearcherLoopService(crashing.deps).resume({
      researchSessionId: SESSION_ID,
      signal: new AbortController().signal,
    });

    // 续跑的第一轮（崩溃前可能已经发过相位）整轮静默，第二轮恢复正常发射。
    expect(phases(crashing.events)).toEqual(['precheck', 'assessing', 'packaging']);
  });

  it('Gate operation 命中缓存时不重复发 assessing（同 sufficiency_gate_io 纪律）', async () => {
    const judge = scriptedJudge([SUFFICIENT]);
    // Gate 判完、Runtime 也组装好出口，落 assistant 记录时进程死掉：Gate operation 已完成
    // 落库，assessing/packaging 也都已发过一次。
    const { deps, events, crash } = await setup({
      resourceLanguage: 'en',
      sufficiencyGate: { judge },
      bookResultsByQuery: { q1: [bookHit('c1')] },
      crashOnAssistantTurn: 1,
    });
    const svc = createResearcherLoopService(deps);
    await expect(svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision([{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }]),
      signal: new AbortController().signal,
    })).rejects.toThrow('simulated process crash');
    expect(phases(events)).toEqual(['precheck', 'assessing', 'packaging']);

    events.length = 0;
    crash.onAssistantTurn = undefined;
    // 用同一份 deps 续跑：agent_operations 走内存仓储，换一份夹具就等于把已完成 operation
    // 一起丢掉，验不了「缓存命中不重跑」。
    await svc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });
    // Gate 只判过一次（operation 缓存命中），assessing 也不会有第二条。
    expect(judge).toHaveBeenCalledTimes(1);
    expect(phases(events)).toEqual([]);
  });
});
