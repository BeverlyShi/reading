/**
 * systemForcedSubmit.test.ts — research/loopDriver.ts 系统代提交（BEV-368 P0-1）
 *
 * 覆盖事故 A 的升级路径：forced 轮连续收口失败达到阈值后，代码代模型提交一个基于已检索
 * citable 证据的 partial 答案；以及 ProtocolValidationError 的带证据降级。mock 手法同
 * loopDriver.test.ts：真实 SQLite 后端 + InMemoryAgentRepository + 按脚本出牌的模型桩。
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
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AgentRuntimeEvent,
  type NormalizedBookResult,
  type NormalizedSearchResult,
  type ProbeDecision,
} from '../protocol';
import type { AgentEventSink } from '../services';
import type { ToolExecutorDeps } from '../research/toolExecutor';
import { createResearcherLoopService } from '../research/loopDriver';
import type { LoopGuard, ResearcherLoopDeps } from '../research/loopDriver';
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

const TASK_ID = 'task-1';
const CONVERSATION_ID = 'conv-1';
const SESSION_ID = `research:${TASK_ID}`;

function investigateDecision(opts: {
  initialSearchCalls?: Array<{ toolUseId: string; tool: 'search_books' | 'search_web'; input: Record<string, unknown> }>;
} = {}): Extract<ProbeDecision, { kind: 'investigate' }> {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: '作者为什么反对经验主义？',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
    },
    sourceConstraint: { mode: 'none' },
    ...(opts.initialSearchCalls ? { initialSearchCalls: opts.initialSearchCalls } : {}),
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
    snippet: `book 原文片段-${id}，供研究引用`,
    citable: Boolean(book.cfiStart),
    book,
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

async function setup(opts: {
  scripts?: ScriptTurn[];
  guard?: LoopGuard;
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
} = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));

  const { service: call, callCount, capturedCalls } = scriptedCallService(opts.scripts ?? []);
  const events: AgentRuntimeEvent[] = [];
  const eventSink: AgentEventSink = { emit: e => { events.push(e); } };

  const resources = [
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
    searchWeb: async action => ({ results: opts.webResultsByQuery?.[action.query] ?? [], unavailable: false }),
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
      citableCandidatesForSession: registryStore.citableCandidatesForSession,
    },
    transcript: {
      upsertTranscriptEntry: transcriptStore.upsertTranscriptEntry,
      loadTranscript: transcriptStore.loadTranscript,
    },
    toolExecutor,
    call,
    eventSink,
    guard: opts.guard ?? { check: () => 'continue' },
    now: () => new Date().toISOString(),
  };

  return { deps, events, callCount, capturedCalls, repository };
}

// ── 1. 连续收口失败升级为系统代提交 ────────────────────────────────────────

describe('mainLoop · 连续收口失败升级为系统代提交（BEV-368 P0-1）', () => {
  it('连续 2 次收口失败后，第 3 次不再调模型，产出基于 citable 证据的系统 partial 答案', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps, callCount } = await setup({
      guard,
      scripts: [
        { toolCalls: [{ id: 'tu-bad-1', name: 'search_books', args: { query: 'q2' } }] },
        { toolCalls: [{ id: 'tu-bad-2', name: 'search_web', args: { query: 'q3' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
      webResultsByQuery: { q3: [{
        resultRef: 'res:web:1', actionId: 'n/a', questionId: 'loop', source: 'web',
        title: 'T', snippet: '未读网页摘要，尚不可引用', citable: false, web: { url: 'http://a.com' },
      }] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    expect(callCount()).toBe(2); // 第 3 次没有调模型
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    if (outcome.kind !== 'answer_submitted') throw new Error('unreachable');
    expect(outcome.limitations?.[0]).toContain('系统基于已检索证据自动汇总');
    expect(outcome.answerDraft).toContain('研究环未能正常收口');
    expect(outcome.answerDraft).toContain('book 原文片段-c1'); // 唯一 citable 候选的 snippet
    expect(outcome.answerDraft).toContain('[[cite:src_1]]');
    // 未读的 web 摘要（citable=false）不该出现在系统代提交的答案里
    expect(outcome.answerDraft).not.toContain('未读网页摘要');

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
  });
});

// ── 2. ProtocolValidationError 带证据降级 ─────────────────────────────────

describe('mainLoop · ProtocolValidationError 降级（BEV-368 P0-1）', () => {
  it('模型输出违反协议、但会话已有 citable 证据 → 系统代提交而非 blocked', async () => {
    const { deps, callCount } = await setup({
      scripts: [{ toolCalls: [] }, { toolCalls: [] }], // 零工具调用：修复重试仍败 → ProtocolValidationError
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    expect(callCount()).toBe(2);
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
  });

  it('模型输出违反协议、且会话无 citable 证据 → 维持现状 blocked(invalid_researcher_output)', async () => {
    const { deps } = await setup({
      scripts: [{ toolCalls: [] }, { toolCalls: [] }],
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID, conversationId: CONVERSATION_ID,
      decision: investigateDecision(), signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({ kind: 'blocked', reasonCode: 'invalid_researcher_output' });
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('blocked');
  });
});

// ── 3. 幂等重放 ──────────────────────────────────────────────────────────

describe('mainLoop · 系统代提交幂等重放（BEV-368 P0-1）', () => {
  it('系统代提交落地 assistant 行后、置 answer_pending 前崩溃 → resume 不重调模型、不重复写入', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps, callCount } = await setup({
      guard,
      scripts: [
        { toolCalls: [{ id: 'tu-bad-1', name: 'search_books', args: { query: 'q2' } }] },
        { toolCalls: [{ id: 'tu-bad-2', name: 'search_books', args: { query: 'q3' } }] },
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });

    let crashed = false;
    const crashingDeps: ResearcherLoopDeps = {
      ...deps,
      registry: {
        ...deps.registry,
        setSessionStatusV2: async (id, status) => {
          if (status === 'answer_pending' && !crashed) {
            crashed = true;
            throw new Error('模拟崩溃：answer_pending 未落库');
          }
          return deps.registry.setSessionStatusV2(id, status);
        },
      },
    };

    const crashingSvc = createResearcherLoopService(crashingDeps);
    await expect(crashingSvc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    })).rejects.toThrow('模拟崩溃');

    const midCrash = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(midCrash?.status).toBe('active'); // 崩溃点确认：assistant 行已写，状态未落库

    const transcriptMidCrash = await transcriptStore.loadTranscript(SESSION_ID);
    const systemAssistant = transcriptMidCrash.filter(
      e => e.kind === 'assistant' && e.toolCalls.some(c => c.toolUseId === 'system_forced_submit'),
    );
    expect(systemAssistant).toHaveLength(1);

    // 恢复：用正常（不崩溃）的 deps 续跑
    const freshSvc = createResearcherLoopService(deps);
    const outcome = await freshSvc.resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    expect(callCount()).toBe(2); // resume 没有触发第 3 次模型调用

    const transcriptAfter = await transcriptStore.loadTranscript(SESSION_ID);
    const assistantRows = transcriptAfter.filter(
      e => e.kind === 'assistant' && e.toolCalls.some(c => c.toolUseId === 'system_forced_submit'),
    );
    expect(assistantRows).toHaveLength(1); // 幂等：没有重复写入
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
  });
});
