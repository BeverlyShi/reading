/**
 * agentAnswerActor.test.ts — agent 循环接线层（硬切阶段 4）
 *
 * 只测接线正确性，不测驱动器本身（agent/__tests__/agentDriver.test.ts 覆盖循环语义）：
 * answer 路径产出合法 FinalAnswer 且 evidence 顺序 = 正文角标序、error 路径不落 completed
 * operation 且抛可路由到 blocking 的错误、护栏收口时 coverage=partial 且正文附上限说明。
 *
 * mock 手法同 citationPromotion.test.ts：agentDb() 换 node:sqlite 后端跑真实迁移，
 * 登记簿/晋升链走真实实现——引用晋升是这层最容易出错的一环，打桩就等于没测。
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

/**
 * 范围解析打桩：真解析要调一次模型、要查主题成员，与本文件要验的接线无关（单测环境里它
 * 只会走到「调用失败 → 降级放开全书架」那条路）。默认就给这条降级结果，个别用例按需覆盖成
 * explicit——「用户点了名的范围」是 envChanged 判据的分水岭（P1-3）。
 */
const scopeStub = vi.hoisted(() => ({ mode: 'library' as 'explicit' | 'current_environment' | 'library' }));

const resolveTaskScopeForMock = vi.hoisted(() => vi.fn(async (
  input: { webAllowed: boolean },
  books: { bookId: string }[],
) => ({
  scope: { topicIds: [], bookIds: [], mode: scopeStub.mode },
  grant: { allowedBookIds: books.map(book => book.bookId), webAllowed: input.webAllowed },
  reason: '桩',
  rejectedIds: [],
  degraded: scopeStub.mode === 'library',
  knownTopicIds: [],
})));

vi.mock('../context/taskScopeWiring', async (orig) => {
  const actual = await orig<typeof import('../context/taskScopeWiring')>();
  return { ...actual, resolveTaskScopeFor: resolveTaskScopeForMock };
});

/**
 * 大纲取数与观点召回打桩：两者都要 Tauri（画布库 / 向量表），单测环境里只会走到「不可用」
 * 那条路，而这里要验的正是接线——骨架读出来之后有没有拿来源消息去召回、结果有没有冻进包。
 */
const outlineStub = vi.hoisted(() => ({
  loadOutlineDigest: vi.fn(async () => undefined as unknown),
  loadOutlineSkeleton: vi.fn(async () => undefined as unknown),
  recallSimilarClaims: vi.fn(async (
    _statement: string,
    _pool: Array<{ id: string; text: string }>,
  ) => [] as Array<{ id: string; text: string; score: number }> | null),
}));

vi.mock('../../canvas/outlineRead', async (orig) => {
  const actual = await orig<typeof import('../../canvas/outlineRead')>();
  return {
    ...actual,
    loadOutlineDigest: outlineStub.loadOutlineDigest,
    loadOutlineSkeleton: outlineStub.loadOutlineSkeleton,
  };
});

vi.mock('../../canvas/claimEmbedding', async (orig) => {
  const actual = await orig<typeof import('../../canvas/claimEmbedding')>();
  return { ...actual, recallSimilarClaims: outlineStub.recallSimilarClaims };
});

/** 近期原文窗口裁剪的打点：只替换这一个函数，traceAdapter 其余部分保持真身 */
const traceSpy = vi.hoisted(() => ({ traceV2AgentLoop: vi.fn() }));
vi.mock('../traceAdapter', async (orig) => {
  const actual = await orig<typeof import('../traceAdapter')>();
  return { ...actual, ...traceSpy };
});

import { conversationStore, registryStore, summaryStore } from '../persistence';
import { createAgentAnswerActor, isAgentRunBlocked } from '../agentAnswerActor';
import { operationId } from '../operation';
import {
  AGENT_V2_SCHEMA_VERSION,
  topicRef,
  type FrozenTask,
  type SearchCandidateRecord,
} from '../protocol';
import { sessionSummaryProvider } from '../context/providers';
import type { AgentDriverInput, AgentWorkflowServices } from '../services';
import type { AgentRunResult } from '../agent/agentDriver';
import type { AgentEvidence } from '../agent/types';
import { InMemoryAgentRepository, frozenTask } from '../testing';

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

