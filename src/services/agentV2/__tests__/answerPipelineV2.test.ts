/**
 * answerPipelineV2.test.ts — 状态机层：v2 终端作答闸门链路（BEV-376）
 *
 * mock 手法同 loopDriver.test.ts：agentDb() 换 node:sqlite 内存后端跑真实迁移，
 * registry 走真实持久层（answerActorsV2.ts 直接调 persistence/registryStore.ts）；
 * AgentRepository（task/operation）用 InMemoryAgentRepository；researcherLoop 与
 * answerV2（Reviewer/Repair 模型调用）都用按调用顺序出牌的桩，不打网络。
 *
 * v1 链路（services.researcherLoop 不装配）不在本文件覆盖——回归由既有
 * workflowMachine.test.ts / recovery.test.ts 等全量测试保证不受影响。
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

import { createAgentWorkflowMachine } from '../workflowMachine';
import { operationId } from '../operation';
import { registryStore, conversationStore } from '../persistence';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { frozenTask } from '../testing/fixtures';
import { noopAgentEventSink, type AgentWorkflowServices, type AnswerServiceV2 } from '../services';
import type { ResearcherLoopService } from '../research/loopDriver';
import type { ComposeV2Input } from '../answer/composeServiceV2';
import type { ReviewV2Citation } from '../answer/reviewPayloadV2';
import {
  AGENT_V2_SCHEMA_VERSION,
  type AnswerRepairOutput,
  type ResearcherLoopOutcome,
  type CitationQuote,
  type SearchCandidateRecord,
  type SemanticReviewResult,
  type SubmissionOrigin,
  type TaskContract,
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

const TASK_ID = 'task-1';
const CONVERSATION_ID = 'conversation-1';
const RESEARCH_SESSION_ID = `research:${TASK_ID}`;

const CONTRACT: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: '作者为什么反对经验主义？',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};

/**
 * BEV-378 P0：候选正文要够长——引文验真有最小长度闸（MIN_VERIFIABLE_QUOTE_CHARS），
 * 过短的引文对任何材料都成立、验真形同虚设，会被判 quote_too_short。
 */
function snippetOf(ordinal: number): string {
  return `snippet-${ordinal}·这是第 ${ordinal} 条候选材料的正文片段，用于逐字引文验真`;
}

function bookCandidate(ordinal: number): Omit<SearchCandidateRecord, 'aliasOrdinal'> {
  return {
    candidateRef: `cand_book_${ordinal}`,
    actionId: `action-${ordinal}`,
    researchSessionId: RESEARCH_SESSION_ID,
    sourceType: 'book',
    citable: true,
    snippet: snippetOf(ordinal),
    sourceFacts: { bookRef: 'book:b1', bookTitle: '活着', cfiStart: 'epubcfi(/6/4)' },
  };
}

/**
 * BEV-378 P0：引文依据。本文件所有候选都出自 bookCandidate(n)，snippet 恒为 snippetOf(n)，
 * 所以「模型逐字复制了材料原文」等价于 quote === snippetOf(n)，验真必过。
 */
function quotes(...ordinals: number[]): CitationQuote[] {
  return ordinals.map(n => ({ alias: `src_${n}`, quote: snippetOf(n) }));
}

/**
 * researcherLoop 桩：run()/resume() 第一次调用时把会话种进真实 SQLite 登记簿
 * （answer_pending 状态 + 候选证据），随后按脚本吐出 ResearcherLoopOutcome——
 * 状态机与 answerActorsV2.ts 完全按生产路径驱动，只是模型调用被替身接管。
 */
