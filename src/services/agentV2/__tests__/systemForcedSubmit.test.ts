/**
 * systemForcedSubmit.test.ts — research/loopDriver.ts 系统代提交（BEV-368 P0-1）
 *
 * 覆盖两条仍然可达的兜底路径：
 *  1. 连续收口失败升级——阶段 6 删除旧 Researcher 决策面后，新运行不再产生「收口轮被全拒」
 *     的轮次，但**历史 transcript 里有**，恢复时必须照旧升级为系统代提交（§3.12 第 5 条）。
 *     夹具因此直接铺一条历史收口失败轮，再走 resume()。
 *  2. 打包落地抛 ProtocolValidationError 时的带证据降级（packageDirect 的 catch 分支）。
 *
 * mock 手法同 loopDriver.test.ts：真实 SQLite 后端 + InMemoryAgentRepository。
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
import type { ResearcherLoopDeps } from '../research/loopDriver';
import { landTurn } from '../research/loopLand';
import type { LoopCtx } from '../research/loopTypes';
import { ProtocolValidationError } from '../protocol';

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

async function setup(opts: {
  bookResultsByQuery?: Record<string, NormalizedSearchResult[]>;
  webResultsByQuery?: Record<string, NormalizedSearchResult[]>;
} = {}) {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const repository = new InMemoryAgentRepository();
  await repository.saveTask(frozenTask(TASK_ID));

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
    eventSink,
    guard: { check: () => 'continue' },
    now: () => new Date().toISOString(),
  };

  return { deps, events, repository };
}

/**
 * 铺一条**历史**收口失败轮：turn 0 正常取证（登记 citable 候选）→ 会话标记 forced_closure →
 * turn 1 是旧 Researcher 时代那种「收口轮仍调检索工具、被 landTurn 全拒」的轮次。
 *
 * 阶段 6 之后新运行不会再产生这种轮次（收口由 Runtime 直接打包），但旧会话恢复时必须仍能
 * 认出它并升级为系统代提交——这正是本文件要守的那条兜底。
 */
async function seedClosureFailureTurn(deps: ResearcherLoopDeps, seedQuery = 'q1'): Promise<void> {
  await registryStore.createResearchSessionV2({
    researchSessionId: SESSION_ID,
    taskId: TASK_ID,
    conversationId: CONVERSATION_ID,
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: '作者为什么反对经验主义？',
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:b1', label: '《活着》' }],
      },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
      evidenceGoal: 'relevance',
    },
    budgetLimits: { searchCalls: 10, pageReads: 5 },
  });
  const session = await registryStore.loadResearchSessionV2(SESSION_ID);
  if (!session) throw new Error('seedClosureFailureTurn: 会话创建失败');
  const ctx: LoopCtx = { deps, signal: new AbortController().signal, task: frozenTask(TASK_ID) };
  const seedCalls = [
    { toolUseId: 'seed-begin', tool: 'begin_research', input: { assessment: SEED_ASSESSMENT } },
    {
      toolUseId: 'seed-1',
      tool: 'search_books',
      input: { gapId: SEED_GAP_ID, assessment: SEED_ASSESSMENT, query: seedQuery, targetRefs: ['book:b1'] },
    },
  ];
  await landTurn({
    ctx,
    session,
    turnIndex: 0,
    fullToolCalls: seedCalls,
    workToolUseIds: new Set(seedCalls.map(c => c.toolUseId)),
  });

  await registryStore.markForcedClosure(SESSION_ID, 'max_turns');
  await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
    kind: 'assistant',
    turnIndex: 1,
    ordinal: 0,
    toolCalls: [{ toolUseId: 'tu-bad-1', tool: 'search_books', input: { query: 'q2' } }],
  });
  await transcriptStore.upsertTranscriptEntry(SESSION_ID, {
    kind: 'tool_result',
    turnIndex: 1,
    ordinal: 1,
    toolUseId: 'tu-bad-1',
    content: 'status: rejected\nrejection: research_closure_only — 本轮只能提交答案',
    isError: true,
    errorCode: 'research_closure_only',
  });
}

// ── 1. 收口失败升级为系统代提交 ────────────────────────────────────────────