const TASK_ID = 'task-agent-actor';
const SESSION_ID = `research:${TASK_ID}`;
const CONVERSATION_ID = 'conversation-1';

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  scopeStub.mode = 'library';
  resolveTaskScopeForMock.mockClear();
  traceSpy.traceV2AgentLoop.mockClear();
  outlineStub.loadOutlineDigest.mockClear();
  outlineStub.loadOutlineSkeleton.mockClear();
  outlineStub.recallSimilarClaims.mockClear();
  await conversationStore.createConversation({ id: CONVERSATION_ID, scopeKind: 'book', scopeId: 'book-1' });
});

/** 直接往登记簿里放两条候选，模拟驱动器跑完后 toolRuntime 已登记的证据 */
async function seedCandidates(): Promise<AgentEvidence[]> {
  await registryStore.createResearchSessionV2({
    researchSessionId: SESSION_ID,
    taskId: TASK_ID,
    conversationId: CONVERSATION_ID,
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: 'test question',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
    },
    budgetLimits: { searchCalls: 12, pageReads: 6 },
  });
  await registryStore.insertAttempt({
    actionId: 'act-1',
    researchSessionId: SESSION_ID,
    turnIndex: 0,
    tool: 'search_books',
    query: 'q',
    queryFingerprint: 'fp-1',
    targetRefs: [],
    status: 'completed',
  });
  const records: SearchCandidateRecord[] = [];
  for (const [index, snippet] of ['第一段材料的正文内容。', '第二段材料的正文内容。'].entries()) {
    records.push(await registryStore.registerCandidate({
      candidateRef: `cand_${index + 1}`,
      actionId: 'act-1',
      researchSessionId: SESSION_ID,
      sourceType: 'book',
      citable: true,
      resultId: `res-${index + 1}`,
      snippet,
      sourceFacts: { bookRef: 'book:b1', bookTitle: '书名', cfiStart: 'cfi-1' },
    }));
  }
  return records.map(record => ({
    alias: `src_${record.aliasOrdinal}`,
    candidateRef: record.candidateRef,
    sourceType: record.sourceType,
    snippet: record.snippet,
    sourceFacts: record.sourceFacts,
  }));
}

function driverResult(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    kind: 'answer',
    answerText: '',
    evidence: [],
    exitCheck: { citedAliases: [], zeroCitation: true, invalidIds: [], mismatchedAliases: [] },
    rounds: 1,
    usageTotal: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    guardEvents: [],
    messages: [],
    ...overrides,
  };
}

async function servicesWith(
  run: (input: AgentDriverInput) => Promise<AgentRunResult>,
): Promise<{ services: AgentWorkflowServices; repo: InMemoryAgentRepository; events: string[] }> {
  const repo = new InMemoryAgentRepository();
  await repo.saveTask(frozenTask(TASK_ID));
  const events: string[] = [];
  return {
    repo,
    events,
    services: {
      repository: repo,
      eventSink: { emit: event => { events.push(event.type); } },
      now: () => 'now',
      agentDriver: { run },
    },
  };
}