function makeLoopStub(opts: {
  candidates?: Array<Omit<SearchCandidateRecord, 'aliasOrdinal'>>;
  contract?: TaskContract;
  outcome: ResearcherLoopOutcome;
  /**
   * P0-4b（BEV-368 §8.5）：真实 loopLand.ts 的 landSubmitAnswer 在切 answer_pending 前原子
   * 写入 submission_origin（见 markAnswerPending）；本桩绕过了完整研究环，直接模拟这一步的
   * 落库结果。缺省 'legacy_researcher'（WP-12 值域改名，落库字面量仍是 'researcher'）——
   * 本文件绝大多数用例都在模拟"模型正常 submit_answer"。需要模拟老会话（该列 NULL）时传
   * undefined，此时 submissionOriginOf 会退回扫描 transcript（本桩不写 transcript，故进一步
   * 兜底 system_fallback，见 answerActorsV2.ts）。
   */
  submissionOrigin?: SubmissionOrigin | undefined;
}): ResearcherLoopService {
  let seeded = false;
  async function seed() {
    if (seeded) return;
    seeded = true;
    await conversationStore.createConversation({ id: CONVERSATION_ID });
    await registryStore.createResearchSessionV2({
      researchSessionId: RESEARCH_SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      contract: opts.contract ?? CONTRACT,
      budgetLimits: { searchCalls: 8, pageReads: 4 },
    });
    for (const candidate of opts.candidates ?? []) {
      // agent_search_candidates.action_id 有 FK 引用 agent_search_attempts，先补一条
      // 已完成的检索认领记录（幂等：同 actionId 重复 insertAttempt 是 ON CONFLICT DO NOTHING）。
      await registryStore.insertAttempt({
        actionId: candidate.actionId,
        researchSessionId: RESEARCH_SESSION_ID,
        turnIndex: 0,
        tool: candidate.sourceType === 'book' ? 'search_books' : 'search_web',
        query: 'q',
        queryFingerprint: `fp:${candidate.actionId}`,
        targetRefs: [],
        status: 'completed',
      });
      await registryStore.registerCandidate(candidate);
    }
    if (opts.outcome.kind === 'answer_submitted') {
      if (opts.submissionOrigin === undefined && 'submissionOrigin' in opts) {
        // 显式传 undefined：模拟老会话，只做普通状态迁移，不落 submission_origin 列。
        await registryStore.setSessionStatusV2(RESEARCH_SESSION_ID, 'answer_pending');
      } else {
        await registryStore.markAnswerPending(RESEARCH_SESSION_ID, opts.submissionOrigin ?? 'legacy_researcher');
      }
    }
  }
  return {
    async run() { await seed(); return opts.outcome; },
    async resume() { await seed(); return opts.outcome; },
    async cancel() { await registryStore.setSessionStatusV2(RESEARCH_SESSION_ID, 'cancelled'); },
    async findSession() { return seeded ? { researchSessionId: RESEARCH_SESSION_ID } : null; },
  };
}

function scriptedAnswerV2(opts: {
  reviews?: SemanticReviewResult[];
  repairs?: AnswerRepairOutput[];
  /** BEV-360：可选净室 compose 脚本——未提供时该桩不含 compose，validateAnswer 跳过净室成文（旧行为） */
  composes?: AnswerRepairOutput[];
}): AnswerServiceV2 {
  let reviewIndex = 0;
  let repairIndex = 0;
  let composeIndex = 0;
  const service: AnswerServiceV2 = {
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
  if (opts.composes) {
    service.compose = async () => {
      const result = opts.composes?.[composeIndex];
      composeIndex += 1;
      if (!result) throw new Error(`scriptedAnswerV2: 第 ${composeIndex} 次 compose 没有预置脚本`);
      return result;
    };
  }
  return service;
}

function notImplementedAnswerV2(): AnswerServiceV2 {
  return {
    review: () => { throw new Error('unexpected call: review'); },
    repair: () => { throw new Error('unexpected call: repair'); },
  };
}

function reviewResult(checks: SemanticReviewResult['checks']): SemanticReviewResult {
  return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks };
}

async function seedTaskAndProbe(repo: InMemoryAgentRepository) {
  await repo.saveTask(frozenTask(TASK_ID));
  await repo.claimOperation(
    {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: operationId(TASK_ID, 'probe', 0),
      idempotencyKey: operationId(TASK_ID, 'probe', 0),
      taskId: TASK_ID,
      runId: `run-${TASK_ID}`,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: 'now',
    },
    false,
  );
  await repo.completeOperation(operationId(TASK_ID, 'probe', 0), {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: CONTRACT.resolvedQuestion,
    resolvedScope: { status: 'none' },
    sourceConstraint: { mode: 'none' },
  }, 'now');
}

function buildServices(
  repo: InMemoryAgentRepository,
  researcherLoop: ResearcherLoopService,
  answerV2: AnswerServiceV2,
): AgentWorkflowServices {
  return {
    probe: { probe: () => { throw new Error('unexpected call: probe'); } },
    answer: {
      answerDirect: () => { throw new Error('unexpected call: answerDirect'); },
      finalize: () => { throw new Error('unexpected call: finalize(v1)'); },
    },
    repository: repo,
    eventSink: noopAgentEventSink,
    now: () => 'now',
    researcherLoop,
    answerV2,
  };
}

