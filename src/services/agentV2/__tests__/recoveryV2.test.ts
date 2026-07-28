/**
 * recoveryV2.test.ts — v2 终端作答闸门链路的断点恢复（BEV-376）
 *
 * 与 recovery.test.ts（v1）并存不改：只覆盖 research operation 落的是
 * ResearcherLoopOutcome 形状（services.researcherLoop 装配过）时的恢复路由。
 * 直接测 deriveRecoveryPlan，不经状态机/actor——同 recovery.test.ts 的手法，
 * 只预置 operations 表，断言路由结果与不重复调用模型的判据（未完成的 operation 不存在）。
 */
import { describe, expect, it } from 'vitest';
import { deriveRecoveryPlan } from '../recovery';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import { InMemoryAgentRepository } from '../testing/InMemoryAgentRepository';
import { frozenTask, investigateDecision } from '../testing/fixtures';
import type { AnswerGateOutcome } from '../answer/answerGate';

const TASK_ID = 'task-v2-recovery';
const RESEARCH_SESSION_ID = `research:${TASK_ID}`;

async function seed(
  repo: InMemoryAgentRepository,
  taskId: string,
  phase: 'probe' | 'research' | 'answer' | 'review',
  id: string,
  result: unknown,
) {
  await repo.claimOperation(
    {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: id,
      idempotencyKey: id,
      taskId,
      runId: `run-${taskId}`,
      phase,
      status: 'running',
      attempt: 0,
      updatedAt: 'now',
    },
    false,
  );
  await repo.completeOperation(id, result, 'now');
}

const answerSubmitted = {
  kind: 'answer_submitted' as const,
  coverage: 'complete' as const,
  answerDraft: '回答 [[cite:src_1]]。',
  researchSessionId: RESEARCH_SESSION_ID,
};

const lowRiskGate: AnswerGateOutcome = {
  verdict: 'low_risk',
  promotion: { ok: true, citations: [{ alias: 'src_1', candidateRef: 'cand_1', evidenceId: 'ev2_1' }], issues: [] },
};

const needsReviewGate: AnswerGateOutcome = {
  verdict: 'needs_review',
  promotion: { ok: true, citations: [{ alias: 'src_1', candidateRef: 'cand_1', evidenceId: 'ev2_1' }], issues: [] },
};

const mechanicalFailGate: AnswerGateOutcome = {
  verdict: 'mechanical_fail',
  issues: [{ code: 'no_citations', message: '零引用' }],
};

const noEvidenceBlockedGate: AnswerGateOutcome = {
  verdict: 'no_evidence_blocked',
  message: '没有可用于降级摘要的证据',
};

// BEV-368 R2：空数组=通过（不再逐项输出 ok）
const okReview = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  checks: [] as const,
};

const blockingReview = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  checks: [{ code: 'citation_mismatch' as const, severity: 'material' as const, analysis: '论断没有证据支持' }],
};

// BEV-368 R4：审查两次尝试仍不可用时落库的降级标记结果
const degradedReview = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  checks: [] as const,
  degraded: true,
};

const repairedDraft = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  answerDraft: '修复后的回答 [[cite:src_1]]。',
  coverage: 'partial' as const,
  limitations: ['未能确认'],
};

function finalAnswerV2(coverage: 'complete' | 'partial') {
  return { schemaVersion: AGENT_V2_SCHEMA_VERSION, body: '回答', evidenceIds: ['ev2_1'], coverage };
}

async function seedBase(repo: InMemoryAgentRepository, taskId: string) {
  await repo.saveTask(frozenTask(taskId));
  await seed(repo, taskId, 'probe', operationId(taskId, 'probe', 0), investigateDecision);
}

