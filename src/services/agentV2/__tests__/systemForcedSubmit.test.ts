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
  type EvidenceAssessment,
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
    initialAssessment: SEED_ASSESSMENT,
    ...(opts.initialSearchCalls ? { initialSearchCalls: withSeedAssessment(opts.initialSearchCalls) } : {}),
  };
}

function bookHit(
  id: string,
  overrides: Partial<NormalizedBookResult> = {},
  snippet?: string,
): NormalizedSearchResult {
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
    snippet: snippet ?? `book 原文片段-${id}，供研究引用`,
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
    guard: opts.guard ?? { check: () => 'continue' },
    now: () => new Date().toISOString(),
  };

  return { deps, events, callCount, capturedCalls, repository };
}

// ── 1. 收口失败升级为系统代提交 ────────────────────────────────────────────

describe('mainLoop · 收口失败升级为系统代提交（BEV-368 P0-1）', () => {
  it('首次收口失败后，下一循环不再调模型，产出基于 citable 证据的系统 partial 答案', async () => {
    const guard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };
    const { deps, callCount } = await setup({
      guard,
      scripts: [
        { toolCalls: [{ id: 'tu-bad-1', name: 'search_books', args: { query: 'q2' } }] },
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

    expect(callCount()).toBe(1);
    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });
    if (outcome.kind !== 'answer_submitted') throw new Error('unreachable');
    expect(outcome.limitations?.[0]).toContain('系统基于已检索证据自动汇总');
    expect(outcome.answerDraft).toContain('研究环未能正常收口');
    expect(outcome.answerDraft).toContain('book 原文片段-c1'); // 唯一 citable 候选的 snippet
    expect(outcome.answerDraft).toContain('[[cite:src_1]]');
    // 未读的 web 摘要（citable=false）不该出现在系统代提交的答案里
    expect(outcome.answerDraft).not.toContain('未读网页摘要');

    // WP-12（§3.8 退出矩阵）：收口失败升级走的是「guard 收口」这一行——提交来源是系统代提交，
    // 退出原因仍是那次 guard 收口，两个字段各说各的，不合并成一个信号。
    expect(outcome.researchOutcome).toMatchObject({
      status: 'partial',
      submissionOrigin: 'system_fallback',
      packageTrigger: 'guard_limit',
    });

    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
  });
});

// ── 1b. 引文可验真性：过短过滤 + 码点截断（C1-a）────────────────────────────