async function runFromRouting(services: AgentWorkflowServices, targetValues: string[]) {
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: { taskId: TASK_ID, recovery: { state: 'researching', probeAttempt: 0, repairCount: 0 }, recover: false },
  });
  actor.start();
  const snapshot = await waitFor(actor, s => targetValues.includes(s.value as string), { timeout: 2000 });
  return snapshot;
}

describe('answerPipelineV2 — 快速路径（low_risk 直通 finalize）', () => {
  it('单一书籍来源、1 条合法引用、complete → validating_answer 直通 finalizing_answer → completed', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['completed', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');

    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('completed');
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    expect(finalOp?.status).toBe('completed');
  });
});

describe('answerPipelineV2 — needs_review 无 blocking 直接 finalize', () => {
  it('多来源触发 needs_review，Reviewer 无 blocking → finalize → completed', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      // BEV-368 R2：空数组=通过（不再逐项输出 ok）
      reviews: [reviewResult([])],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
  });
});

describe('answerPipelineV2 — needs_review blocking → repair → targeted re-review 通过', () => {
  it('第一次 review blocking，Repair 后 targeted re-review 通过 → completed（partial）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      reviews: [
        reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '论断没有证据支持' }]),
        reviewResult([]), // BEV-368 R3：封闭复审全部 resolved → 空数组
      ],
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '收窄后的回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        coverage: 'partial',
        limitations: ['未能确认网页来源的部分'],
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');

    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('partial');
    // 两次 review 都被触达（首审 + targeted re-review），repair 只触达一次
    const firstReview = await repo.loadOperation(operationId(TASK_ID, 'answer_review', 0));
    const secondReview = await repo.loadOperation(operationId(TASK_ID, 'answer_review', 1));
    expect(firstReview?.status).toBe('completed');
    expect(secondReview?.status).toBe('completed');
  });
});

describe('answerPipelineV2 — 机械失败 → repair → 机械通过 → 直接 finalize（无语义 blocking 时不强制复核）', () => {
  it('零引用 → repair 补上合法引用 → low_risk → finalize（不强制 targeted review）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答，没有引用。',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '补上引用后的回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        coverage: 'complete',
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    // Reviewer 全程未被触达
    const reviewOp = await repo.loadOperation(operationId(TASK_ID, 'answer_review', 0));
    expect(reviewOp).toBeNull();
  });
});

describe('answerPipelineV2 — repair 后仍 blocking → summarizing_evidence_v2 → partial', () => {
  it('两次 repair 与复审全部未通过，会话有可摘证据 → 兜底摘要，恒 partial（BEV-360：额度 2 次）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      reviews: [
        reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '仍不支持' }]),
        reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '还是不支持' }]), // 第一次封闭复审仍未 resolved
        reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '第二次修复仍未解决' }]), // 第二次封闭复审仍未 resolved
      ],
      repairs: [
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '修了一版但还是不行 [[cite:src_1]]。',
          citationQuotes: quotes(1),
          coverage: 'partial',
          limitations: ['未能确认'],
        },
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '又修了一版仍然不行 [[cite:src_1]]。',
          citationQuotes: quotes(1),
          coverage: 'partial',
          limitations: ['未能确认'],
        },
      ],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
  });
});

describe('answerPipelineV2 — R4 审查器降级 → fallback partial（不再 task_failed）', () => {
  it('reviewAnswer 返回 degraded:true（截断/解析两次尝试均失败）→ 直接兜底摘要，恒 partial', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      reviews: [{ schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [], degraded: true }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    // repair 从未被触达——审查器不可用不是"答案有问题"，不消耗 repair 额度
    const repairOp = await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 0));
    expect(repairOp).toBeNull();
  });
});

describe('answerPipelineV2 — 修过仍无引用且无证据 → blocked', () => {
  it('两次 repair 均未能补上合法引用，会话无可摘证据 → blocking → blocked（BEV-360：额度 2 次）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '没有引用。',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      repairs: [
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '还是没有引用。',
          coverage: 'complete',
        },
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '第二次修复仍没有引用。',
          coverage: 'complete',
        },
      ],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('blocked');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('blocked');
    expect(terminal?.blocked?.reasonCode).toBe('required_material_missing');
  });
});