describe('agentAnswerActor · answer 路径', () => {
  it('晋升正文引用并按角标序返回 evidence', async () => {
    const evidence = await seedCandidates();
    const { services, repo } = await servicesWith(async () => driverResult({
      // 故意先引 src_2 再引 src_1：evidence 必须按正文首次出现顺序，不是登记顺序
      answerText: `后一段说了这件事 [[cite:${evidence[1].alias}]]。前一段补充了背景 [[cite:${evidence[0].alias}]]。`,
      evidence,
    }));

    const final = await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    expect(final.coverage).toBe('complete');
    expect(final.body).toContain('[C1]');
    expect(final.body).toContain('[C2]');
    expect(final.body).not.toContain('[[cite:');
    expect(final.evidence?.map(item => (item as { quote: string }).quote)).toEqual([
      evidence[1].snippet,
      evidence[0].snippet,
    ]);
    // 幂等 operation 落的就是渲染后的终稿
    expect((await repo.loadOperation(operationId(TASK_ID, 'agent')))?.result).toEqual(final);
    expect(await registryStore.loadResearchSessionV2(SESSION_ID))
      .toMatchObject({ status: 'completed' });
  });

  it('引用了不存在的别名时不拒绝交付：合法的照常晋升，非法的丢弃', async () => {
    const evidence = await seedCandidates();
    const { services } = await servicesWith(async () => driverResult({
      answerText: `真的有出处 [[cite:${evidence[0].alias}]]。编的出处 [[cite:src_99]]。`,
      evidence,
    }));

    const final = await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    expect(final.evidence).toHaveLength(1);
    expect(final.body).toContain('[C1]');
    expect(final.body).toContain('编的出处 。');
  });

  it('护栏收口 → coverage=partial 且正文末尾附一行上限说明', async () => {
    const evidence = await seedCandidates();
    const { services, events } = await servicesWith(async () => driverResult({
      answerText: '基于现有材料的回答。',
      evidence,
      guardEvents: [{ kind: 'budget_exhausted', detail: '检索次数已用尽（12/12）。' }],
    }));

    const final = await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    expect(final.coverage).toBe('partial');
    expect(final.body).toContain('本次检索达到上限');
    expect(events).toContain('research_loop_started');
    expect(await registryStore.loadResearchSessionV2(SESSION_ID))
      .toMatchObject({ status: 'partial' });
  });
});

describe('agentAnswerActor · 范围解析随 operation 落库', () => {
  it('第二次进入同一 taskId：范围直接读回落库的那份，不再解析一次', async () => {
    const evidence = await seedCandidates();
    const { services, repo } = await servicesWith(async () => driverResult({
      answerText: `有出处 [[cite:${evidence[0].alias}]]。`,
      evidence,
    }));
    const actor = createAgentAnswerActor(services);

    const first = await actor.agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);
    expect(resolveTaskScopeForMock).toHaveBeenCalledTimes(1);
    const stored = (await repo.loadOperation(operationId(TASK_ID, 'scope')))?.result;
    expect(stored).toMatchObject({ scope: { mode: 'library' }, knownTopicIds: [] });

    const replay = await actor.agentRun({ taskId: TASK_ID, recover: true }, new AbortController().signal);

    // 重放不再调解析（连带模型调用与项目表扇出一并省掉），拿到的范围与首跑逐字相同
    expect(resolveTaskScopeForMock).toHaveBeenCalledTimes(1);
    expect((await repo.loadOperation(operationId(TASK_ID, 'scope')))?.result).toEqual(stored);
    expect(replay).toEqual(first);
  });
});

describe('agentAnswerActor · error 路径', () => {
  it('驱动器报检索中断 → 抛 blocked 错误，不落 completed operation', async () => {
    await seedCandidates();
    const { services, repo } = await servicesWith(async () => driverResult({
      kind: 'error',
      message: '检索中断：模型调用失败（timeout）。',
    }));

    const error = await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal)
      .catch((e: unknown) => e);

    expect(isAgentRunBlocked(error)).toBe(true);
    expect(isAgentRunBlocked(error) && error.blocked).toMatchObject({
      reasonCode: 'research_failed',
      retryable: true,
    });
    expect(isAgentRunBlocked(error) && error.message).toContain('检索中断');
    expect((await repo.loadOperation(operationId(TASK_ID, 'agent')))?.status).toBe('running');
    expect(await registryStore.loadResearchSessionV2(SESSION_ID))
      .toMatchObject({ status: 'blocked' });
  });
});