describe('systemForcedSubmit · 引文可验真性（C1-a）', () => {
  const forcedGuard: LoopGuard = { check: () => ({ forceClosure: { dimension: 'max_turns' } }) };

  async function runForcedSubmit(hits: NormalizedSearchResult[]) {
    const { deps } = await setup({
      guard: forcedGuard,
      scripts: [{ toolCalls: [{ id: 'tu-bad-1', name: 'search_books', args: { query: 'q2' } }] }],
      bookResultsByQuery: { q1: hits },
    });
    const svc = createResearcherLoopService(deps);
    const outcome = await svc.run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({
        initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }],
      }),
      signal: new AbortController().signal,
    });
    if (outcome.kind !== 'answer_submitted') throw new Error(`预期 answer_submitted，实得 ${outcome.kind}`);
    return outcome;
  }

  it('归一化后不足 16 字符的候选不进 draft/citationQuotes——否则闸门必判 quote_too_short 白付 repair', async () => {
    const outcome = await runForcedSubmit([
      bookHit('c1', {}, '太 短 了'), // 去空白后 3 字符
      bookHit('c2', {}, '这一段足够长，能够承载一次有指向性的引文核对'),
    ]);

    expect(outcome.answerDraft).toContain('这一段足够长');
    expect(outcome.answerDraft).not.toContain('太 短 了');
    const quotes = outcome.citationQuotes ?? [];
    expect(quotes).toHaveLength(1);
    expect(quotes[0].quote).toContain('这一段足够长');
  });

  it('第 200 个码元落在代理对中间时按码点截断，引文尾部不留孤立高位代理', async () => {
    const snippet = `${'a'.repeat(199)}\u{1F600}尾巴`;
    // 前提确认：裸 slice(0,200) 会切开这个 emoji
    expect(/[\uD800-\uDBFF]$/.test(snippet.slice(0, 200))).toBe(true);

    const outcome = await runForcedSubmit([bookHit('c1', {}, snippet)]);
    const quote = (outcome.citationQuotes ?? [])[0]?.quote ?? '';

    expect(quote).toHaveLength(201); // 199 个 ASCII + 完整 emoji（2 个码元）
    expect(quote.endsWith('\u{1F600}')).toBe(true);
    expect(/[\uD800-\uDBFF]$/.test(quote)).toBe(false);
    expect(/[\uD800-\uDBFF]$/.test(outcome.answerDraft.split('\n')[1].split(' [[cite:')[0])).toBe(false);
  });

  it('coverage 骨架首段样本（sourceCoverage.reason=skeleton_first_paragraph）不进代提交草稿（P0-1）', async () => {
    const skeleton = bookHit(
      'c1',
      {},
      '这是骨架首段样本，不该被系统代提交当作事实性证据引用出来',
    );
    skeleton.sourceCoverage = {
      sourceRef: 'book:b1', coverage: 'partial', reason: 'skeleton_first_paragraph',
    };
    const outcome = await runForcedSubmit([
      skeleton,
      bookHit('c2', {}, '这一段是真正的正文命中，能够承载一次有指向性的引文核对'),
    ]);

    expect(outcome.answerDraft).toContain('这一段是真正的正文命中');
    expect(outcome.answerDraft).not.toContain('骨架首段样本');
    const quotes = outcome.citationQuotes ?? [];
    expect(quotes).toHaveLength(1);
    expect(quotes[0].quote).toContain('这一段是真正的正文命中');
  });

  it('降级分支真实正文候选（sourceCoverage.reason=structural_sample）不被代提交过滤（P0-1 过滤粒度收窄）', async () => {
    const degraded = bookHit(
      'c1',
      {},
      '这是低信息量目录降级分支读到的真实章节正文，应当仍可作为系统兜底证据',
    );
    degraded.sourceCoverage = {
      sourceRef: 'book:b1', coverage: 'partial', reason: 'structural_sample',
    };
    const outcome = await runForcedSubmit([degraded]);

    expect(outcome.answerDraft).toContain('真实章节正文');
    const quotes = outcome.citationQuotes ?? [];
    expect(quotes).toHaveLength(1);
    expect(quotes[0].quote).toContain('真实章节正文');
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
    // WP-12：协议失败兜底是退出矩阵里独立的一行（deterministic partial outcome），
    // 与 guard 收口区分开——Risk Gate 据此才知道这份产物值得多一次复核。
    if (outcome.kind !== 'answer_submitted') throw new Error('unreachable');
    expect(outcome.researchOutcome).toMatchObject({
      status: 'partial',
      submissionOrigin: 'system_fallback',
      packageTrigger: 'protocol_fallback',
    });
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
      ],
      bookResultsByQuery: { q1: [bookHit('c1')] },
    });

    let crashed = false;
    const crashingDeps: ResearcherLoopDeps = {
      ...deps,
      registry: {
        ...deps.registry,
        // P0-4a：进入 answer_pending 的落点已改为 markAnswerPending（同一 UPDATE 里附带写
        // submission_origin，见 loopLand.ts landSubmitAnswer），崩溃注入点同步跟随迁移。
        markAnswerPending: async (id, submissionOrigin) => {
          if (!crashed) {
            crashed = true;
            throw new Error('模拟崩溃：answer_pending 未落库');
          }
          return deps.registry.markAnswerPending(id, submissionOrigin);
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
    expect(callCount()).toBe(1); // resume 没有再调模型

    const transcriptAfter = await transcriptStore.loadTranscript(SESSION_ID);
    const assistantRows = transcriptAfter.filter(
      e => e.kind === 'assistant' && e.toolCalls.some(c => c.toolUseId === 'system_forced_submit'),
    );
    expect(assistantRows).toHaveLength(1); // 幂等：没有重复写入
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
  });
});