describe('answerPipelineV2 — BEV-360 净室 compose', () => {
  it('首提交引用 not_citable 别名 → 机械失败触发 compose（只引 citable）→ 重过闸 → 不烧 repair 额度', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [
        bookCandidate(1),
        // src_2：web 摘要，citable=false —— 环内草稿引它必吃 not_citable 机械失败
        { ...bookCandidate(2), sourceType: 'web', citable: false, sourceFacts: { url: 'https://x.com', title: 'X' } },
      ],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]][[cite:src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '净室重构后的回答，只引可引用材料 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        coverage: 'complete',
      }],
      // compose 产物单一书源 1 条引用 → low_risk 直通 finalize，review 无需脚本
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    // repair 全程未被触达——机械失败被 compose 消化，不烧修复额度
    const repairOp = await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 0));
    expect(repairOp).toBeNull();
    // compose 产物已落库（幂等恢复锚点）
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).toBe('completed');
  });

  it('compose 改写掉草稿引用 → 被丢弃的引用不留孤儿 Evidence（首验必须 dry）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), bookCandidate(2)],
      outcome: {
        kind: 'answer_submitted',
        // partial 有 limitations → 机械层全过但 Risk Gate 判 needs_review，进 compose
        coverage: 'partial',
        answerDraft: '研究环草稿，引 [[cite:src_1]]。',
        limitations: ['未覆盖第三部分'],
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        // 净室重写换了依据：src_1 被丢弃，只引 src_2
        answerDraft: '净室重构后的回答，改引 [[cite:src_2]]。',
        limitations: ['未覆盖第三部分'],
        citationQuotes: quotes(2),
        coverage: 'partial',
      }],
      reviews: [reviewResult([])],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');

    // 首验若真实晋升，src_1 会在 Evidence 表里留下终稿从未依据的孤儿行——fallbackAnswerV2
    // 的 evidenceForSession 是全量读取，会把它当"证据"罗列给用户。
    const evidence = await registryStore.evidenceForSession(RESEARCH_SESSION_ID);
    expect(evidence.map(e => e.candidateRef)).toEqual(['cand_book_2']);
  });

  it('compose 可用时首验无条件先成文，low_risk 判定作用于 composed 产物而非研究环原始草稿', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        // 研究环草稿只是要点大纲——不经 compose 直接过闸/发布会把大纲原样交给用户
        answerDraft: '- 要点：[[cite:src_1]]',
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '净室成文后的完整回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        coverage: 'complete',
      }],
      // compose 产物单一书源 1 条引用 → low_risk 直通 finalize，review 无需脚本
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    // low_risk 快速通道仍然生效（跳过 review），但必须先经过 compose 成文
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).toBe('completed');
    expect(await repo.loadOperation(operationId(TASK_ID, 'answer_review', 0))).toBeNull();

    // gate 一次到位（非 dry），引用照常晋升落库
    const evidence = await registryStore.evidenceForSession(RESEARCH_SESSION_ID);
    expect(evidence.map(e => e.candidateRef)).toEqual(['cand_book_1']);

    // finalize 使用的是 compose 产物，不是研究环的要点大纲原文
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { body: string };
    expect(finalResult.body).toContain('净室成文后的完整回答');
    expect(finalResult.body).not.toContain('要点：');
  });

  it('证据边界收口修复：系统代提交的样板 limitation 不传给 compose', async () => {
    const { SYSTEM_FORCED_SUBMIT_LIMITATION } = await import('../research/loopDriver');
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'partial',
        answerDraft: '研究环未能正常收口，以下为已检索到的相关证据要点：\n- 要点 [[cite:src_1]]',
        limitations: [SYSTEM_FORCED_SUBMIT_LIMITATION],
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'system_fallback',
    });
    let capturedLimitations: string[] | undefined;
    // submissionOrigin=system_fallback → Risk Gate 的 noRejectedNoForced 判假 → needs_review，
    // 需要一次零阻断 review 才能过闸（与本文件其它 system_fallback 用例同口径）。
    const answerV2: AnswerServiceV2 = {
      review: async () => reviewResult([]),
      repair: () => { throw new Error('unexpected call: repair'); },
      compose: async input => {
        // WP-12：样板 limitation 现在是从 outcome.limitations 里滤掉（compose 的输入契约
        // 从 notes.limitations 换成了 ResearchOutcome）。
        capturedLimitations = input.outcome.limitations;
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '净室成文后的完整回答 [[cite:src_1]]。',
          citationQuotes: quotes(1),
          coverage: 'complete',
        };
      },
    };
    const services = buildServices(repo, loop, answerV2);

    // WP-12 行为变化：终态从 completed 变成 partial——coverage 由 ResearchOutcome 给定
    // （研究环提交的是 partial），compose 不再有权把它升级成 complete（§3.11）。
    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    expect(capturedLimitations).toEqual([]);
    // 样板过程叙事不得出现在用户可见的终稿 limitations 里，改由内容性兜底说明顶上。
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { coverage: string; body: string };
    expect(finalResult.coverage).toBe('partial');
    expect(finalResult.body).not.toContain(SYSTEM_FORCED_SUBMIT_LIMITATION);
  });

  /**
   * WP-13：evidence_agent 出口不产要点大纲（研究环不再写 draft），compose 的 notes 缺省，
   * 终稿依据 ResearchOutcome + 证据一次成文——占位句不进提示词，也不出现在交付物里。
   */
  it('evidence_agent 出口：compose 只跑一次、不收 notes，占位草稿不进提示词与终稿', async () => {
    const { EVIDENCE_AGENT_DRAFT_PLACEHOLDER } = await import('../research/loopTypes');
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: EVIDENCE_AGENT_DRAFT_PLACEHOLDER,
        researchSessionId: RESEARCH_SESSION_ID,
        researchOutcome: {
          status: 'complete',
          evidenceAliases: ['src_1'],
          limitations: [],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'gate_sufficient',
        },
      },
      submissionOrigin: 'evidence_agent',
    });
    const composeInputs: ComposeV2Input[] = [];
    const answerV2: AnswerServiceV2 = {
      review: () => { throw new Error('unexpected call: review'); },
      repair: () => { throw new Error('unexpected call: repair'); },
      compose: async input => {
        composeInputs.push(input);
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '净室成文后的完整回答 [[cite:src_1]]。',
          citationQuotes: quotes(1),
          coverage: 'complete',
        };
      },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    // 答案只经历一次 Compose/Packager
    expect(composeInputs).toHaveLength(1);
    expect(composeInputs[0].notes).toBeUndefined();
    expect(JSON.stringify(composeInputs[0])).not.toContain(EVIDENCE_AGENT_DRAFT_PLACEHOLDER);
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { coverage: string; body: string };
    expect(finalResult.coverage).toBe('complete');
    expect(finalResult.body).not.toContain(EVIDENCE_AGENT_DRAFT_PLACEHOLDER);
  });
});

