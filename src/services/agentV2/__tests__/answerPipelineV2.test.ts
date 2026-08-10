/**
 * answerPipelineV2.test.ts — 状态机层：v2 终端作答闸门链路（BEV-376；P0-1 裁剪：语义 Review
 * 一环与 Risk Gate 已删除，Gate verdict 收敛为三分 pass/mechanical_fail/fallback，另有
 * no_evidence_blocked 短路）
 *
 * mock 手法同 loopDriver.test.ts：agentDb() 换 node:sqlite 内存后端跑真实迁移，
 * registry 走真实持久层（answerActorsV2.ts 直接调 persistence/registryStore.ts）；
 * AgentRepository（task/operation）用 InMemoryAgentRepository；researcherLoop 与
 * answerV2（Compose/Repair 模型调用）都用按调用顺序出牌的桩，不打网络。
 *
 * v1 链路（services.researcherLoop 不装配）不在本文件覆盖——回归由既有
 * workflowMachine.test.ts / recovery.test.ts 等全量测试保证不受影响。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createActor, waitFor } from 'xstate';
import { migrate } from '../../db';

const holder = vi.hoisted(() => ({ db: null as unknown }));

// answer_finalize trace 必须落「实际交付给用户的那份正文」——尤其是修复输出非法降级、
// 兜底摘要等路径，answerBody 要等于终端 operation 里真返回的 FinalAnswer.body。
const finalizeTraceSpy = vi.hoisted(() => vi.fn());
vi.mock('../traceAdapter', async (orig) => {
  const actual = await orig<typeof import('../traceAdapter')>();
  return { ...actual, traceV2AnswerFinalize: finalizeTraceSpy };
});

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
 * P0-6 item 8/9：默认（未注入 services.answerV2.compose 的 complete 覆盖）净室成文走的是
 * createComposeServiceV2() 默认实现，即真实调用 chatComplete('answerComposer', …)——mock 掉
 * llmClient 而不是整个 composeServiceV2，才能同时验证「Compose 自身重试确实按生产路径跑」与
 * 「全程只有 answerComposer 这一个 flash 档任务名被调用」（P0-6 item 9）。
 */
