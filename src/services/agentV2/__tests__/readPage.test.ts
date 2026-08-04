/**
 * readPage.test.ts — research/tools/readPage.ts（BEV-373）
 *
 * mock 手法同 toolExecutor.test.ts：agentDb() 换 node:sqlite 后端跑真实迁移，registry 依赖
 * 走真实 registryStore 函数；readWebpage 用桩，隔离出 read_page 门禁/幂等/抽取/登记链路
 * 本身的正确性。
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
import { executeReadPage, type ReadPageDeps, type ReadWebpageResult } from '../research/tools/readPage';
import { actionIdFor } from '../research/actionId';
import { canonicalizeUrl } from '../research/tools/canonicalUrl';
import {
  AGENT_V2_SCHEMA_VERSION,
  type ResearchBudgetLimits,
  type ResearchSessionV2,
  type SearchCandidateRecord,
} from '../protocol';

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

const RELEVANT_PARAGRAPH = '光合作用是植物利用光能将二氧化碳和水转化为有机物并释放氧气的过程，'
  + '这一过程主要发生在叶绿体中，光合作用效率受光照强度和温度影响很大。';
const IRRELEVANT_PARAGRAPH = '这道菜的做法并不复杂，先将食材切块焯水，再下锅翻炒调味即可，'
  + '关键是掌握好火候，避免炒糊影响口感。';

const PAGE_WITH_RELEVANT_CONTENT = [RELEVANT_PARAGRAPH, IRRELEVANT_PARAGRAPH].join('\n\n');

async function seedSession(
  sessionId: string,
  opts: { budgetLimits?: ResearchBudgetLimits; resolvedQuestion?: string } = {},
): Promise<ResearchSessionV2> {
  await conversationStore.createConversation({ id: `conv-${sessionId}` });
  const contract = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: opts.resolvedQuestion ?? '光合作用的过程是什么？',
    resolvedScope: { status: 'none' as const },
    sourceConstraint: { mode: 'none' as const },
    answerRequirements: [],
  };
  const budgetLimits = opts.budgetLimits ?? { searchCalls: 10, pageReads: 5 };
  await registryStore.createResearchSessionV2({
    researchSessionId: sessionId,
    taskId: `task-${sessionId}`,
    conversationId: `conv-${sessionId}`,
    contract,
    budgetLimits,
  });
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: sessionId,
    taskId: `task-${sessionId}`,
    conversationId: `conv-${sessionId}`,
    status: 'active',
    contract,
    budgetLimits,
    elapsedMs: 0,
  };
}

/** 造一条 search_web 的 completed attempt + 对应候选（默认 citable=true 的检索摘要，origin=search） */
async function seedCandidate(
  sessionId: string,
  opts: {
    actionId: string;
    url?: string;
    title?: string;
    query?: string;
    sourceType?: 'book' | 'web';
    citable?: boolean;
    origin?: 'search' | 'read_page';
  },
): Promise<SearchCandidateRecord> {
  await registryStore.insertAttempt({
    actionId: opts.actionId,
    researchSessionId: sessionId,
    turnIndex: 0,
    tool: opts.sourceType === 'book' ? 'search_books' : 'search_web',
    query: opts.query ?? '光合作用',
    queryFingerprint: `fp:${opts.actionId}`,
    targetRefs: [],
    status: 'completed',
  });
  const sourceType = opts.sourceType ?? 'web';
  const sourceFacts = sourceType === 'book'
    ? { bookTitle: '测试书籍', chapterTitle: '第一章' }
    : { url: opts.url ?? 'https://example.com/a', title: opts.title ?? '示例标题' };
  return registryStore.registerCandidate({
    candidateRef: `cand-${opts.actionId}`,
    actionId: opts.actionId,
    researchSessionId: sessionId,
    sourceType,
    citable: opts.citable ?? true,
    resultId: sourceType === 'web' ? `res:web:${opts.url ?? 'https://example.com/a'}` : `res:book:b1:c1`,
    snippet: '候选摘要正文',
    sourceFacts,
    ...(sourceType === 'web' ? { origin: opts.origin ?? 'search' } : {}),
  });
}