describe('answerPipelineV2 — compose 失败视同不可用，不得沿用研究环大纲当成文发布', () => {
  it('composeFn 抛错 → validateAnswer 直接判 fallback → 走既有兜底摘要通道，交付物不是研究环大纲原文', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const outlineDraft = '- 要点大纲：作者反对经验主义 [[cite:src_1]]';
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: outlineDraft,
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    // composes: [] → scriptedAnswerV2 的 compose 第一次调用即抛错（没有预置脚本）
    const answerV2 = scriptedAnswerV2({ composes: [] });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');

    // compose 失败不得落库任何"成功"结果——绝不能把大纲原文包装成合法成文提交
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).not.toBe('completed');

    // gate 直接判 fallback，走 summarizing_evidence_v2 既有兜底摘要通道，不是 finalize
    const gateOp = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 0));
    expect((gateOp?.result as { verdict?: string } | undefined)?.verdict).toBe('fallback');
    expect(await repo.loadOperation(operationId(TASK_ID, 'finalize', 0))).toBeNull();

    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    const fallbackOp = await repo.loadOperation(operationId(TASK_ID, 'fallback', 0));
    const finalResult = fallbackOp?.result as { body: string };
    // 关键断言：最终交付物不等于（也不包含）研究环大纲原文
    expect(finalResult.body).not.toBe(outlineDraft);
    expect(finalResult.body).not.toContain('要点大纲');
  });
});