const llmHolder = vi.hoisted(() => ({
  calls: [] as string[],
  responses: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../llm/llmClient', async (orig) => {
  const actual = await orig<typeof import('../../llm/llmClient')>();
  return {
    ...actual,
    chatComplete: async (task: string) => {
      llmHolder.calls.push(task);
      const next = llmHolder.responses.shift();
      if (!next) throw new Error(`llmHolder: 第 ${llmHolder.calls.length} 次 chatComplete 调用（task=${task}）没有预置响应`);
      return { content: JSON.stringify(next), finishReason: 'stop' as const };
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
import {
  AGENT_V2_SCHEMA_VERSION,
  type AnswerRepairOutput,
  type ResearcherLoopOutcome,
  type CitationQuote,
  type GateAssessmentRecord,
  type SearchCandidateRecord,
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
  llmHolder.calls = [];
  llmHolder.responses = [];
  finalizeTraceSpy.mockClear();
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
  repairs?: AnswerRepairOutput[];
  /** BEV-360：可选净室 compose 脚本——未提供时该桩不含 compose，validateAnswer 跳过净室成文（旧行为） */
  composes?: AnswerRepairOutput[];
}): AnswerServiceV2 {
  let repairIndex = 0;
  let composeIndex = 0;
  const service: AnswerServiceV2 = {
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
    repair: () => { throw new Error('unexpected call: repair'); },
  };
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

describe('answerPipelineV2 — 机械层全过，直通 finalize', () => {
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

    // answer_finalize trace 落实际交付正文：answerBody 与 finalize operation 返回的 body 逐字一致
    const finalBody = (finalOp?.result as { body: string }).body;
    expect(finalizeTraceSpy).toHaveBeenCalledWith(RESEARCH_SESSION_ID, expect.objectContaining({
      destination: 'finalize',
      answerBody: finalBody,
    }));
  });
});

describe('answerPipelineV2 — 多来源引用同样直通 finalize（Risk Gate 已删除，不加码复核）', () => {
  it('混合来源（书+网）机械层照常全过 → finalize → completed', async () => {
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
    // notImplementedAnswerV2：一旦触达 repair 即抛错——这正是"机械层全过、不需要修复"要钉住的事实。
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['completed', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
  });
});

describe('answerPipelineV2 — 机械失败 → repair → 机械通过 → 直接 finalize', () => {
  it('零引用 → repair 补上合法引用 → pass → finalize', async () => {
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
    const gateAfterRepair = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 1));
    expect((gateAfterRepair?.result as { verdict?: string } | undefined)?.verdict).toBe('pass');
  });
});

describe('answerPipelineV2 — P0-5 代码级降级发布：repair 后仍失败 → 降级 pass 而非证据罗列', () => {
  it('repair 未能真正解决 not_citable，额度耗尽 → 删句降级 pass → finalize，不落 fallback', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      // src_2：citable=false —— 引用它必吃 not_citable（LLM_REPAIRABLE_ISSUE_CODES 内，先进 repair）
      candidates: [bookCandidate(1), { ...bookCandidate(2), citable: false }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '第一句合法引用 [[cite:src_1]]。第二句引用了不可引用的材料 [[cite:src_2]]。',
        citationQuotes: quotes(1, 2),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2 = scriptedAnswerV2({
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        // 修复模型未能真正解决问题，原样保留了 not_citable 引用
        answerDraft: '第一句合法引用 [[cite:src_1]]。第二句引用了不可引用的材料 [[cite:src_2]]。',
        citationQuotes: quotes(1, 2),
        coverage: 'complete',
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');

    const gateAfterRepair = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 1));
    const gateResult = gateAfterRepair?.result as { verdict?: string; autoFixes?: string[] } | undefined;
    expect(gateResult?.verdict).toBe('pass');
    expect(gateResult?.autoFixes).toContain('degraded_publish');

    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { body: string; coverage: string };
    expect(finalResult.coverage).toBe('partial');
    expect(finalResult.body).toContain('第一句合法引用');
    expect(finalResult.body).not.toContain('不可引用的材料');

    // 走的是 finalize（降级发布），不是 summarizing_evidence_v2 证据罗列
    expect(await repo.loadOperation(operationId(TASK_ID, 'fallback', 0))).toBeNull();
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'finalize', 0));
  });
});

describe('answerPipelineV2 — P0-4 四类码准入：不可修复码直接 fallback，不烧 repair 额度', () => {
  it('引用未知别名（unknown_alias 不在四类可修复码内）→ 跳过 repair，直接兜底摘要，恒 partial', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '编造引用 [[cite:src_9]]。',
        citationQuotes: [{ alias: 'src_9', quote: '编造的引文，指向不存在的别名' }],
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    // repair 一旦被调用即抛错——这正是"unknown_alias 不值得进 LLM Repair"要钉住的事实。
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    const gateOp = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 0));
    expect((gateOp?.result as { verdict?: string } | undefined)?.verdict).toBe('fallback');
    expect(await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 0))).toBeNull();
  });
});

describe('answerPipelineV2 — repair 后仍机械失败 → summarizing_evidence_v2 → partial', () => {
  it('一次 repair 仍零引用（no_citations 在四类可修复码内），会话有可摘候选 → 兜底摘要，恒 partial（P0-4：额度 2 → 1）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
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
      ],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    // 额度已在 1 次 repair 后耗尽——不存在第二次 answer_repair 操作。
    expect(await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 1))).toBeNull();
  });
});