function makeDeps(readWebpage?: (url: string) => Promise<ReadWebpageResult | null>): ReadPageDeps {
  return {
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
    readWebpage: readWebpage ?? (async () => ({ content: PAGE_WITH_RELEVANT_CONTENT, truncated: false })),
  };
}

describe('executeReadPage · 门禁', () => {
  it('alias 不存在 → not_readable，落 rejected attempt', async () => {
    const session = await seedSession('rp-1');
    const deps = makeDeps();
    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias: 'src_99' }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'rejected', rejection: { code: 'not_readable' } });
    // BEV-368 P1-3：候选真的不存在（跨 session/编造别名）→ 维持通用文案
    expect(result.rejection?.message).toBe(
      '该别名不可读取——只有尚未读取过正文的网页检索摘要才能调用 read_page（书内片段与已读页产出的别名无需、也不能再读）。',
    );

    const actionId = actionIdFor('rp-1', 1, 'read_page', { alias: 'src_99' }, 1);
    const attempt = await registryStore.attemptById('rp-1', actionId);
    expect(attempt?.status).toBe('rejected');
    expect(attempt?.errorCode).toBe('not_readable');
  });

  it('alias 参数缺失/解析失败 → not_readable，消息说明参数格式要求（BEV-368 P1-3）', async () => {
    const session = await seedSession('rp-1b');
    const deps = makeDeps();
    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: {}, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'rejected', rejection: { code: 'not_readable' } });
    expect(result.rejection?.message).toContain('read_page 需要 alias 参数');
    expect(result.rejection?.message).toContain('src_3');
  });

  it('别名指向 book 候选 → not_readable，消息指向直接引用（BEV-368 P1-3）', async () => {
    const session = await seedSession('rp-2');
    const candidate = await seedCandidate('rp-2', { actionId: 'a-book', sourceType: 'book', citable: true });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'rejected', rejection: { code: 'not_readable' } });
    expect(result.rejection?.message).toBe(
      `该别名是书内片段，直接引用即可，请在答案中用 [[cite:${alias}]] 标注，无需（也不能）再读取。`,
    );
  });

  it('别名指向已是 read_page 产物（origin=read_page）的网页段落 → not_readable，消息指向直接引用（BEV-378）', async () => {
    const session = await seedSession('rp-3');
    const candidate = await seedCandidate('rp-3', { actionId: 'a-web-citable', origin: 'read_page' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'rejected', rejection: { code: 'not_readable' } });
    expect(result.rejection?.message).toBe(
      `该别名已是读页产物，直接引用即可，请在答案中用 [[cite:${alias}]] 标注，无需（也不能）再读取。`,
    );
  });

  it('别名 origin 缺省（历史数据/未落 origin）的网页摘要 → 可读（BEV-378：undefined 按 search 语义处理）', async () => {
    const session = await seedSession('rp-3b');
    await registryStore.insertAttempt({
      actionId: 'a-legacy',
      researchSessionId: 'rp-3b',
      turnIndex: 0,
      tool: 'search_web',
      query: '光合作用',
      queryFingerprint: 'fp:a-legacy',
      targetRefs: [],
      status: 'completed',
    });
    // 直接绕过 seedCandidate（它默认会填 origin），模拟历史落库数据没有 origin 列的情况
    const candidate = await registryStore.registerCandidate({
      candidateRef: 'cand-a-legacy',
      actionId: 'a-legacy',
      researchSessionId: 'rp-3b',
      sourceType: 'web',
      citable: true,
      resultId: 'res:web:https://example.com/legacy',
      snippet: '历史候选摘要正文',
      sourceFacts: { url: 'https://example.com/legacy', title: '历史标题' },
    });
    expect(candidate.origin).toBeUndefined();
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result.status).toBe('ok');
  });

  it('预算耗尽 → budget_exhausted，且不扣预算', async () => {
    const session = await seedSession('rp-4', { budgetLimits: { searchCalls: 10, pageReads: 0 } });
    const candidate = await seedCandidate('rp-4', { actionId: 'a-web', url: 'https://example.com/x' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'rejected', rejection: { code: 'budget_exhausted' } });

    const budget = await registryStore.deriveBudgetState('rp-4');
    expect(budget.spentPageReads).toBe(0);
  });
});

