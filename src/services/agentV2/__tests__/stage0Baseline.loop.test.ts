/**
 * stage0Baseline.loop.test.ts — 研究环 × Sufficiency Gate 的行为基线（方案 §五-阶段0 第 1/3/4 项）
 *
 * 目的不是证明当前实现"对"，而是把阶段 1-6 重构前的实际行为钉死，改行为时按用例名定位该松
 * 哪条断言。其中「最后一批新证据与强制收口的先后」一例原本冻结的是待修现状（guard 先于 Gate
 * 收口），阶段 1 的 WP-6 调整顺序后已改为断言目标行为（先 Gate、判足则 complete）。
 * 桩/夹具手法完全沿用 loopDriver.test.ts（真实 SQLite 登记簿 + Transcript +
 * InMemoryAgentRepository + scripted 模型桩），模型调用（Researcher、Gate）一律打桩，不打网络。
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
const traceSpies = vi.hoisted(() => ({ traceV2SufficiencyGate: vi.fn() }));
vi.mock('../traceAdapter', async (orig) => {
  const actual = await orig<typeof import('../traceAdapter')>();
  return { ...actual, traceV2SufficiencyGate: traceSpies.traceV2SufficiencyGate };
});

import { registryStore, transcriptStore, conversationStore } from '../persistence';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type EvidenceAssessment,
  type NormalizedSearchResult,
  type ProbeDecision,
  type ResourceDescriptor,
} from '../protocol';
import type { AgentEventSink, ResearcherCallInput, ResearcherCallService } from '../services';
import type { ToolExecutorDeps } from '../research/toolExecutor';
import { createResearcherLoopService, neverStopGuard } from '../research/loopDriver';
import type { LoopGuard, ResearcherLoopDeps } from '../research/loopDriver';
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
  traceSpies.traceV2SufficiencyGate.mockClear();
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
});

// ── 夹具（同 loopDriver.test.ts）───────────────────────────────────────────

const TASK_ID = 'task-1';
const CONVERSATION_ID = 'conv-1';
const SESSION_ID = `research:${TASK_ID}`;
const SEED_GAP_ID = 'd1';

const SEED_ASSESSMENT = {
  answerDimensions: [
    { id: SEED_GAP_ID, label: '回答所需的核心证据', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
} satisfies EvidenceAssessment;

function investigateDecision(opts: {
  initialSearchCalls?: Array<{ toolUseId: string; tool: 'search_books' | 'search_web'; input: Record<string, unknown> }>;
} = {}): Extract<ProbeDecision, { kind: 'investigate' }> {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: 'How does cortisol affect body weight?',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'named_book', ref: 'book:b1', label: 'Busy Brain' }],
    },
    sourceConstraint: { mode: 'none' },
    evidenceGoal: 'relevance',
    initialAssessment: SEED_ASSESSMENT,
    ...(opts.initialSearchCalls
      ? {
          initialSearchCalls: opts.initialSearchCalls.map(call => ({
            ...call,
            input: { gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT, ...call.input },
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
    title: 'Busy Brain',
    snippet: `snippet-${id}`,
    citable: true,
    book: {
      bookRef: 'book:b1',
      bookTitle: 'Busy Brain',
      chunkId: id,
      text: `原文-${id}`,
      cfiStart: `epubcfi(/6/4!/${id})`,
    },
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

interface SetupOptions {
  scripts?: ScriptTurn[];
  guard?: LoopGuard;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  sufficiencyGate?: SufficiencyGateService;
}

async function setup(opts: SetupOptions = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));
  // Gate 前置条件：目标书语言唯一可判（uniqueResourceLanguage），否则 deriveSufficiencyCheckpoint 直接跳过
  repository.seedBookLanguage('b1', 'en');

  const { service: call, capturedCalls, callCount } = scriptedCallService(opts.scripts ?? []);
  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };

  const resources: ResourceDescriptor[] = [
    { ref: 'book:b1', label: 'Busy Brain', kind: 'book', availability: 'available' },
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
      knownAliasOrdinals: registryStore.knownAliasOrdinals,
    },
    resolveResources: async () => resources,
    webAvailable: async () => true,
    searchBooks: async input => {
      searchBooksCalls.push({ query: input.action.query, targetRefs: input.action.targetRefs });
      return opts.bookResultsByQuery?.[input.action.query] ?? [];
    },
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

  return { deps, events, capturedCalls, callCount, repository, searchBooksCalls };
}

/** 首轮候选已完整覆盖 SEED_GAP_ID 的 Gate 判定（模型打桩，语义由夹具直接给定） */
const SUFFICIENT_RESULT: SufficiencyGateResult = {
  verdict: 'sufficient',
  decisionReason: '首轮候选已完整回答问题。',
  dimensions: [{
    id: SEED_GAP_ID,
    status: 'supported',
    supportingAliases: ['src_1'],
    analysis: '候选直接给出完整因果链。',
  }],
  nextAcquisitions: [],
};