describe('answerPipelineV2 — BEV-360 草稿抢救', () => {
  it('review blocking（带 claimExcerpt）撑过两次 repair → 兜底交付删句后的草稿而非证据罗列', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '好论断成立 [[cite:src_1]]。坏论断有争议 [[cite:src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const blockingWithExcerpt = reviewResult([{
      code: 'fabricated_fact',
      severity: 'material',
      analysis: '证据不支持',
      claimExcerpt: '坏论断有争议',
    }]);
    const answerV2 = scriptedAnswerV2({
      reviews: [blockingWithExcerpt, blockingWithExcerpt, blockingWithExcerpt],
      // 两次修复都原样保留争议句（模拟 repair 失效）
      repairs: [
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '好论断成立 [[cite:src_1]]。坏论断有争议 [[cite:src_2]]。',
          citationQuotes: quotes(1, 2),
          coverage: 'partial',
          limitations: ['未能确认'],
        },
        {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '好论断成立 [[cite:src_1]]。坏论断有争议 [[cite:src_2]]。',
          citationQuotes: quotes(1, 2),
          coverage: 'partial',
          limitations: ['未能确认'],
        },
      ],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    const fallbackOp = await repo.loadOperation(operationId(TASK_ID, 'fallback', 0));
    const final = fallbackOp?.result as { body: string; coverage: string };
    // 抢救成功：正文保留好论断（角标已替换）、删除争议句，而不是"未能生成…"的证据罗列；
    // 争议句原文只允许出现在证据边界的"已移除"说明里
    const mainBody = final.body.split('**证据边界**')[0];
    expect(mainBody).toContain('好论断成立');
    expect(mainBody).not.toContain('坏论断有争议');
    expect(final.body).not.toContain('未能生成通过审查的完整回答');
    expect(final.body).toContain('已从回答中移除');
    expect(final.coverage).toBe('partial');
  });
});

describe('answerPipelineV2 — BEV-360 修复模型输出非法 → 降级不杀任务', () => {
  it('repair 两次都抛 ProtocolValidationError（截断/坏 JSON）→ 视同未修复走兜底，不 task_failed', async () => {
    const { ProtocolValidationError } = await import('../protocol');
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const blocking = reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '不支持' }]);
    const answerV2: AnswerServiceV2 = {
      review: (() => {
        let n = 0;
        return async () => {
          n += 1;
          return blocking; // 首审与每次复审都 blocking（原稿未变，复审如实维持原判）
        };
      })(),
      repair: async () => { throw new ProtocolValidationError('AnswerRepairOutput', 'JSON 解析失败'); },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    // 修复模型彻底不可用 → 原稿两轮复审仍 blocking → 兜底交付 partial，绝不 task_failed
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
  });
});

describe('answerPipelineV2 — BEV-378 P0 引用验真', () => {
  it('引文抄自未登记文本（冒名引用）→ 机械失败，repair 换成逐字原文后才放行', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        // 该文本不在 src_1 的材料里——模拟模型把邻接上下文（contextText）的句子抄进答案
        citationQuotes: [{ alias: 'src_1', quote: '这句话来自邻接 chunk，没有被登记为候选' }],
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      // compose 也照抄未登记文本 → 仍然过不了闸，烧一次 repair 才改成逐字原文
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '净室重写 [[cite:src_1]]。',
        coverage: 'complete',
        citationQuotes: [{ alias: 'src_1', quote: '这句话来自邻接 chunk，没有被登记为候选' }],
      }],
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '改用真实原文后的回答 [[cite:src_1]]。',
        coverage: 'complete',
        citationQuotes: quotes(1),
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');

    // 第一次过闸必须是 mechanical_fail，且原因是引文验真而非别名问题
    const firstGate = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 0));
    const gateResult = firstGate?.result as { verdict: string; issues?: Array<{ code: string }> };
    expect(gateResult.verdict).toBe('mechanical_fail');
    expect(gateResult.issues?.some(i => i.code === 'quote_unverified')).toBe(true);

    // 冒名引文没有落进 Evidence——落库的是 repair 后那条经代码核对过的原文
    const evidence = await registryStore.evidenceForSession(RESEARCH_SESSION_ID);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].payload.quote).toBe(snippetOf(1));
  });

  it('研究环草稿完全没给引文依据 → fail closed，不走 low_risk 快速路径直接发布', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '净室重写 [[cite:src_1]]。',
        coverage: 'complete',
        citationQuotes: quotes(1),
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');

    // 关键断言：无引文依据的草稿不得走 low_risk 直通发布。它被判机械失败后触发了净室 compose，
    // 由 compose 补出逐字引文再过闸——所以 compose 操作必然存在（验真缺席时这条草稿会直接发布）。
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).toBe('completed');
    // 最终落库的是 compose 给出并经代码核对过的引文，不是研究环那份没有依据的草稿
    const evidence = await registryStore.evidenceForSession(RESEARCH_SESSION_ID);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].payload.quote).toBe(snippetOf(1));
  });
});