describe('deriveRecoveryPlan — v2 链路（BEV-376）', () => {
  it('research operation 未完成 → researching', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('researching');
  });

  it('research 完成（answer_submitted），gate 未完成 → validating_answer', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('validating_answer');
    expect(plan.repairCount).toBe(0);
  });

  it('gate=low_risk，finalize 未完成 → finalizing_answer', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), lowRiskGate);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('finalizing_answer');
    expect(plan.repairCount).toBe(0);
  });

  it('gate=low_risk，finalize 已完成 → completing，outputRef 指向 finalize 操作', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), lowRiskGate);
    const finalizeId = operationId(TASK_ID, 'finalize', 0);
    await seed(repo, TASK_ID, 'answer', finalizeId, finalAnswerV2('complete'));
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan).toEqual({
      state: 'completing',
      probeAttempt: 0,
      repairCount: 0,
      coverage: 'complete',
      outputRef: finalizeId,
    });
  });

  it('gate=needs_review，review 未完成 → reviewing_answer', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('reviewing_answer');
    expect(plan.repairCount).toBe(0);
  });

  it('review 无 blocking → finalizing_answer（同 gate=low_risk 收敛到同一断点）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), okReview);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('finalizing_answer');
  });

  it('review blocking，repair 未完成 → repairing_answer，携带 reviewBlockingCodes', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), blockingReview);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('repairing_answer');
    expect(plan.reviewBlockingCodes).toEqual(['citation_mismatch']);
  });

  it('repair 完成，二次 gate 未完成 → validating_answer（repairCount=1，携带 reviewBlockingCodes）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 0), repairedDraft);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('validating_answer');
    expect(plan.repairCount).toBe(1);
    expect(plan.reviewBlockingCodes).toEqual(['citation_mismatch']);
  });

  it('修复后二次 gate=low_risk，但此前存在语义 blocking → 强制 targeted re-review（reviewing_answer）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 0), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 1), lowRiskGate);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('reviewing_answer');
    expect(plan.repairCount).toBe(1);
  });

  it('targeted re-review 仍 blocking 且额度未满 → 第二次 repairing_answer（BEV-360：额度 2 次）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 0), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 1), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 1), blockingReview);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('repairing_answer');
    expect(plan.repairCount).toBe(1);
  });

  it('两次 repair 后复审仍 blocking → summarizing_evidence_v2', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 0), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 1), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 1), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 1), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 2), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 2), blockingReview);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('summarizing_evidence_v2');
    expect(plan.repairCount).toBe(2);
  });

  it('BEV-368 R4：review 落库 degraded:true → 直接 summarizing_evidence_v2（不判 blocking/不进 repair）', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), degradedReview);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('summarizing_evidence_v2');
    expect(plan.repairCount).toBe(0);
  });

  it('fallback 完成 → completing，coverage 恒 partial', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 0), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 0), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 1), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 1), blockingReview);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 1), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 2), needsReviewGate);
    await seed(repo, TASK_ID, 'review', operationId(TASK_ID, 'answer_review', 2), blockingReview);
    const fallbackId = operationId(TASK_ID, 'fallback', 0);
    await seed(repo, TASK_ID, 'answer', fallbackId, finalAnswerV2('partial'));
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan).toEqual({
      state: 'completing',
      probeAttempt: 0,
      repairCount: 2,
      coverage: 'partial',
      outputRef: fallbackId,
    });
  });

  it('gate=mechanical_fail，repairCount<1 → repairing_answer', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), mechanicalFailGate);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('repairing_answer');
    expect(plan.repairCount).toBe(0);
  });

  it('gate=no_evidence_blocked（修过仍机械失败且无证据）→ blocking', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), answerSubmitted);
    // 完整链路：首次机械失败 → repair → 二次仍机械失败但已判定无证据可摘
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 0), mechanicalFailGate);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_repair', 0), repairedDraft);
    await seed(repo, TASK_ID, 'answer', operationId(TASK_ID, 'answer_gate', 1), noEvidenceBlockedGate);
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('blocking');
    expect(plan.blocked?.reasonCode).toBe('required_material_missing');
  });

  it('research 返回 v2 blocked → blocking', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), {
      kind: 'blocked',
      reasonCode: 'budget_exhausted',
      message: '预算耗尽',
      retryable: false,
      researchSessionId: RESEARCH_SESSION_ID,
    });
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('blocking');
    expect(plan.blocked?.reasonCode).toBe('budget_exhausted');
  });

  it('research 返回 v2 cancelled → cancelled', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), {
      kind: 'cancelled',
      researchSessionId: RESEARCH_SESSION_ID,
    });
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    expect(plan.state).toBe('cancelled');
  });

  it('v1 旧数据形状（ResearchPhaseResult）仍走旧链，不误判为 v2', async () => {
    const repo = new InMemoryAgentRepository();
    await seedBase(repo, TASK_ID);
    await seed(repo, TASK_ID, 'research', operationId(TASK_ID, 'research', 0), {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'completed',
      output: {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        task: { resolvedQuestion: 'q', resolvedScope: [], sourceConstraint: { mode: 'none' }, answerRequirements: [] },
        findings: [],
        evidenceLedger: [],
        coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
      },
    });
    const plan = await deriveRecoveryPlan(repo, TASK_ID);
    // v1 链路：research 完成（completed）之后，compose/review/repair 已随固定阶段链下线，
    // finalize/fallback 均未完成 → 统一收口到 summarizing_evidence（BEV-375）
    expect(plan.state).toBe('summarizing_evidence');
  });
});