// ── 方案 §五-阶段0 第 1 项：首次搜索已完整回答 ────────────────────────────

describe('阶段0 基线 · 首次搜索已完整回答（方案 §五-阶段0 第 1 项）', () => {
  it('第一轮候选覆盖全部 required 项 → Gate 判 sufficient、不再发起第二轮检索、直接进入提交路径', async () => {
    const judge = vi.fn(async () => SUFFICIENT_RESULT);
    const { deps, capturedCalls, callCount, searchBooksCalls } = await setup({
      sufficiencyGate: { judge },
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: {
            coverage: 'complete',
            answerDraft: 'Cortisol blunts leptin signalling [[cite:src_1]]',
            assessment: {
              answerDimensions: [{
                ...SEED_ASSESSMENT.answerDimensions[0],
                status: 'supported',
                supportingAliases: ['src_1'],
              }],
              verdict: 'sufficient_complete',
            },
          },
        }],
      }],
      bookResultsByQuery: { 'cortisol weight gain mechanism': [bookHit('c1')] },
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{
          toolUseId: 'seed-1',
          tool: 'search_books',
          input: { query: 'cortisol weight gain mechanism', targetRefs: ['book:b1'] },
        }],
      }),
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // Gate 恰好一次；第一轮之后没有第二轮检索（只剩 Turn 0 的种子检索）
    expect(judge).toHaveBeenCalledTimes(1);
    expect(searchBooksCalls.map(call => call.query)).toEqual(['cortisol weight gain mechanism']);
    // 收口路径：只调用一次 Researcher，且工具面已收窄到 submit_answer
    expect(callCount()).toBe(1);
    expect((capturedCalls[0].tools as Array<{ function: { name: string } }>).map(tool => tool.function.name))
      .toEqual(['submit_answer']);
    expect(capturedCalls[0].toolChoice).toEqual({ type: 'function', function: { name: 'submit_answer' } });
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
      evidenceRevisionId: expect.stringMatching(/^rev_[0-9a-f]+$/),
      verdict: 'sufficient',
      action: 'submit_answer_only',
    }));
  });
});

// ── 方案 §五-阶段0 第 3 项：最后一批新证据必须先 Gate 再 guard ─────────────

describe('阶段0 基线 · 最后一批新证据与强制收口的先后（方案 §五-阶段0 第 3 项）', () => {
  it('本轮检索产生新候选且恰好耗尽检索预算时，先执行 Gate 再收口；判足则走正常提交路径（complete）',
  async () => {
    // guard 只看 spentSearchCalls：种子轮那一次检索正好把预算用尽，mainLoop 第一次迭代的
    // guard 就判 forceClosure。阶段 1 调整顺序后（方案 §3.1 状态迁移优先级第 3 条、§3.12
    // 故障矩阵第一行），PRECHECK 让位于「最后一批证据先评估」：Gate 恰好跑一次，判足即按
    // 正常提交路径收 complete，不落强制收口标记、不发 research_forced_closure。
    const guard: LoopGuard = {
      check: ({ budget }) => (budget.spentSearchCalls >= 1
        ? { forceClosure: { dimension: 'max_search_calls' } }
        : 'continue'),
    };
    const judge = vi.fn(async () => SUFFICIENT_RESULT);
    const { deps, events, capturedCalls } = await setup({
      guard,
      sufficiencyGate: { judge },
      scripts: [{
        toolCalls: [{
          id: 'tu-submit',
          name: 'submit_answer',
          args: {
            coverage: 'complete',
            answerDraft: 'Cortisol blunts leptin signalling [[cite:src_1]]',
            assessment: {
              answerDimensions: [{
                ...SEED_ASSESSMENT.answerDimensions[0],
                status: 'supported',
                supportingAliases: ['src_1'],
              }],
              verdict: 'sufficient_complete',
            },
          },
        }],
      }],
      bookResultsByQuery: { 'cortisol weight gain mechanism': [bookHit('c1')] },
    });

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{
          toolUseId: 'seed-1',
          tool: 'search_books',
          input: { query: 'cortisol weight gain mechanism', targetRefs: ['book:b1'] },
        }],
      }),
      signal: new AbortController().signal,
    });

    // 最后一批新候选（src_1）先经 Gate 评估：判足 → complete，而不是被 guard 直接收成 partial。
    expect(judge).toHaveBeenCalledTimes(1);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
      evidenceRevisionId: expect.stringMatching(/^rev_[0-9a-f]+$/),
      verdict: 'sufficient',
      action: 'submit_answer_only',
    }));
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // 判足即正常提交，不是强制收口：不发 research_forced_closure，会话也不落 forced 标记。
    expect(events.some(e => e.type === 'research_forced_closure')).toBe(false);
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.terminationReason ?? '').not.toContain('forced_closure:');
    // 工具面仍只剩 submit_answer（Gate 判足的 handoff），且带上判足交接消息
    expect((capturedCalls[0].tools as Array<{ function: { name: string } }>).map(tool => tool.function.name))
      .toEqual(['submit_answer']);
    expect(capturedCalls[0].messages[capturedCalls[0].messages.length - 1]?.content)
      .toContain('Evidence Sufficiency Gate 已判定现有证据充分');
  });
});