describe('answerPipelineV2 — BEV-378 P0 审查载荷', () => {
  it('Reviewer 同时收到验真引文与整段材料（只给引文会误判同材料其它句支撑的论断）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        // 只引材料中的一小段，模拟「模型只挑了支撑第一个论断的那几句」
        citationQuotes: [
          { alias: 'src_1', quote: '这是第 1 条候选材料的正文片段，用于逐字引文验真' },
          { alias: 'src_2', quote: '这是第 2 条候选材料的正文片段，用于逐字引文验真' },
        ],
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    let seen: ReviewV2Citation[] = [];
    const answerV2: AnswerServiceV2 = {
      review: async (input) => {
        seen = input.citations;
        return reviewResult([]);
      },
      repair: () => { throw new Error('unexpected call: repair'); },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');

    expect(seen).toHaveLength(2);
    for (const citation of seen) {
      const ordinal = Number(citation.alias.replace('src_', ''));
      // quote = 模型自称依据的那几句（验真过的真子串）
      expect(citation.quote.length).toBeGreaterThan(0);
      expect(snippetOf(ordinal)).toContain(citation.quote);
      // material = 整段材料，必须比 quote 宽——否则由其它句子支撑的论断会被判 fabricated_fact
      expect(citation.material).toBe(snippetOf(ordinal));
      expect(citation.material!.length).toBeGreaterThan(citation.quote.length);
    }
  });
});

describe('answerPipelineV2 — 研究环 blocked/cancelled 直接终止', () => {
  it('researcherLoop 返回 blocked → blocking → blocked', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      outcome: {
        kind: 'blocked',
        reasonCode: 'budget_exhausted',
        message: '预算耗尽',
        retryable: false,
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['blocked', 'completed', 'failed']);
    expect(snapshot.value).toBe('blocked');
  });

  it('researcherLoop 返回 cancelled → cancelling → cancelled', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      outcome: { kind: 'cancelled', researchSessionId: RESEARCH_SESSION_ID },
    });
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['cancelled', 'completed', 'failed']);
    expect(snapshot.value).toBe('cancelled');
  });
});

describe('answerPipelineV2 — P0-4b 中性收口语义（BEV-368 §8.5）', () => {
  it('budget_closure 后 submissionOrigin=legacy_researcher 提交 complete → gate 不机械否决，直接 finalize complete', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        // 模拟检索预算耗尽后的收口轮：模型如实自判证据已完整覆盖，正常提交 complete。
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'legacy_researcher',
    });
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('completed');
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { coverage: string };
    expect(finalResult.coverage).toBe('complete');
  });

  it('证据边界收口修复：submissionOrigin=system_fallback 提交 complete → 机械层不再否决，Risk Gate 因 forced 走 needs_review 后按 complete 通过', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'system_fallback',
    });
    // compose 未注入（answerV2 无 compose）→ gate 直接对研究环草稿判定：机械层不再因
    // submissionOrigin=system_fallback 否决 complete（证据边界收口修复删除了
    // system_fallback_complete 规则）；Risk Gate 的 noRejectedNoForced 因 system_fallback
    // 仍判假 → needs_review，一次零阻断 review 后直接按 complete 终审通过，不需要 repair。
    const answerV2 = scriptedAnswerV2({
      reviews: [reviewResult([])],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('completed');
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { coverage: string };
    expect(finalResult.coverage).toBe('complete');
  });

  it('老会话 submission_origin=NULL + transcript 含 system_forced_submit → 保守判 system_fallback，机械层不再否决，仍需 needs_review 通过', async () => {
    const { SYSTEM_FORCED_SUBMIT_TOOL_USE_ID } = await import('../research/loopTypes');
    const { transcriptStore } = await import('../persistence');
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        researchSessionId: RESEARCH_SESSION_ID,
      },
      // 显式传 undefined：模拟 P0-4a 迁移前创建的老会话，submission_origin 列恒 NULL。
      submissionOrigin: undefined,
    });
    // 保守推断出的 system_fallback 不再机械否决 complete，只影响 Risk Gate 的
    // noRejectedNoForced（→ needs_review），一次零阻断 review 即可通过，无需 repair。
    const answerV2 = scriptedAnswerV2({
      reviews: [reviewResult([])],
    });
    const services = buildServices(repo, loop, answerV2);

    // makeLoopStub 的 seed() 只建会话/候选、不落 transcript——这里先手动把会话行建好
    // （agent_research_transcript 的 research_session_id 有 FK，必须先于 transcript 行存在；
    // createResearchSessionV2 是 ON CONFLICT DO NOTHING 幂等写入，seed() 稍后重复调用不会报错），
    // 再补一条系统代提交常量 toolUseId 的 assistant 记录，模拟老会话当年真实发生过
    // systemForcedSubmit。
    await conversationStore.createConversation({ id: CONVERSATION_ID });
    await registryStore.createResearchSessionV2({
      researchSessionId: RESEARCH_SESSION_ID,
      taskId: TASK_ID,
      conversationId: CONVERSATION_ID,
      contract: CONTRACT,
      budgetLimits: { searchCalls: 8, pageReads: 4 },
    });
    await transcriptStore.upsertTranscriptEntry(RESEARCH_SESSION_ID, {
      kind: 'assistant',
      turnIndex: 0,
      ordinal: 0,
      toolCalls: [{
        toolUseId: SYSTEM_FORCED_SUBMIT_TOOL_USE_ID,
        tool: 'submit_answer',
        input: { coverage: 'complete', answerDraft: 'x', citationQuotes: [] },
      }],
    });

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
  });
});