describe('agentAnswerActor · 冻结任务包', () => {
  it('把最近一轮问答对带进任务包，且不把本轮用户消息当成上一轮', async () => {
    await seedCandidates();
    const task = frozenTask(TASK_ID);
    await conversationStore.saveMessage(CONVERSATION_ID, 'user', '上一轮的问题', 'm1', '2026-01-01T00:00:00.000Z');
    await conversationStore.saveMessage(CONVERSATION_ID, 'assistant', '上一轮的答案', 'm2', '2026-01-01T00:00:01.000Z');
    await conversationStore.saveMessage(
      CONVERSATION_ID, 'user', task.request.userMessage, 'm3', '2026-01-01T00:00:02.000Z',
    );

    let seen: AgentDriverInput | null = null;
    const { services } = await servicesWith(async input => {
      seen = input;
      return driverResult({ answerText: '答案。' });
    });
    await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    expect(seen!.packet.lastQaPair).toEqual({ question: '上一轮的问题', answer: '上一轮的答案' });
    expect(seen!.packet.question).toBe('test question');
    expect(seen!.packet.policy.webAllowed).toBe(true);
  });

  it('B2：近期轮次进召回记忆槽（Probe 旁路后的唯一注入口），本轮用户消息按 id 剔除', async () => {
    await seedCandidates();
    const base = frozenTask(TASK_ID);
    const task: FrozenTask = { ...base, request: { ...base.request, userMessageId: 'm3' } };
    await conversationStore.saveMessage(CONVERSATION_ID, 'user', '第一点是什么？', 'm1', '2026-01-01T00:00:00.000Z');
    await conversationStore.saveMessage(CONVERSATION_ID, 'assistant', '第一点是……', 'm2', '2026-01-01T00:00:01.000Z');
    await conversationStore.saveMessage(
      CONVERSATION_ID, 'user', task.request.userMessage, 'm3', '2026-01-01T00:00:02.000Z',
    );

    let seen: AgentDriverInput | null = null;
    const { services, repo } = await servicesWith(async input => {
      seen = input;
      return driverResult({ answerText: '答案。' });
    });
    await repo.saveTask(task); // 覆盖夹具任务，带上 userMessageId
    await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    // messageId 一路带到冻结包：Context Manifest 靠它把每段近期原文追回原始消息
    expect(seen!.packet.recalledMemories.recentTurns).toEqual([
      { role: 'user', content: '第一点是什么？', messageId: 'm1' },
      { role: 'assistant', content: '第一点是……', messageId: 'm2' },
    ]);
    // 上一轮问答从同一份轮次里派生（不再单独查一次库），本轮 user 消息按 id 剔除后不入对
    expect(seen!.packet.lastQaPair).toEqual({ question: '第一点是什么？', answer: '第一点是……' });
    // 没有可用摘要（本会话没写过）时不注入摘要段，不编空壳
    expect(seen!.packet.recalledMemories.summary).toBeUndefined();
  });

  it('窗口裁剪留痕：读到几条/保留几条/砍掉哪几条都进 trace（这一刀在记账单之前）', async () => {
    await seedCandidates();
    const base = frozenTask(TASK_ID);
    const task: FrozenTask = { ...base, request: { ...base.request, userMessageId: 'm5' } };
    await conversationStore.saveMessage(CONVERSATION_ID, 'user', '很久以前的问题', 'm1', '2026-01-01T00:00:00.000Z');
    // 一条顶满预算的旧答案（约 7000 token）：它和它的提问必然被挤出窗口
    await conversationStore.saveMessage(
      CONVERSATION_ID, 'assistant', 'x'.repeat(28000), 'm2', '2026-01-01T00:00:01.000Z',
    );
    await conversationStore.saveMessage(CONVERSATION_ID, 'user', '上一轮的问题', 'm3', '2026-01-01T00:00:02.000Z');
    await conversationStore.saveMessage(CONVERSATION_ID, 'assistant', '上一轮的答案', 'm4', '2026-01-01T00:00:03.000Z');
    await conversationStore.saveMessage(
      CONVERSATION_ID, 'user', task.request.userMessage, 'm5', '2026-01-01T00:00:04.000Z',
    );

    let seen: AgentDriverInput | null = null;
    const { services, repo } = await servicesWith(async input => {
      seen = input;
      return driverResult({ answerText: '答案。' });
    });
    await repo.saveTask(task);
    await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    // 砍掉的是整对（提问 + 答案），不是只砍答案留下一个孤零零的提问
    expect(seen!.packet.recalledMemories.recentTurns.map(t => t.messageId)).toEqual(['m3', 'm4']);
    expect(traceSpy.traceV2AgentLoop).toHaveBeenCalledWith(SESSION_ID, {
      stage: 'recent_turns_trimmed',
      loaded: 4,
      kept: 2,
      dropped: 2,
      droppedMessageIds: ['m1', 'm2'],
    });
  });

  /** 旧主题下的一轮问答 + 覆盖到它的滚动摘要（活跃目标 / 指代 / 可信旧回答各一条） */
  async function seedOldTopicMemory(): Promise<void> {
    const oldEnv = JSON.stringify({ topicRef: 'topic:旧主题', topicLabel: '旧主题' });
    await conversationStore.saveMessage(
      CONVERSATION_ID, 'user', '旧主题的问题', 'old-user', '2026-01-01T00:00:00.000Z', oldEnv,
    );
    // 模拟历史数据：摘要覆盖到 assistant，但旧 assistant 尚未写 env。
    await conversationStore.saveMessage(
      CONVERSATION_ID, 'assistant', '可信旧结论', 'old-assistant', '2026-01-01T00:00:01.000Z',
    );
    await summaryStore.saveRollingSummary({
      conversationId: CONVERSATION_ID,
      version: 1,
      schemaVersion: 1,
      summarizerVersion: 'test',
      status: 'current',
      coveredThroughMessageId: 'old-assistant',
      sourceHash: 'hash',
      state: {
        activeGoal: { text: '继续研究旧主题', sourceMessageId: 'old-user' },
        userProvidedContext: [],
        constraints: [],
        decisions: [],
        referents: [{
          expression: '这个主题', targetRef: 'topic:旧主题', label: '旧主题',
          lastMentionMessageId: 'old-user',
        }],
        priorAnswers: [{
          messageRef: 'old-assistant',
          summary: '可信旧结论',
          evidenceIds: [],
          limitations: [],
          provenance: 'assistant_message',
          validation: 'validated',
          taskIdentityKey: 'old-task-key',
          sourceTaskId: 'old-task',
          outputRef: 'old-assistant',
        }],
        openThreads: [],
        corrections: [],
      },
    }, null);
  }

  /** 人已经切到「新主题」页面上，跑一轮，回吐驱动器看到的冻结包 */
  async function runInNewTopic(): Promise<AgentDriverInput> {
    const task = frozenTask(TASK_ID);
    task.request.focus = {
      currentTopic: { ref: topicRef('proj_new'), label: '新主题' },
    };
    let seen: AgentDriverInput | null = null;
    const { services, repo } = await servicesWith(async input => {
      seen = input;
      return driverResult({ answerText: '新答案。' });
    });
    await repo.saveTask(task);
    await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);
    return seen!;
  }

  /** 冻结包 → 投影后的摘要正文；没产片段时返回 undefined */
  async function digestOf(packet: AgentDriverInput['packet']): Promise<Record<string, unknown> | undefined> {
    const compiled = await sessionSummaryProvider.collect({
      packet,
      taskScope: packet.taskScope,
      knownTopicIds: packet.knownTopicIds,
      currentDateLine: '2026 年 8 月 12 日',
      softBookPreference: false,
    });
    const rendered = compiled.sections[0]?.render;
    if (!rendered) return undefined;
    if (rendered.target !== 'message' || typeof rendered.message.content !== 'string') {
      throw new Error('摘要段应当是一条 user 消息');
    }
    return JSON.parse(rendered.message.content.split('\n')[1]) as Record<string, unknown>;
  }

  it('跨主题时剥离旧 goal/referents，但保留已验证的 prior answer', async () => {
    await seedCandidates();
    await seedOldTopicMemory();

    const seen = await runInNewTopic();

    // 换主题的判定在 actor（envChanged），剥离在 Provider——这里连起来验，
    // 免得两边各自「通过」而拼起来不成立
    expect(seen.packet.recalledMemories.summary?.envChanged).toBe(true);
    const digest = await digestOf(seen.packet);
    expect(digest).not.toHaveProperty('historicalGoal');
    expect(digest).not.toHaveProperty('referents');
    expect(digest?.priorAnswers).toEqual([{
      messageRef: 'old-assistant',
      summary: '可信旧结论',
      evidenceIds: [],
      limitations: [],
    }]);
  });

  it('点击入口：来源消息作 query 召回候选观点，与骨架同一时机冻进任务包', async () => {
    await seedCandidates();
    const base = frozenTask(TASK_ID);
    const task: FrozenTask = {
      ...base,
      request: {
        ...base.request,
        extraction: { topicId: 'p1', sourceMessageIds: ['m1', 'm2'] },
      },
    };
    await conversationStore.saveMessage(CONVERSATION_ID, 'user', '分税制怎么影响地方财政？', 'm1', '2026-01-01T00:00:00.000Z');
    await conversationStore.saveMessage(CONVERSATION_ID, 'assistant', '地方财权上收后靠土地出让金补缺口。', 'm2', '2026-01-01T00:00:01.000Z');
    outlineStub.loadOutlineSkeleton.mockResolvedValueOnce({
      topicId: 'p1',
      outlineVersion: 7,
      chapters: [{
        id: 'ch-1',
        title: '土地财政',
        nodes: [
          { id: 'c-tax', kind: 'claim', text: '分税制重构了央地财权', materials: 2, relations: 0 },
          { id: 'q-1', kind: 'question', text: '出让金占比何时见顶？', materials: 0, relations: 0 },
        ],
      }],
      inbox: [{ id: 'c-loose', kind: 'claim', text: '还没安家的一句判断', materials: 1, relations: 0 }],
    });
    outlineStub.recallSimilarClaims.mockResolvedValueOnce([
      { id: 'c-tax', text: '分税制重构了央地财权', score: 0.82 },
    ]);

    let seen: AgentDriverInput | null = null;
    const { services, repo } = await servicesWith(async input => {
      seen = input;
      return driverResult({ answerText: '答案。' });
    });
    await repo.saveTask(task);
    await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    const [query, pool] = outlineStub.recallSimilarClaims.mock.calls[0];
    expect(query).toContain('分税制怎么影响地方财政？');
    expect(query).toContain('地方财权上收后靠土地出让金补缺口。');
    // 召回池是骨架里的观点（含待整理区），问题节点不进池
    expect(pool.map(item => item.id)).toEqual(['c-tax', 'c-loose']);
    expect(seen!.packet.outline?.candidates).toEqual([
      { id: 'c-tax', text: '分税制重构了央地财权', score: 0.82 },
    ]);
  });

  it('召回不可用（返回 null）时候选整段缺席，不阻断冻结', async () => {
    await seedCandidates();
    const base = frozenTask(TASK_ID);
    const task: FrozenTask = {
      ...base,
      request: { ...base.request, extraction: { topicId: 'p1', sourceMessageIds: ['m1'] } },
    };
    await conversationStore.saveMessage(CONVERSATION_ID, 'user', '分税制怎么影响地方财政？', 'm1', '2026-01-01T00:00:00.000Z');
    outlineStub.loadOutlineSkeleton.mockResolvedValueOnce({
      topicId: 'p1',
      outlineVersion: 7,
      chapters: [{
        id: 'ch-1',
        title: '土地财政',
        nodes: [{ id: 'c-tax', kind: 'claim', text: '分税制重构了央地财权', materials: 2, relations: 0 }],
      }],
      inbox: [],
    });
    outlineStub.recallSimilarClaims.mockResolvedValueOnce(null);

    let seen: AgentDriverInput | null = null;
    const { services, repo } = await servicesWith(async input => {
      seen = input;
      return driverResult({ answerText: '答案。' });
    });
    await repo.saveTask(task);
    await createAgentAnswerActor(services)
      .agentRun({ taskId: TASK_ID, recover: false }, new AbortController().signal);

    expect(seen!.packet.outline?.candidates).toBeUndefined();
    expect(seen!.packet.outline?.skeleton?.outlineVersion).toBe(7);
  });

  it('P1-3：用户点名了范围（explicit）时不按页面环境剥离——人在新主题页上问旧主题也照样召回', async () => {
    await seedCandidates();
    await seedOldTopicMemory();
    // 「把旧主题里的观点综合起来」：范围已由解析定死，用户停在哪一页与该带哪些记忆无关
    scopeStub.mode = 'explicit';

    const seen = await runInNewTopic();

    expect(seen.packet.recalledMemories.summary?.envChanged).toBe(false);
    const digest = await digestOf(seen.packet);
    expect(digest).toHaveProperty('historicalGoal');
    expect(digest?.referents).toHaveLength(1);
  });
});
