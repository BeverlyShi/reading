/**
 * citationPromotion.test.ts — research/citationPromotion.ts（BEV-373）
 *
 * mock 手法同 readPage.test.ts：agentDb() 换 node:sqlite 后端跑真实迁移，registry/evidence
 * 依赖走真实 registryStore 函数，验证「解析 → 校验 → 幂等晋升」链路本身。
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

import { registryStore, conversationStore } from '../persistence';
import { validateAndPromoteCitations, type CitationPromotionRegistryDeps } from '../research/citationPromotion';
import { executeReadPage, type ReadPageDeps } from '../research/tools/readPage';
import { AGENT_V2_SCHEMA_VERSION, type ResearchSessionV2, type SearchCandidateRecord } from '../protocol';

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

const CONVERSATION_ID = 'conv-1';

async function seedSession(
  sessionId: string,
  opts: { sourceConstraintMode?: 'none' | 'book_only' } = {},
): Promise<ResearchSessionV2> {
  await conversationStore.createConversation({ id: CONVERSATION_ID });
  const contract = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: 'q',
    resolvedScope: { status: 'none' as const },
    sourceConstraint: { mode: opts.sourceConstraintMode ?? 'none' },
    answerRequirements: [],
  };
  const budgetLimits = { searchCalls: 10, pageReads: 5 };
  await registryStore.createResearchSessionV2({
    researchSessionId: sessionId,
    taskId: `task-${sessionId}`,
    conversationId: CONVERSATION_ID,
    contract,
    budgetLimits,
  });
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: sessionId,
    taskId: `task-${sessionId}`,
    conversationId: CONVERSATION_ID,
    status: 'active',
    contract,
    budgetLimits,
    elapsedMs: 0,
  };
}

async function seedCandidate(
  sessionId: string,
  opts: { actionId: string; sourceType?: 'book' | 'web'; citable?: boolean },
): Promise<SearchCandidateRecord> {
  await registryStore.insertAttempt({
    actionId: opts.actionId,
    researchSessionId: sessionId,
    turnIndex: 0,
    tool: opts.sourceType === 'book' ? 'search_books' : 'search_web',
    query: 'q',
    queryFingerprint: `fp:${opts.actionId}`,
    targetRefs: [],
    status: 'completed',
  });
  const sourceType = opts.sourceType ?? 'web';
  return registryStore.registerCandidate({
    candidateRef: `cand-${opts.actionId}`,
    actionId: opts.actionId,
    researchSessionId: sessionId,
    sourceType,
    citable: opts.citable ?? true,
    resultId: `res:${sourceType}:${opts.actionId}`,
    // BEV-378 P0：引文验真有最小长度闸（MIN_VERIFIABLE_QUOTE_CHARS），候选正文要够长
    snippet: `候选正文-${opts.actionId}：这是用于逐字引文验真的材料原文片段`,
    sourceFacts: sourceType === 'book'
      ? { bookTitle: '测试书籍' }
      : { url: `https://example.com/${opts.actionId}`, title: '示例标题' },
  });
}

function makeDeps(): CitationPromotionRegistryDeps {
  return {
    candidateByAlias: registryStore.candidateByAlias,
    evidenceByCandidateRef: registryStore.evidenceByCandidateRef,
    insertEvidenceV2: registryStore.insertEvidenceV2,
  };
}

describe('validateAndPromoteCitations · 逐字引文验真（BEV-378 P0）', () => {
  it('引文抄自邻接上下文（未登记文本）→ quote_unverified，零晋升副作用', async () => {
    const session = await seedSession('cp-v1');
    const candidate = await seedCandidate('cp-v1', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
        // 该文本在任何已登记候选里都不存在——模拟模型把 contextText 里的句子抄进答案
        citationQuotes: [{ alias, quote: '这段话来自邻接 chunk，并没有被登记为候选' }],
      },
      makeDeps(),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toHaveLength(1);
    expect(outcome.issues[0]).toMatchObject({ alias, code: 'quote_unverified' });
    expect(outcome.citations).toEqual([]);
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('完全没给 citationQuotes（fail closed）→ quote_missing，不发布', async () => {
    const session = await seedSession('cp-v2');
    const candidate = await seedCandidate('cp-v2', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
      },
      makeDeps(),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0]).toMatchObject({ alias, code: 'quote_missing' });
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('Evidence.quote 落的是模型声明的逐字引文，不再是整段 snippet', async () => {
    const session = await seedSession('cp-v3');
    const candidate = await seedCandidate('cp-v3', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    // 取 snippet 的一个真子串作为「模型实际依据的那几句」，长度需过最小长度闸
    const quote = '这是用于逐字引文验真的材料原文片段';

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
        citationQuotes: [{ alias, quote }],
      },
      makeDeps(),
    );

    expect(outcome.ok).toBe(true);
    const evidence = await registryStore.evidenceByCandidateRef(
      candidate.researchSessionId,
      candidate.candidateRef,
    );
    expect(evidence?.payload.quote).toBe(quote);
    expect(evidence?.payload.quote).not.toBe(candidate.snippet);
  });

  it('repair 换了引文后重新晋升 → 同一条 Evidence 的 quote 被刷新，不留首轮旧引文', async () => {
    const session = await seedSession('cp-v5');
    const candidate = await seedCandidate('cp-v5', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const base = {
      sessionId: session.researchSessionId,
      conversationId: CONVERSATION_ID,
      contract: session.contract,
      answerDraft: `结论如此。[[cite:${alias}]]`,
    };

    // 第一轮：needs_review 前的晋升，落引文 A
    const quoteA = '候选正文-a-1：这是用于逐字引文验真的材料原文片段';
    const first = await validateAndPromoteCitations({ ...base, citationQuotes: [{ alias, quote: quoteA }] }, deps);
    expect(first.ok).toBe(true);

    // Reviewer blocking → repair 为同一候选换成引文 B，再次过闸
    const quoteB = '这是用于逐字引文验真的材料原文片段';
    const second = await validateAndPromoteCitations(
      { ...base, answerDraft: `修复后的结论。[[cite:${alias}]]`, citationQuotes: [{ alias, quote: quoteB }] },
      deps,
    );
    expect(second.ok).toBe(true);

    // 仍然只有一条 Evidence（幂等键不变），但 quote 必须是最新那条——否则终稿按 B 重写、
    // 用户点开却跳到 A 那几句，正是引用验真要消灭的「答案说的和引用给的不是同一段」。
    const all = await registryStore.evidenceForSession(session.researchSessionId);
    expect(all).toHaveLength(1);
    expect(all[0].payload.quote).toBe(quoteB);
    expect(second.citations[0].evidenceId).toBe(first.citations[0].evidenceId);
  });

  it('别名本身非法时只报别名问题，不叠加验真问题（避免误导 repair）', async () => {
    const session = await seedSession('cp-v4');
    await seedCandidate('cp-v4', { actionId: 'a-1' });

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: '结论如此。[[cite:src_999]]',
        citationQuotes: [{ alias: 'src_999', quote: '随便什么' }],
      },
      makeDeps(),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues.map(i => i.code)).toEqual(['unknown_alias']);
  });
});

describe('validateAndPromoteCitations · 合法引用晋升', () => {
  it('单个合法引用：Evidence 落库，payload 与 candidate 真值逐字段一致', async () => {
    const session = await seedSession('cp-1');
    const candidate = await seedCandidate('cp-1', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
        citationQuotes: [{ alias, quote: candidate.snippet }],
      },
      deps,
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.issues).toEqual([]);
    expect(outcome.citations).toHaveLength(1);
    expect(outcome.citations[0].alias).toBe(alias);
    expect(outcome.citations[0].candidateRef).toBe(candidate.candidateRef);

    const evidence = await registryStore.evidenceByCandidateRef(
      candidate.researchSessionId,
      candidate.candidateRef,
    );
    expect(evidence).not.toBeNull();
    expect(evidence?.payload.quote).toBe(candidate.snippet);
    // BEV-378：web 候选晋升时把 origin 一并写进 sourceFacts（渲染层判断出处诚实标注的依据）；
    // seedCandidate 默认 sourceType 'web'，candidate.origin 未显式设置时按 'search' 语义处理。
    expect(evidence?.payload.sourceFacts).toEqual({ ...candidate.sourceFacts, origin: candidate.origin ?? 'search' });
    expect(evidence?.payload.aliasOrdinal).toBe(candidate.aliasOrdinal);
    expect(evidence?.id).toBe(outcome.citations[0].evidenceId);
  });

  it('重放同一 answerDraft：不重复创建 Evidence，已晋升 alias 复用同一 evidenceId', async () => {
    const session = await seedSession('cp-2');
    const candidate = await seedCandidate('cp-2', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const input = {
      sessionId: session.researchSessionId,
      conversationId: CONVERSATION_ID,
      contract: session.contract,
      answerDraft: `结论如此。[[cite:${alias}]]`,
      citationQuotes: [{ alias, quote: candidate.snippet }],
    };

    const first = await validateAndPromoteCitations(input, deps);
    const second = await validateAndPromoteCitations(input, deps);

    expect(first.citations[0].evidenceId).toBe(second.citations[0].evidenceId);
    const all = await registryStore.evidenceForSession(session.researchSessionId);
    expect(all).toHaveLength(1);
  });

  it('正文多次引用同一 alias：citations 去重，按首次出现顺序', async () => {
    const session = await seedSession('cp-3');
    const candidate = await seedCandidate('cp-3', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `第一句。[[cite:${alias}]] 第二句也引用同一处。[[cite:${alias}]]`,
        citationQuotes: [{ alias, quote: candidate.snippet }],
      },
      deps,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.citations).toHaveLength(1);
  });
});

describe('validateAndPromoteCitations · 非法引用：零晋升副作用', () => {
  it('引用不存在的别名 → unknown_alias，不晋升任何证据', async () => {
    const session = await seedSession('cp-4');
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: '结论如此。[[cite:src_999]]',
      },
      deps,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.citations).toEqual([]);
    expect(outcome.issues).toEqual([
      { alias: 'src_999', code: 'unknown_alias', message: expect.any(String) },
    ]);
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('引用 citable=false 的别名 → not_citable，不晋升', async () => {
    const session = await seedSession('cp-5');
    const candidate = await seedCandidate('cp-5', { actionId: 'a-1', citable: false });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
      },
      deps,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0].code).toBe('not_citable');
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('book_only 约束下引用网页来源 → source_forbidden，不晋升', async () => {
    const session = await seedSession('cp-6', { sourceConstraintMode: 'book_only' });
    const candidate = await seedCandidate('cp-6', { actionId: 'a-1', sourceType: 'web', citable: true });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
      },
      deps,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0].code).toBe('source_forbidden');
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('残缺引用标记 → malformed，不晋升', async () => {
    const session = await seedSession('cp-7');
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: '结论如此。[[cite:src_1',
      },
      deps,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0].code).toBe('malformed');
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('BEV-368 E2：疑似引用标记（括号+空格无冒号）→ malformed_citation，message 含原文与正确格式', async () => {
    const session = await seedSession('cp-7b');
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: '结论如此。[cite src_1]',
      },
      deps,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toEqual([
      {
        alias: 'src_1',
        code: 'malformed_citation',
        message: '检测到疑似引用标记 "[cite src_1]"，合法格式为 [[cite:src_1]]。',
      },
    ]);
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('一个合法一个非法混合引用：整体失败，合法的那个也不被晋升', async () => {
    const session = await seedSession('cp-8');
    const candidate = await seedCandidate('cp-8', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `合法引用[[cite:${alias}]]，非法引用[[cite:src_999]]。`,
      },
      deps,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.citations).toEqual([]);
    expect(await registryStore.evidenceByCandidateRef(
      candidate.researchSessionId,
      candidate.candidateRef,
    )).toBeNull();
  });
});

describe('validateAndPromoteCitations · dryRun（BEV-377 P1-3）', () => {
  it('合法引用 + dryRun：校验通过、citations 照常返回，但不落库', async () => {
    const session = await seedSession('cp-10');
    const candidate = await seedCandidate('cp-10', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
        citationQuotes: [{ alias, quote: candidate.snippet }],
      },
      deps,
      { dryRun: true },
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.citations).toHaveLength(1);
    expect(outcome.citations[0].alias).toBe(alias);
    expect(await registryStore.evidenceForSession(session.researchSessionId)).toEqual([]);
  });

  it('非法引用 + dryRun：报错形状与非 dryRun 完全一致', async () => {
    const session = await seedSession('cp-11');
    const deps = makeDeps();

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: '结论如此。[[cite:src_999]]',
      },
      deps,
      { dryRun: true },
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toEqual([
      { alias: 'src_999', code: 'unknown_alias', message: expect.any(String) },
    ]);
  });

  it('dryRun 下 insertEvidenceV2 未被调用', async () => {
    const session = await seedSession('cp-12');
    const candidate = await seedCandidate('cp-12', { actionId: 'a-1' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const insertEvidenceV2 = vi.fn(registryStore.insertEvidenceV2);
    const deps: CitationPromotionRegistryDeps = { ...makeDeps(), insertEvidenceV2 };

    await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `结论如此。[[cite:${alias}]]`,
        citationQuotes: [{ alias, quote: candidate.snippet }],
      },
      deps,
      { dryRun: true },
    );

    expect(insertEvidenceV2).not.toHaveBeenCalled();
  });
});

describe('集成：摘要 → read_page → passage → 引用晋升', () => {
  it('citable=false 摘要经 read_page 产出 citable=true passage，引用后成功晋升', async () => {
    const session = await seedSession('cp-9', {});
    session.contract.resolvedQuestion = '光合作用的过程是什么？';
    await registryStore.insertAttempt({
      actionId: 'search-1',
      researchSessionId: session.researchSessionId,
      turnIndex: 0,
      tool: 'search_web',
      query: '光合作用',
      queryFingerprint: 'fp-search-1',
      targetRefs: [],
      status: 'completed',
    });
    const summaryCandidate = await registryStore.registerCandidate({
      candidateRef: 'cand-summary',
      actionId: 'search-1',
      researchSessionId: session.researchSessionId,
      sourceType: 'web',
      citable: false,
      resultId: 'res:web:https://example.com/photosynthesis',
      snippet: '摘要正文',
      sourceFacts: { url: 'https://example.com/photosynthesis', title: '光合作用简介' },
    });
    const summaryAlias = `src_${summaryCandidate.aliasOrdinal}`;

    const readPageDeps: ReadPageDeps = {
      registry: {
        candidateByAlias: registryStore.candidateByAlias,
        attemptById: registryStore.attemptById,
        insertAttempt: registryStore.insertAttempt,
        settleAttempt: registryStore.settleAttempt,
        registerCandidate: registryStore.registerCandidate,
        candidatesByAction: registryStore.candidatesByAction,
        completedReadPageAttemptByUrl: registryStore.completedReadPageAttemptByUrl,
        deriveBudgetState: registryStore.deriveBudgetState,
      },
      readWebpage: async () => ({
        content: [
          '光合作用是植物利用光能将二氧化碳和水转化为有机物并释放氧气的过程，'
            + '这一过程主要发生在叶绿体中，光合作用效率受光照强度和温度影响很大。',
          '这道菜的做法并不复杂，先将食材切块焯水，再下锅翻炒调味即可，关键是掌握好火候。',
        ].join('\n\n'),
        truncated: false,
      }),
    };
    const readResult = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias: summaryAlias }, ordinal: 1 } },
      readPageDeps,
    );
    expect(readResult.status).toBe('ok');
    expect(readResult.candidates[0].citable).toBe(true);
    const passageAlias = readResult.candidates[0].alias;

    const outcome = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: CONVERSATION_ID,
        contract: session.contract,
        answerDraft: `光合作用发生在叶绿体中。[[cite:${passageAlias}]]`,
        citationQuotes: [{ alias: passageAlias, quote: readResult.candidates[0].snippet }],
      },
      makeDeps(),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.citations).toHaveLength(1);
    expect(outcome.citations[0].alias).toBe(passageAlias);
  });
});
