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
import {
  AGENT_V2_SCHEMA_VERSION,
  type AnswerRepairOutput,
  type ResearcherLoopOutcome,
  type SearchCandidateRecord,
  type SemanticReviewResult,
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

function bookCandidate(ordinal: number): Omit<SearchCandidateRecord, 'aliasOrdinal'> {
  return {
    candidateRef: `cand_book_${ordinal}`,
    actionId: `action-${ordinal}`,
    researchSessionId: RESEARCH_SESSION_ID,
    sourceType: 'book',
    citable: true,
    snippet: `snippet-${ordinal}`,
    sourceFacts: { bookRef: 'book:b1', bookTitle: '活着', cfiStart: 'epubcfi(/6/4)' },
  };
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
      await registryStore.setSessionStatusV2(RESEARCH_SESSION_ID, 'answer_pending');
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
}): AnswerServiceV2 {
  let reviewIndex = 0;
  let repairIndex = 0;
  return {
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
  it('targeted re-review 仍 blocking，会话有可摘证据 → 兜底摘要，恒 partial', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '这是回答 [[cite:src_1,src_2]]。',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      reviews: [
        reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '仍不支持' }]),
        reviewResult([{ code: 'citation_mismatch', severity: 'material', analysis: '还是不支持' }]), // 封闭复审仍未 resolved
      ],
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '修了一版但还是不行 [[cite:src_1]]。',
        coverage: 'partial',
        limitations: ['未能确认'],
      }],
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
  it('repair 未能补上任何合法引用，会话无可摘证据 → blocking → blocked', async () => {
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
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '还是没有引用。',
        coverage: 'complete',
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('blocked');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('blocked');
    expect(terminal?.blocked?.reasonCode).toBe('required_material_missing');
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