// ── WP-12：ResearchOutcome 驱动的答案链入口（方案 §3.8 退出矩阵 + §五-阶段4 第 5 项）──
//
// 新运行的 research operation 里带结构化 outcome，答案链据它附加 coverage/limitations、
// 路由 Risk Gate。逐行覆盖退出矩阵在下游的落点：complete / partial / Compose 失败兜底。
describe('answerPipelineV2 — WP-12 ResearchOutcome 驱动的降级链', () => {
  it('evidence_agent + gate_sufficient + complete → 常规路径 low_risk 直通 finalize（不加码 Review）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '- 要点 [[cite:src_1]]',
        citationQuotes: quotes(1),
        researchOutcome: {
          status: 'complete',
          evidenceAliases: ['src_1'],
          limitations: [],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'gate_sufficient',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'evidence_agent',
    });
    // review 无脚本：一旦被调用即抛错——这正是"不加码 Review"要钉住的事实。
    const answerV2 = scriptedAnswerV2({
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '净室成文后的完整回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        coverage: 'complete',
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    expect(await repo.loadOperation(operationId(TASK_ID, 'answer_review', 0))).toBeNull();
  });

  it('evidence_agent + guard_limit + partial → Runtime 附加 outcome 的 coverage/limitations，compose 无权改判', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'partial',
        answerDraft: '- 要点 [[cite:src_1]]',
        limitations: ['未覆盖第三部分'],
        citationQuotes: quotes(1),
        researchOutcome: {
          status: 'partial',
          evidenceAliases: ['src_1'],
          limitations: ['未覆盖第三部分'],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'guard_limit',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'evidence_agent',
    });
    const answerV2 = scriptedAnswerV2({
      composes: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '净室成文后的回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        // compose 自作主张判 complete：应当被 outcome 的既定事实覆盖
        coverage: 'complete',
      }],
      reviews: [reviewResult([])],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.result).toMatchObject({ coverage: 'partial', limitations: ['未覆盖第三部分'] });
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    expect((finalOp?.result as { coverage: string }).coverage).toBe('partial');
  });

  it('system_fallback + protocol_fallback + compose 失败 → fallback 摘要通道（summarizing_evidence_v2），恒 partial', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'partial',
        answerDraft: '研究环未能正常收口，以下为已检索到的相关证据要点：\n- 要点 [[cite:src_1]]',
        limitations: ['系统兜底'],
        citationQuotes: quotes(1),
        researchOutcome: {
          status: 'partial',
          evidenceAliases: ['src_1'],
          limitations: ['系统兜底'],
          submissionOrigin: 'system_fallback',
          packageTrigger: 'protocol_fallback',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'system_fallback',
    });
    // composes: [] → 第一次 compose 调用即抛错（没有预置脚本）
    const answerV2 = scriptedAnswerV2({ composes: [] });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const gateOp = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 0));
    expect((gateOp?.result as { verdict?: string } | undefined)?.verdict).toBe('fallback');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
  });
});