describe('answerPipelineV2 — 修过仍无引用且无证据 → blocked', () => {
  it('一次 repair 仍未能补上合法引用，会话无可摘证据 → blocking → blocked（P0-4：额度 2 → 1）', async () => {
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
      // compose 产物单一书源 1 条引用，机械层全过 → pass 直通 finalize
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
        // 首次过闸（repairCount=0）无条件先 compose 成文，再对成文结果跑 Gate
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
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');

    // 首验若真实晋升，src_1 会在 Evidence 表里留下终稿从未依据的孤儿行——fallbackAnswerV2
    // 的 evidenceForSession 是全量读取，会把它当"证据"罗列给用户。
    const evidence = await registryStore.evidenceForSession(RESEARCH_SESSION_ID);
    expect(evidence.map(e => e.candidateRef)).toEqual(['cand_book_2']);
  });

  it('compose 可用时首验无条件先成文，Gate 判定作用于 composed 产物而非研究环原始草稿', async () => {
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
      // compose 产物单一书源 1 条引用，机械层全过 → pass 直通 finalize
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    // 直通 finalize，但必须先经过 compose 成文
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).toBe('completed');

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
    // P0-1：Risk Gate 已删除，submissionOrigin 不再影响 Gate 判定——compose 产物机械层
    // 全过即 pass 直通 finalize，无需任何 review 脚本。
    const answerV2: AnswerServiceV2 = {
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

describe('answerPipelineV2 — BEV-360 修复模型输出非法 → 降级不杀任务', () => {
  it('repair 抛 ProtocolValidationError（截断/坏 JSON）→ 视同未修复原样返回，机械失败持续到额度耗尽 → 兜底交付，不 task_failed（P0-4：额度 2 → 1，用 no_citations 这一四类可修复码真正触达 repair）', async () => {
    const { ProtocolValidationError } = await import('../protocol');
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), { ...bookCandidate(2), sourceType: 'web', sourceFacts: { url: 'https://x.com', title: 'X' } }],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        // 零引用 → no_citations（四类可修复码之一）→ 机械失败；repair 模型彻底不可用，
        // 原稿原样返回，机械失败持续到额度（MAX_ANSWER_REPAIRS=1）耗尽。
        answerDraft: '没有引用。',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2: AnswerServiceV2 = {
      repair: async () => { throw new ProtocolValidationError('AnswerRepairOutput', 'JSON 解析失败'); },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    // 修复模型彻底不可用 → 原稿一轮机械校验仍失败 → 兜底交付 partial，绝不 task_failed
    expect(snapshot.value).toBe('partial');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    // repair 确实被调用过一次（额度耗尽前唯一一次），落库结果是"原样返回"的原稿。
    const repairOp = await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 0));
    expect((repairOp?.result as { answerDraft?: string } | undefined)?.answerDraft).toBe('没有引用。');

    // 修复非法已在上游降级为原稿，最终走兜底摘要交付——trace 的 answerBody 必须是
    // 兜底 operation 里真返回的那份 body，而不是修复稿或研究环草稿
    const fallbackOp = await repo.loadOperation(operationId(TASK_ID, 'fallback', 0));
    const deliveredBody = (fallbackOp?.result as { body: string }).body;
    expect(finalizeTraceSpy).toHaveBeenCalledWith(RESEARCH_SESSION_ID, expect.objectContaining({
      destination: 'fallback',
      answerBody: deliveredBody,
    }));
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

  it('研究环草稿完全没给引文依据 → fail closed，不直接发布', async () => {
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

    // 关键断言：无引文依据的草稿不得直通发布。它被判机械失败后触发了净室 compose，
    // 由 compose 补出逐字引文再过闸——所以 compose 操作必然存在（验真缺席时这条草稿会直接发布）。
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).toBe('completed');
    // 最终落库的是 compose 给出并经代码核对过的引文，不是研究环那份没有依据的草稿
    const evidence = await registryStore.evidenceForSession(RESEARCH_SESSION_ID);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].payload.quote).toBe(snippetOf(1));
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

  it('证据边界收口修复：submissionOrigin=system_fallback 提交 complete → 机械层不再否决，直接 finalize complete', async () => {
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
    // system_fallback_complete 规则）。P0-1：Risk Gate 已删除，submissionOrigin 不再驱动
    // 任何 Gate 判定，机械层全过直接 pass 终审通过，不需要 repair 或 review。
    const services = buildServices(repo, loop, notImplementedAnswerV2());

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('completed');
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    const finalResult = finalOp?.result as { coverage: string };
    expect(finalResult.coverage).toBe('complete');
  });

  it('老会话 submission_origin=NULL + transcript 含 system_forced_submit → 保守判 system_fallback，机械层不再否决，直接 finalize', async () => {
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
    // 保守推断出的 system_fallback 不再机械否决 complete；P0-1 起 Risk Gate 已删除，
    // 提交来源不再驱动任何 Gate 判定，机械层全过直接 pass，无需 repair 或 review。
    const services = buildServices(repo, loop, notImplementedAnswerV2());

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
// 新运行的 research operation 里带结构化 outcome，答案链据它附加 coverage/limitations。
// P0-1：Risk Gate 已删除，退出矩阵不再路由到语义复核。逐行覆盖退出矩阵在下游的落点：
// complete / partial / Compose 失败兜底。
describe('answerPipelineV2 — WP-12 ResearchOutcome 驱动的降级链', () => {
  it('evidence_agent + gate_sufficient + complete → 常规路径直通 finalize（不触达 repair）', async () => {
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
    // repair 无脚本：一旦被调用即抛错——这正是"机械层全过、不需要修复"要钉住的事实。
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

// ── P0-6 item 8：复现 BEV-378 十题验收第 7/9/10 题的事故形状 ────────────────────────────
//
// 事故形状：Compose 输出「正文零引用 + citationQuotes 非空」。旧行为：Gate 判 quote_orphan →
// 过滤后退化为 no_citations → Repair 因“不得新增 alias”被死锁拒绝 → 原样退回 → 再次
// no_citations → fallback（证据罗列）。P0-2（Compose 自身一致性重试）与 P0-4（Repair 允许
// alias 集合并入原 citationQuotes）分别在两个不同入口切断了这条死锁链路。
describe('answerPipelineV2 — P0-6 item 8：复现 Compose 零引用+citationQuotes 事故形状', () => {
  it('默认 AnswerServiceV2（真实 chatComplete）：Compose 首次输出复现事故形状，自身重试后修复，直通 finalize；全程仅 answerComposer 档位被调用（P0-6 item 9）', async () => {
    const { TASK_MODELS } = await import('../../llm/models');
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '研究环笔记草稿。',
        // P3：本用例只关心 Compose 自身的一致性重试机制，与证据 allowlist 无关——显式带上
        // researchOutcome.evidenceAliases（无 assessment 的兼容路径）让 src_1 处于获批范围内，
        // 避免被 composeAllowlistOf 的「两者都没有 → 零获批证据」新规则误伤（那条规则钉的是
        // 老会话/系统降级出口真的没有任何依据的场景，不是本用例要测的东西）。
        researchOutcome: {
          status: 'complete',
          evidenceAliases: ['src_1'],
          limitations: [],
          submissionOrigin: 'legacy_researcher',
          packageTrigger: 'gate_sufficient',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    // 未装配 services.answerV2 → validateAnswer 落回默认 createComposeServiceV2()/
    // createRepairServiceV2()，两者都经 chatComplete('answerComposer', …)（llmHolder mock）。
    const services: AgentWorkflowServices = {
      probe: { probe: () => { throw new Error('unexpected call: probe'); } },
      answer: {
        answerDirect: () => { throw new Error('unexpected call: answerDirect'); },
        finalize: () => { throw new Error('unexpected call: finalize(v1)'); },
      },
      repository: repo,
      eventSink: noopAgentEventSink,
      now: () => 'now',
      researcherLoop: loop,
    };

    // 第一次 Compose 输出：事故形状本身（正文 0 引用，citationQuotes 非空）
    llmHolder.responses.push({
      answerDraft: '这是没有任何引用标记的正文，但引文清单不为空。',
      citationQuotes: [{ alias: 'src_1', quote: snippetOf(1) }],
    });
    // Compose 自身一致性校验拒绝后，带反馈重试一次：模型这次正确内联了引用标记
    llmHolder.responses.push({
      answerDraft: '修复后的正文 [[cite:src_1]]。',
      citationQuotes: [{ alias: 'src_1', quote: snippetOf(1) }],
    });

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');

    // Compose 自身两次调用即修复完成，Repair 全程未被触达——不再重演“退化为 no_citations
    // 后被 Repair 死锁拒绝”的旧链路。
    expect(llmHolder.calls).toEqual(['answerComposer', 'answerComposer']);
    expect(await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 0))).toBeNull();
    expect(await repo.loadOperation(operationId(TASK_ID, 'fallback', 0))).toBeNull();
    const composeOp = await repo.loadOperation(operationId(TASK_ID, 'answer_compose', 0));
    expect(composeOp?.status).toBe('completed');
    const finalOp = await repo.loadOperation(operationId(TASK_ID, 'finalize', 0));
    expect((finalOp?.result as { body: string } | undefined)?.body).toContain('修复后的正文');

    // P0-6 item 9：作答环全程无 pro 档调用——answerComposer 是本环唯一任务名，且档位非 pro。
    expect(TASK_MODELS.answerComposer.model).toBe('deepseek-v4-flash');
  });

  it('Compose 缺席时，Gate 直接看到事故形状（正文零引用 + 4 条 citationQuotes）：退化为 no_citations 后，Repair 借助 alias 并集规则一次修复成功，直通 finalize，不再落 fallback', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const candidates = [1, 2, 3, 4].map(n => bookCandidate(n));
    const loop = makeLoopStub({
      candidates,
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        // 与第 7/9/10 题一致：正文完全没有 [[cite:src_N]] 标记，但 citationQuotes 给了多条
        answerDraft: '研究阶段收集到相关材料，但本段笔记没有内联标注引用。',
        citationQuotes: quotes(1, 2, 3, 4),
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    // 不提供 composes → composeFn 为 undefined，Gate 直接对着上面的原始事故形状判定。
    const answerV2 = scriptedAnswerV2({
      repairs: [{
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        // P0-4：allowlist 并集允许 Repair 使用原 citationQuotes 中已有的 src_1，即使原正文
        // 一条引用都没有——这正是打破“Gate 要求补引用，Repair 却禁止补任何引用”死锁的规则。
        answerDraft: '补回一条引用后的回答 [[cite:src_1]]。',
        citationQuotes: quotes(1),
        coverage: 'complete',
      }],
    });
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');

    // 首次 Gate：4 条 citationQuotes 全部因正文零引用被判 quote_orphan，代码过滤后退化为
    // no_citations（不是本层自动修正、不是语义复核）——正是旧事故链路的起点。
    const firstGate = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 0));
    const firstGateResult = firstGate?.result as { verdict: string; issues?: Array<{ code: string }> };
    expect(firstGateResult.verdict).toBe('mechanical_fail');
    expect(firstGateResult.issues).toEqual([expect.objectContaining({ code: 'no_citations' })]);

    // 一次 Repair 即修复成功——不再需要旧链路里的第二次 Repair（额度已收窄为 1），
    // 也没有落入证据罗列 fallback。
    expect(await repo.loadOperation(operationId(TASK_ID, 'answer_repair', 0))).not.toBeNull();
    expect(await repo.loadOperation(operationId(TASK_ID, 'fallback', 0))).toBeNull();
    const secondGate = await repo.loadOperation(operationId(TASK_ID, 'answer_gate', 1));
    expect((secondGate?.result as { verdict?: string } | undefined)?.verdict).toBe('pass');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('completed');
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'finalize', 0));
  });
});

// ── P3（BEV-378/380 收敛 Gate → Compose 证据 allowlist）：C ⊆ B ⊆ A ────────────────────
//
// B = canonical assessment 中 supported 维度 supportingAliases 并集。以下用例钉住
// answerActorsV2.ts 在调用 Compose 前按 allowlist 过滤 evidence，且把 allowlist 一并传入
// ComposeV2Input.allowedAliases（供 Compose 自身重试校验，composeServiceV2.test.ts 覆盖）。
describe('answerPipelineV2 — P3 Compose 证据 allowlist（C ⊆ B ⊆ A）', () => {
  function assessmentOf(dimensions: GateAssessmentRecord['dimensions']): GateAssessmentRecord {
    return { evidenceRevisionId: 'rev-1', verdict: 'sufficient', dimensions };
  }

  it('Gate 只支持 src_3，registry 另有 src_1/2/4 → Compose payload 只出现 src_3', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), bookCandidate(2), bookCandidate(3), bookCandidate(4)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '- 要点 [[cite:src_3]]',
        researchOutcome: {
          status: 'complete',
          assessment: assessmentOf([{ id: 'd1', status: 'supported', supportingAliases: ['src_3'] }]),
          evidenceAliases: ['src_3'],
          limitations: [],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'gate_sufficient',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'evidence_agent',
    });
    const composeInputs: ComposeV2Input[] = [];
    const answerV2: AnswerServiceV2 = {
      repair: () => { throw new Error('unexpected call: repair'); },
      compose: async input => {
        composeInputs.push(input);
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '净室成文后的完整回答 [[cite:src_3]]。',
          citationQuotes: quotes(3),
          coverage: 'complete',
        };
      },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    expect(composeInputs).toHaveLength(1);
    expect(composeInputs[0].evidence.map(e => e.alias)).toEqual(['src_3']);
    expect(composeInputs[0].allowedAliases).toEqual(['src_3']);
  });

  it('多个 supported 维度、不同别名 → allowlist 取并集', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), bookCandidate(2), bookCandidate(3)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '- 要点 [[cite:src_1]][[cite:src_2]]',
        researchOutcome: {
          status: 'complete',
          assessment: assessmentOf([
            { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
            { id: 'd2', status: 'supported', supportingAliases: ['src_2'] },
          ]),
          evidenceAliases: ['src_1', 'src_2'],
          limitations: [],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'gate_sufficient',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'evidence_agent',
    });
    const composeInputs: ComposeV2Input[] = [];
    const answerV2: AnswerServiceV2 = {
      repair: () => { throw new Error('unexpected call: repair'); },
      compose: async input => {
        composeInputs.push(input);
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '净室成文后的完整回答 [[cite:src_1]][[cite:src_2]]。',
          citationQuotes: quotes(1, 2),
          coverage: 'complete',
        };
      },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    expect(composeInputs[0].evidence.map(e => e.alias).sort()).toEqual(['src_1', 'src_2']);
  });

  it('partial：missing 维度的检索噪声不进入 Compose，只传 supported 维度的证据', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), bookCandidate(2)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'partial',
        answerDraft: '- 要点 [[cite:src_1]]',
        limitations: ['未覆盖第二部分'],
        researchOutcome: {
          status: 'partial',
          assessment: assessmentOf([
            { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
            { id: 'd2', status: 'missing', supportingAliases: [] },
          ]),
          evidenceAliases: ['src_1'],
          limitations: ['未覆盖第二部分'],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'guard_limit',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'evidence_agent',
    });
    const composeInputs: ComposeV2Input[] = [];
    const answerV2: AnswerServiceV2 = {
      repair: () => { throw new Error('unexpected call: repair'); },
      compose: async input => {
        composeInputs.push(input);
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '净室成文后的回答 [[cite:src_1]]。',
          citationQuotes: quotes(1),
          coverage: 'partial',
          limitations: ['未覆盖第二部分'],
        };
      },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    expect(composeInputs[0].evidence.map(e => e.alias)).toEqual(['src_1']);
  });

  it('legacy outcome：无 assessment 但有 evidenceAliases → 兼容路径按 evidenceAliases 过滤', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), bookCandidate(2)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '- 要点 [[cite:src_2]]',
        researchOutcome: {
          status: 'complete',
          evidenceAliases: ['src_2'],
          limitations: [],
          submissionOrigin: 'evidence_agent',
          packageTrigger: 'gate_sufficient',
        },
        researchSessionId: RESEARCH_SESSION_ID,
      },
      submissionOrigin: 'evidence_agent',
    });
    const composeInputs: ComposeV2Input[] = [];
    const answerV2: AnswerServiceV2 = {
      repair: () => { throw new Error('unexpected call: repair'); },
      compose: async input => {
        composeInputs.push(input);
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: '净室成文后的回答 [[cite:src_2]]。',
          citationQuotes: quotes(2),
          coverage: 'complete',
        };
      },
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('completed');
    expect(composeInputs[0].evidence.map(e => e.alias)).toEqual(['src_2']);
  });

  it('legacy outcome：assessment 与 evidenceAliases 都没有 → 视为零获批证据（不是不限制），Compose 拿到空 evidence，走既有兜底摘要终态', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [bookCandidate(1), bookCandidate(2)],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        // 无 citationQuotes、无 researchOutcome → 重建出的 outcome 既无 assessment 也无
        // evidenceAliases（老会话/系统降级出口的极端情形）——按修正后的语义，这是
        // 「没有任何获批证据」，composeAllowlistOf 恒返回空数组，不是「不限制」。
        answerDraft: '- 要点大纲',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const composeInputs: ComposeV2Input[] = [];
    const answerV2: AnswerServiceV2 = {
      // 与 evalScenarios.test.ts 的净室成文桩同构：只引用 input.evidence 里实际给到的材料——
      // evidence 被 allowlist 过滤为空时，忠实反映"零证据"的自然结局是零引用草稿，
      // 而不是像其它用例那样凭空注入合法引用（那样会掩盖 allowlist 过滤是否真的生效）。
      compose: async input => {
        composeInputs.push(input);
        return {
          schemaVersion: AGENT_V2_SCHEMA_VERSION,
          answerDraft: `综合回答 ${input.evidence.map(e => `[[cite:${e.alias}]]`).join(' ')}`.trim(),
          citationQuotes: input.evidence.map(e => ({ alias: e.alias, quote: e.quote })),
          coverage: 'complete',
        };
      },
      repair: async () => ({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        // 无材料可修（allowlist 同样为空）→ 原样返回，仍是零引用。
        answerDraft: '综合回答',
        coverage: 'complete',
      }),
    };
    const services = buildServices(repo, loop, answerV2);

    // 零获批证据 → compose 产出零引用草稿 → Gate 判 no_citations（可修复码）→ repair 无材料
    // 可用仍原样返回 → 机械失败持续到额度耗尽 → 既有 summarizing_evidence_v2 兜底摘要通道收口
    // （buildFallbackSummaryV2 / buildFallbackSummaryV2FromCandidates 用未经 allowlist 过滤的
    // 全量 Evidence/citable，这条既有链路本身不在本任务收紧范围内）——链路不死循环、不崩溃，
    // 终态恒为 partial。
    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('partial');
    expect(composeInputs).toHaveLength(1);
    expect(composeInputs[0].evidence).toEqual([]);
    expect(composeInputs[0].allowedAliases).toEqual([]);

    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('partial');
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'fallback', 0));
    const fallbackOp = await repo.loadOperation(operationId(TASK_ID, 'fallback', 0));
    const fallbackResult = fallbackOp?.result as { body: string; coverage: string };
    expect(fallbackResult.coverage).toBe('partial');
    // 兜底摘要来自既有的「未获批但仍 citable」候选罗列通道，不是 compose 那份零引用草稿。
    expect(fallbackResult.body).not.toBe('综合回答');
  });

  it('候选也为空（无任何 citable 材料）+ 零获批证据 → compose 零引用、repair 无材料、既有兜底也拿不到摘要 → blocked（不死循环、不崩溃）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const loop = makeLoopStub({
      candidates: [],
      outcome: {
        kind: 'answer_submitted',
        coverage: 'complete',
        answerDraft: '- 要点大纲',
        researchSessionId: RESEARCH_SESSION_ID,
      },
    });
    const answerV2: AnswerServiceV2 = {
      compose: async input => ({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: `综合回答 ${input.evidence.map(e => `[[cite:${e.alias}]]`).join(' ')}`.trim(),
        citationQuotes: input.evidence.map(e => ({ alias: e.alias, quote: e.quote })),
        coverage: 'complete',
      }),
      repair: async () => ({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        answerDraft: '综合回答',
        coverage: 'complete',
      }),
    };
    const services = buildServices(repo, loop, answerV2);

    const snapshot = await runFromRouting(services, ['completed', 'partial', 'failed', 'blocked']);
    expect(snapshot.value).toBe('blocked');
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.kind).toBe('blocked');
  });
});

// ── P0-6 item 9：状态机不存在 reviewing_answer 路径 ────────────────────────────────────
describe('answerPipelineV2 — P0-6 item 9：状态机结构', () => {
  it('机械层通过（pass）直接路由到 finalizing_answer；状态机定义里不存在 reviewing_answer 状态', () => {
    const services = buildServices(
      new InMemoryAgentRepository(),
      makeLoopStub({ outcome: { kind: 'cancelled', researchSessionId: RESEARCH_SESSION_ID } }),
      notImplementedAnswerV2(),
    );
    const machine = createAgentWorkflowMachine(services);
    const stateKeys = Object.keys((machine as unknown as { config: { states: Record<string, unknown> } }).config.states);
    expect(stateKeys).not.toContain('reviewing_answer');
    expect(stateKeys).toEqual(expect.arrayContaining([
      'validating_answer', 'repairing_answer', 'finalizing_answer', 'summarizing_evidence_v2',
    ]));
  });
});