describe('mainLoop · 收口失败升级为系统代提交（BEV-368 P0-1）', () => {
  it('历史收口失败轮恢复后不再问模型，产出基于 citable 证据的系统 partial 答案', async () => {
    const { deps } = await setup({
      bookResultsByQuery: { q1: [bookHit('c1')] },
      webResultsByQuery: { q3: [{
        resultRef: 'res:web:1', actionId: 'n/a', questionId: 'loop', source: 'web',
        title: 'T', snippet: '未读网页摘要，尚不可引用', citable: false, web: { url: 'http://a.com' },
      }] },
    });
    await seedClosureFailureTurn(deps);

    const outcome = await createResearcherLoopService(deps)
      .resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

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
  async function runForcedSubmit(hits: NormalizedSearchResult[]) {
    const { deps } = await setup({ bookResultsByQuery: { q1: hits } });
    await seedClosureFailureTurn(deps);
    const outcome = await createResearcherLoopService(deps)
      .resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });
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
    const structural = bookHit('c1', {}, '这一段是真实章节正文的截断读取，足以支撑一次事实性引用');
    structural.sourceCoverage = {
      sourceRef: 'book:b1', coverage: 'partial', reason: 'structural_sample',
    };
    const outcome = await runForcedSubmit([structural]);

    expect(outcome.answerDraft).toContain('真实章节正文');
    const quotes = outcome.citationQuotes ?? [];
    expect(quotes).toHaveLength(1);
    expect(quotes[0].quote).toContain('真实章节正文');
  });
});

// ── 2. ProtocolValidationError 带证据降级 ─────────────────────────────────

describe('packageDirect · ProtocolValidationError 降级（BEV-368 P0-1）', () => {
  it('打包出口落地被协议校验拒、但会话已有 citable 证据 → 系统代提交而非 blocked', async () => {
    const judge = vi.fn(async () => ({
      verdict: 'sufficient' as const,
      decisionReason: '证据已足。',
      dimensions: [{
        id: SEED_GAP_ID, status: 'supported' as const, supportingAliases: ['src_1'], analysis: '直接命中。',
      }],
      nextAcquisitions: [],
    }));
    const { deps } = await setup({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    deps.sufficiencyGate = { judge };
    // 只让 evidence_agent 出口那一行落库失败：packageDirect 的 catch 分支据此降级为系统代提交，
    // 系统代提交自己那一行照常写入（否则测的就不是降级，而是持久层整体挂掉）。
    const upsert = deps.transcript.upsertTranscriptEntry;
    let rejectedOnce = false;
    deps.transcript.upsertTranscriptEntry = async (sessionId, entry) => {
      if (!rejectedOnce && entry.kind === 'assistant'
        && entry.toolCalls.some(c => c.toolUseId === 'evidence_agent_submit')) {
        rejectedOnce = true;
        throw new ProtocolValidationError('SubmitAnswerArgs', '模拟落地层协议校验拒绝');
      }
      return upsert(sessionId, entry);
    };

    const outcome = await createResearcherLoopService(deps).run({
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      decision: investigateDecision({ initialSearchCalls: [{ toolUseId: 'seed-1', tool: 'search_books', input: { query: 'q1' } }] }),
      signal: new AbortController().signal,
    });

    expect(rejectedOnce).toBe(true);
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
});

// ── 3. 幂等重放 ──────────────────────────────────────────────────────────

describe('mainLoop · 系统代提交幂等重放（BEV-368 P0-1）', () => {
  it('系统代提交落地 assistant 行后、置 answer_pending 前崩溃 → resume 不重复写入', async () => {
    const { deps } = await setup({ bookResultsByQuery: { q1: [bookHit('c1')] } });
    await seedClosureFailureTurn(deps);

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

    await expect(createResearcherLoopService(crashingDeps)
      .resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal }))
      .rejects.toThrow('模拟崩溃');

    const midCrash = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(midCrash?.status).toBe('active'); // 崩溃点确认：assistant 行已写，状态未落库

    const transcriptMidCrash = await transcriptStore.loadTranscript(SESSION_ID);
    const systemAssistant = transcriptMidCrash.filter(
      e => e.kind === 'assistant' && e.toolCalls.some(c => c.toolUseId === 'system_forced_submit'),
    );
    expect(systemAssistant).toHaveLength(1);

    // 恢复：用正常（不崩溃）的 deps 续跑
    const outcome = await createResearcherLoopService(deps)
      .resume({ researchSessionId: SESSION_ID, signal: new AbortController().signal });

    expect(outcome).toMatchObject({ kind: 'answer_submitted', coverage: 'partial' });

    const transcriptAfter = await transcriptStore.loadTranscript(SESSION_ID);
    const assistantRows = transcriptAfter.filter(
      e => e.kind === 'assistant' && e.toolCalls.some(c => c.toolUseId === 'system_forced_submit'),
    );
    expect(assistantRows).toHaveLength(1); // 幂等：没有重复写入
    const session = await registryStore.loadResearchSessionV2(SESSION_ID);
    expect(session?.status).toBe('answer_pending');
  });
});