describe('executeReadPage · duplicate_url', () => {
  it('第二次读同页（utm 变体 URL）→ rejected(duplicate_url)，返回既有段落，不扣预算', async () => {
    const session = await seedSession('rp-5');
    const candidate1 = await seedCandidate('rp-5', {
      actionId: 'a-1', url: 'https://example.com/article?utm_source=x',
    });
    const alias1 = `src_${candidate1.aliasOrdinal}`;
    const deps = makeDeps();

    const first = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias: alias1 }, ordinal: 1 } },
      deps,
    );
    expect(first.status).toBe('ok');
    expect(first.candidates.length).toBeGreaterThan(0);
    expect(first.budgetRemaining.pageReads).toBe(4);

    const candidate2 = await seedCandidate('rp-5', {
      actionId: 'a-2', url: 'https://example.com/article',
    });
    const alias2 = `src_${candidate2.aliasOrdinal}`;

    const second = await executeReadPage(
      { session, turnIndex: 2, call: { toolUseId: 'tu-2', input: { alias: alias2 }, ordinal: 1 } },
      deps,
    );
    expect(second.status).toBe('ok');
    expect(second.rejection?.code).toBe('duplicate_url');
    expect(second.candidates).toEqual(first.candidates);
    // 未扣第二次预算：仍是 4，而不是 3
    expect(second.budgetRemaining.pageReads).toBe(4);

    const actionId2 = actionIdFor('rp-5', 2, 'read_page', { url: canonicalizeUrl('https://example.com/article') }, 1);
    const attempt2 = await registryStore.attemptById('rp-5', actionId2);
    expect(attempt2?.status).toBe('rejected');
    expect(attempt2?.errorCode).toBe('duplicate_url');
  });
});