// ── 方案 §五-阶段0 第 4 项：恢复不重复调用 Gate ──────────────────────────

describe('阶段0 基线 · 恢复不重复调用 Gate（方案 §五-阶段0 第 4 项）', () => {
  it('fresh 执行后崩溃再 resume：同一会话同一批证据的 Gate 模型调用只发生一次，第二次走 operation 缓存', async () => {
    const judge = vi.fn(async () => SUFFICIENT_RESULT);
    const { deps, repository, callCount, searchBooksCalls } = await setup({
      sufficiencyGate: { judge },
      // fresh 进程：Gate 判定已经落 operation，随后的 Researcher 轮崩溃
      scripts: [],
      bookResultsByQuery: { 'cortisol weight gain mechanism': [bookHit('c1')] },
    });
    // 崩溃点必须落在「Gate operation 已完成、Researcher 轮尚未开始」之间：从模型桩里抛错会被
    // loopTurn 的协议修复重试吞掉并降级成系统代提交，测不到恢复路径，因此改为让 Researcher 轮
    // 的 claimOperation 直接爆（等价于进程在这一刻消失）。
    const claimOperation = repository.claimOperation.bind(repository);
    repository.claimOperation = async (operation, recover) => {
      if (operation.operationId.startsWith('researcher:')) {
        throw new Error('simulated process crash after sufficiency gate operation completed');
      }
      return claimOperation(operation, recover);
    };

    const decision = investigateDecision({
      initialSearchCalls: [{
        toolUseId: 'seed-1',
        tool: 'search_books',
        input: { query: 'cortisol weight gain mechanism', targetRefs: ['book:b1'] },
      }],
    });
    await expect(createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision,
      signal: new AbortController().signal,
    })).rejects.toThrow('simulated process crash');

    expect(judge).toHaveBeenCalledTimes(1);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenCalledTimes(1);

    // 第二个进程：同一 repository（= 同一份 agent_operations）续跑，Gate 不得再问模型
    const { service: call, callCount: resumedCallCount, capturedCalls: resumedCalls } = scriptedCallService([{
      toolCalls: [{
        id: 'tu-submit-after-resume',
        name: 'submit_answer',
        args: {
          coverage: 'complete',
          answerDraft: '恢复后的答案 [[cite:src_1]]',
          assessment: {
            answerDimensions: [{
              ...SEED_ASSESSMENT.answerDimensions[0],
              status: 'supported',
              supportingAliases: ['src_1'],
            }],
            verdict: 'sufficient_complete',
          },
        },
      }],
    }]);
    deps.call = call;
    repository.claimOperation = claimOperation;

    const outcome = await createResearcherLoopService(deps).resume({
      researchSessionId: SESSION_ID,
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'complete' });
    // 幂等键 sufficiency_gate:<sessionId>:<revisionId>:<contractHash> 命中已完成 operation：判官不再被调用，
    // 也不伪造第二条 Trace（方案 §3.9「cached replay 不伪造新的模型调用 Trace」）。
    expect(judge).toHaveBeenCalledTimes(1);
    expect(traceSpies.traceV2SufficiencyGate).toHaveBeenCalledTimes(1);
    expect(resumedCallCount()).toBe(1);
    // 缓存命中确实参与了路由：恢复后的这一轮仍按 sufficient handoff 收窄工具面
    expect((resumedCalls[0].tools as Array<{ function: { name: string } }>).map(tool => tool.function.name))
      .toEqual(['submit_answer']);
    expect(resumedCalls[0].messages[resumedCalls[0].messages.length - 1]?.content)
      .toContain('Evidence Sufficiency Gate 已判定现有证据充分');
    // 恢复不重放已消费的检索
    expect(searchBooksCalls.map(c => c.query)).toEqual(['cortisol weight gain mechanism']);
    expect(callCount()).toBe(0);
  });
});