describe('executeReadPage · 失败分类', () => {
  it('超时/取消 → timeout', async () => {
    const session = await seedSession('rp-6');
    const candidate = await seedCandidate('rp-6', { actionId: 'a-1', url: 'https://example.com/timeout' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const controller = new AbortController();
    controller.abort();

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
      controller.signal,
    );
    expect(result).toMatchObject({ status: 'failed', rejection: { code: 'timeout' } });

    const actionId = actionIdFor('rp-6', 1, 'read_page', { url: 'https://example.com/timeout' }, 1);
    const attempt = await registryStore.attemptById('rp-6', actionId);
    expect(attempt?.status).toBe('failed');
    expect(attempt?.errorCode).toBe('timeout');
  });

  it('readWebpage 返回 null → fetch_failed', async () => {
    const session = await seedSession('rp-7');
    const candidate = await seedCandidate('rp-7', { actionId: 'a-1', url: 'https://example.com/null' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps(async () => null);

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'failed', rejection: { code: 'fetch_failed' } });
  });

  it('正文 trim 为空 → empty_content', async () => {
    const session = await seedSession('rp-8');
    const candidate = await seedCandidate('rp-8', { actionId: 'a-1', url: 'https://example.com/empty' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps(async () => ({ content: '   ', truncated: false }));

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'failed', rejection: { code: 'empty_content' } });
  });

  it('零相关段落 → empty(no_relevant_passage)', async () => {
    const session = await seedSession('rp-9', { resolvedQuestion: '光合作用的过程是什么？' });
    const candidate = await seedCandidate('rp-9', { actionId: 'a-1', url: 'https://example.com/irrelevant' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps(async () => ({ content: IRRELEVANT_PARAGRAPH, truncated: false }));

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'empty', rejection: { code: 'no_relevant_passage' } });

    const actionId = actionIdFor(
      'rp-9', 1, 'read_page', { url: canonicalizeUrl('https://example.com/irrelevant') }, 1,
    );
    const attempt = await registryStore.attemptById('rp-9', actionId);
    expect(attempt?.status).toBe('empty');
    expect(attempt?.errorCode).toBe('no_relevant_passage');
  });
});

describe('executeReadPage · 幂等恢复', () => {
  it('同 turnIndex 重放 → 同 actionId、预算只扣一次、candidateRef/alias 不变', async () => {
    const session = await seedSession('rp-10');
    const candidate = await seedCandidate('rp-10', { actionId: 'a-1', url: 'https://example.com/replay' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();
    const call = { toolUseId: 'tu-1', input: { alias }, ordinal: 1 };

    const first = await executeReadPage({ session, turnIndex: 1, call }, deps);
    const second = await executeReadPage({ session, turnIndex: 1, call }, deps);

    expect(first.status).toBe('ok');
    expect(second.status).toBe('ok');
    expect(second.candidates).toEqual(first.candidates);

    const budget = await registryStore.deriveBudgetState('rp-10');
    expect(budget.spentPageReads).toBe(1);
  });
});

describe('executeReadPage · 成功路径', () => {
  it('产出新的 citable=true 段落候选，摘要候选本身不被原地修改', async () => {
    const session = await seedSession('rp-11');
    const candidate = await seedCandidate('rp-11', {
      actionId: 'a-1', url: 'https://example.com/success', title: '光合作用简介',
    });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps();

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result.status).toBe('ok');
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0].citable).toBe(true);
    expect(result.candidates[0].origin).toBe('read_page');
    expect(result.candidates[0].alias).not.toBe(alias);

    const original = await registryStore.candidateByAlias('rp-11', candidate.aliasOrdinal);
    // BEV-378：检索摘要本身已恒 citable=true，原地不被修改的是 origin（仍是 'search'，
    // 而不是 read_page 产出段落带的 'read_page'）
    expect(original?.citable).toBe(true);
    expect(original?.origin).toBe('search');

    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/cand_/);
    expect(serialized).not.toContain('actionId');
  });
});

describe('executeReadPage · 质量闸（extraction_junk，BEV-378）', () => {
  const NAV_MENU_CONTENT = [
    '首页',
    '新闻',
    '财经',
    '科技',
    '体育',
    '娱乐',
    '关于我们',
    '联系方式',
    '隐私政策',
    '用户协议',
    '帮助中心',
    '意见反馈',
  ].join('\n');

  it('导航菜单样文本 → settle failed(extraction_junk)，不登记候选', async () => {
    const session = await seedSession('rp-12');
    const candidate = await seedCandidate('rp-12', { actionId: 'a-1', url: 'https://example.com/nav' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps(async () => ({ content: NAV_MENU_CONTENT, truncated: false }));

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result).toMatchObject({ status: 'failed', rejection: { code: 'extraction_junk' } });
    expect(result.candidates).toHaveLength(0);

    const actionId = actionIdFor('rp-12', 1, 'read_page', { url: 'https://example.com/nav' }, 1);
    const attempt = await registryStore.attemptById('rp-12', actionId);
    expect(attempt?.status).toBe('failed');
    expect(attempt?.errorCode).toBe('extraction_junk');
    expect(await registryStore.candidatesByAction('rp-12', actionId)).toHaveLength(0);
  });

  it('正常正文 → 照常登记候选（质量闸不误伤真实段落）', async () => {
    const session = await seedSession('rp-13');
    const candidate = await seedCandidate('rp-13', { actionId: 'a-1', url: 'https://example.com/normal' });
    const alias = `src_${candidate.aliasOrdinal}`;
    const deps = makeDeps(async () => ({ content: PAGE_WITH_RELEVANT_CONTENT, truncated: false }));

    const result = await executeReadPage(
      { session, turnIndex: 1, call: { toolUseId: 'tu-1', input: { alias }, ordinal: 1 } },
      deps,
    );
    expect(result.status).toBe('ok');
    expect(result.candidates.length).toBeGreaterThan(0);
  });
});
