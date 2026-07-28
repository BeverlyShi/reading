/**
 * answerActorsV2.ts — v2 终端作答闸门 actor：validateAnswer/reviewAnswer/repairAnswer/
 * finalizeAnswer/fallbackAnswerV2（BEV-376）
 *
 * 只在 services.researcherLoop 装配时被状态机触达（workflowMachine.ts 新增的
 * validating_answer/reviewing_answer/repairing_answer/finalizing_answer/
 * summarizing_evidence_v2 五个状态）。v1 answerActors.ts 的 answerDirect/summarizeEvidence
 * 链路完全不动、不受影响（answering/reviewing/repairing/finalizing 四个 v1 状态均已下线）。
 *
 * 每个 actor 都先从「research」operation 结果（services.researcherLoop 装配时它落的是
 * ResearcherLoopOutcome）重建 answer_submitted 语义，需要修复稿时再叠一层「answer_repair」
 * operation 结果——同 v1 answerActors.ts 按 repairCount 决定读 compose 还是 repair 草稿的
 * 手法。registry 侧数据（会话/候选/证据）直接读 persistence/registryStore.ts，不经过
 * AgentWorkflowServices 的可选端口（ResearchRegistryPort 目前只服务 loopDriver 自己，
 * 且未接线；这里直接对接持久层是与 loopDriver.ts 一致的现实选择，见 BEV-376 实现报告）。
 */

import {
  assertAnswerRepairOutput,
  assertFinalAnswer,
  assertResearcherLoopOutcome,
  assertSemanticReviewResult,
  aliasFor,
  type AnswerRepairOutput,
  type EvidenceV2Record,
  type FrozenTask,
  type ResearchSessionV2,
  type ResearcherLoopOutcome,
  type SearchCandidateRecord,
  type SemanticReviewResult,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { registryStore } from './persistence';
import type { AgentWorkflowServices } from './services';
import {
  assertAnswerGateOutcome,
  runAnswerGate,
  type AnswerGateOutcome,
  type AnswerGateRegistryDeps,
} from './answer/answerGate';
import { blockingChecksV2 } from './answer/issueSeverity';
import { createReviewServiceV2 } from './answer/reviewServiceV2';
import type { ReviewV2PriorViolation } from './answer/reviewPayloadV2';
import { createRepairServiceV2, type RepairAllowlistEntry, type RepairV2Issue } from './answer/repairServiceV2';
import { buildFallbackSummaryV2, buildFallbackSummaryV2FromCandidates } from './answer/fallbackSummaryV2';
import { renderFinalAnswerV2 } from './answer/renderAnswerV2';
import { normalizeCitationMarkers } from './answer/citations';
import { NoFallbackEvidenceError } from './answer/fallbackSummary';
import {
  traceV2AnswerFinalize, traceV2AnswerGate, traceV2AnswerRepair, traceV2AnswerReview,
} from './traceAdapter';
import { completed, taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

interface SubmissionV2 {
  coverage: 'complete' | 'partial';
  answerDraft: string;
  limitations?: string[];
}

/**
 * BEV-368 事故修复（E1）：这里是 gate/review/repair/finalize/fallback 每个 actor 重建
 * submission 的唯一共同上游，归一化 [cite:src_N] 等常见变体后再往下传，保证「解析出来
 * 判定的引用」与「终稿正文里实际展示的标记」是同一份文本——不是只在校验时临时改一下。
 */
function submissionFrom(
  outcome: Extract<ResearcherLoopOutcome, { kind: 'answer_submitted' }>,
  repaired?: AnswerRepairOutput,
): SubmissionV2 {
  const source = repaired ?? outcome;
  return {
    coverage: source.coverage,
    answerDraft: normalizeCitationMarkers(source.answerDraft),
    ...(source.limitations ? { limitations: source.limitations } : {}),
  };
}

/**
 * BEV-368 R4：审查（含复审）降级后走到这里时，limitations 需注明"降级交付"，让用户知道
 * 这不是普通的证据不足兜底，而是审查器本身没能完成判定——按 repairCount 对应审查
 * operation 一次性回查是否命中降级标记（不需要全量重扫，attempt 与 review actor 写入时一致）。
 */
const REVIEW_DEGRADED_LIMITATION = '语义审查未能完成，降级交付证据要点';

async function reviewDegradedLimitation(
  services: AgentWorkflowServices,
  taskId: string,
  repairCount: number,
): Promise<string | undefined> {
  const op = await services.repository.loadOperation(operationId(taskId, 'answer_review', repairCount));
  const degraded = op?.status === 'completed' && (op.result as { degraded?: boolean } | undefined)?.degraded === true;
  return degraded ? REVIEW_DEGRADED_LIMITATION : undefined;
}

function summaryOfCandidate(candidate: SearchCandidateRecord): string {
  const facts = candidate.sourceFacts as {
    bookTitle?: string;
    chapterTitle?: string;
    title?: string;
    url?: string;
  };
  if (candidate.sourceType === 'book') {
    return facts.chapterTitle ? `${facts.bookTitle ?? ''} · ${facts.chapterTitle}` : (facts.bookTitle ?? '');
  }
  return facts.title ?? facts.url ?? '';
}

export function createAnswerActorsV2(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());
  const gateDeps: AnswerGateRegistryDeps = {
    candidateByAlias: registryStore.candidateByAlias,
    insertEvidenceV2: registryStore.insertEvidenceV2,
    evidenceByCandidateRef: registryStore.evidenceByCandidateRef,
    evidenceForSession: registryStore.evidenceForSession,
    citableCandidatesForSession: registryStore.citableCandidatesForSession,
  };
  // services.answerV2 是测试/未来生产的注入点；缺省时各自走 chatComplete(...) 默认实现
  // （同 createAnswerService 之于 v1 answerActors.ts 的取舍）。
  const reviewer = services.answerV2 ?? createReviewServiceV2();
  const repairer = services.answerV2 ?? createRepairServiceV2();

  async function loadOutcome(
    task: FrozenTask,
    probeAttempt: number,
  ): Promise<Extract<ResearcherLoopOutcome, { kind: 'answer_submitted' }>> {
    const outcome = await completed(
      services,
      operationId(task.taskId, 'research', probeAttempt),
      assertResearcherLoopOutcome,
    );
    if (outcome.kind !== 'answer_submitted') {
      throw new Error(`answerActorsV2: research operation is not answer_submitted (got ${outcome.kind})`);
    }
    return outcome;
  }

  async function requireSession(researchSessionId: string): Promise<ResearchSessionV2> {
    const session = await registryStore.loadResearchSessionV2(researchSessionId);
    if (!session) throw new Error(`answerActorsV2: 找不到研究会话 ${researchSessionId}`);
    return session;
  }

  /**
   * BEV-375：research/loopDriver.ts 的 markForcedClosure 把「强制收口曾发生」写成
   * `forced_closure:<dimension>` 前缀（session 仍 active，不是终态），此处只判定前缀，
   * 不解析 dimension——Gate 只需要知道"发生过"，不需要知道具体维度。
   */
  function forcedClosureOf(session: ResearchSessionV2): boolean {
    return (session.terminationReason ?? '').startsWith('forced_closure:');
  }

  async function loadRepairedIfAny(
    task: FrozenTask,
    input: WorkflowActorInput,
  ): Promise<AnswerRepairOutput | undefined> {
    if (input.repairCount === 0) return undefined;
    return completed(
      services,
      operationId(task.taskId, 'answer_repair', input.probeAttempt),
      assertAnswerRepairOutput,
    );
  }

  return {
    validateAnswer: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerGateOutcome> => {
      void signal;
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const session = await requireSession(outcome.researchSessionId);
      const repaired = await loadRepairedIfAny(task, input);
      const submission = submissionFrom(outcome, repaired);

      const id = operationId(task.taskId, 'answer_gate', input.repairCount);
      const gateOutcome = await withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertAnswerGateOutcome,
        execute: async () => {
          const [budget, rejectedCallCount] = await Promise.all([
            registryStore.deriveBudgetState(session.researchSessionId),
            registryStore.rejectedAttemptCount(session.researchSessionId),
          ]);
          return runAnswerGate({
            session,
            submission,
            stats: { turnCount: budget.turnCount, rejectedCallCount, forcedClosure: forcedClosureOf(session) },
            repairCount: input.repairCount,
          }, gateDeps);
        },
      }));
      traceV2AnswerGate(session.researchSessionId, gateOutcome);
      return gateOutcome;
    },

    reviewAnswer: async (input: WorkflowActorInput, signal: AbortSignal): Promise<SemanticReviewResult> => {
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const session = await requireSession(outcome.researchSessionId);
      const repaired = await loadRepairedIfAny(task, input);
      const submission = submissionFrom(outcome, repaired);
      const gate = await completed(
        services,
        operationId(task.taskId, 'answer_gate', input.repairCount),
        assertAnswerGateOutcome,
      );
      if (gate.verdict !== 'needs_review') {
        throw new Error(`answerActorsV2: review requires needs_review gate verdict, got ${gate.verdict}`);
      }

      const citations = await Promise.all(gate.promotion.citations.map(async citation => {
        const evidence = await registryStore.evidenceByCandidateRef(citation.candidateRef);
        if (!evidence) {
          throw new Error(`answerActorsV2: evidence missing for candidate ${citation.candidateRef}`);
        }
        return {
          alias: citation.alias,
          sourceType: evidence.sourceType,
          quote: evidence.payload.quote,
          sourceFacts: evidence.payload.sourceFacts,
        };
      }));

      // BEV-368 R3：repairCount>=1 且此前记录过 blocking codes → 封闭复审，携带原
      // material violation 的完整记录（code + analysis/claimExcerpt），不只是 code 清单，
      // 任务收窄为逐条判断"是否已修复"（reviewServiceV2.ts / REVIEW_SYSTEM_PROMPT_V2）。
      const isClosedReReview = input.repairCount >= 1
        && !!input.reviewBlockingCodes && input.reviewBlockingCodes.length > 0;
      let priorViolations: ReviewV2PriorViolation[] | undefined;
      if (isClosedReReview) {
        const firstReview = await completed(
          services,
          operationId(task.taskId, 'answer_review', 0),
          assertSemanticReviewResult,
        );
        priorViolations = blockingChecksV2(firstReview.checks).map(check => ({
          code: check.code,
          analysis: check.analysis,
          ...(check.claimExcerpt ? { claimExcerpt: check.claimExcerpt } : {}),
        }));
      }

      const id = operationId(task.taskId, 'answer_review', input.repairCount);
      const result = await withPhaseEvents(services, task, 'review', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'review',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertSemanticReviewResult,
        execute: () => reviewer.review({
          contract: session.contract,
          answerDraft: submission.answerDraft,
          coverage: submission.coverage,
          limitations: submission.limitations,
          citations,
          ...(priorViolations && priorViolations.length > 0 ? { priorViolations } : {}),
        }, signal),
      }));
      traceV2AnswerReview(session.researchSessionId, result);
      return result;
    },

    repairAnswer: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerRepairOutput> => {
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const session = await requireSession(outcome.researchSessionId);
      const submission = submissionFrom(outcome);

      const gate = await completed(
        services,
        operationId(task.taskId, 'answer_gate', 0),
        assertAnswerGateOutcome,
      );
      let issues: RepairV2Issue[];
      let trigger: 'gate_mechanical_fail' | 'review_blocking';
      if (gate.verdict === 'mechanical_fail') {
        trigger = 'gate_mechanical_fail';
        issues = gate.issues.map(issue => ({ code: issue.code, message: issue.message }));
      } else {
        trigger = 'review_blocking';
        const review = await completed(
          services,
          operationId(task.taskId, 'answer_review', 0),
          assertSemanticReviewResult,
        );
        issues = blockingChecksV2(review.checks).map(check => ({ code: check.code, message: check.analysis }));
      }
      traceV2AnswerRepair(session.researchSessionId, { trigger, repairCount: input.repairCount, issueCount: issues.length });

      const citableCandidates = await registryStore.citableCandidatesForSession(session.researchSessionId);
      const allowlist: RepairAllowlistEntry[] = citableCandidates.map(candidate => ({
        alias: aliasFor(candidate.aliasOrdinal),
        sourceType: candidate.sourceType,
        summary: summaryOfCandidate(candidate),
        // BEV-377 P1-3：供模型判断这条材料是否支持某个论断，从而把非法引用改挂到合法
        // 别名，而不是只能删除（见 repairServiceV2.ts RepairAllowlistEntry 头注释）。
        excerpt: candidate.snippet.slice(0, 200),
      }));

      const id = operationId(task.taskId, 'answer_repair', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertAnswerRepairOutput,
        execute: () => repairer.repair({
          answerDraft: submission.answerDraft,
          coverage: submission.coverage,
          limitations: submission.limitations,
          contract: session.contract,
          issues,
          allowlist,
        }, signal),
      }));
    },

    finalizeAnswer: async (input: WorkflowActorInput, signal: AbortSignal) => {
      void signal;
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const repaired = await loadRepairedIfAny(task, input);
      const submission = submissionFrom(outcome, repaired);
      const gate = await completed(
        services,
        operationId(task.taskId, 'answer_gate', input.repairCount),
        assertAnswerGateOutcome,
      );
      if (gate.verdict !== 'low_risk' && gate.verdict !== 'needs_review') {
        throw new Error(`answerActorsV2: finalize requires a passing gate verdict, got ${gate.verdict}`);
      }

      const evidenceByCandidateRef = new Map<string, EvidenceV2Record>();
      for (const citation of gate.promotion.citations) {
        const evidence = await registryStore.evidenceByCandidateRef(citation.candidateRef);
        if (evidence) evidenceByCandidateRef.set(citation.candidateRef, evidence);
      }

      const id = operationId(task.taskId, 'finalize', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: async () => {
          const finalAnswer = renderFinalAnswerV2({
            answerDraft: submission.answerDraft,
            coverage: submission.coverage,
            limitations: submission.limitations,
            citations: gate.promotion.citations,
            evidenceByCandidateRef,
          });
          traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'finalize', coverage: finalAnswer.coverage });
          return finalAnswer;
        },
      }));
    },

    fallbackAnswerV2: async (input: WorkflowActorInput, signal: AbortSignal) => {
      void signal;
      const task = await taskFor(services, input.taskId);
      const outcome = await loadOutcome(task, input.probeAttempt);
      const repaired = await loadRepairedIfAny(task, input);
      const submission = submissionFrom(outcome, repaired);
      const evidence = await registryStore.evidenceForSession(outcome.researchSessionId);

      const id = operationId(task.taskId, 'fallback', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: async () => {
          const degradedNote = await reviewDegradedLimitation(services, task.taskId, input.repairCount);
          const limitations = degradedNote
            ? [...(submission.limitations ?? []), degradedNote]
            : submission.limitations;
          const summary = buildFallbackSummaryV2({ evidence, limitations });
          if (summary) {
            traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'fallback', coverage: summary.coverage });
            return summary;
          }
          // BEV-368 E3：Evidence 表为空不代表没有可摘材料——退查登记簿 citable 候选
          // （见 answer/answerGate.ts 同一层判断、answer/fallbackSummaryV2.ts 头注释）。
          const citableCandidates = await registryStore.citableCandidatesForSession(outcome.researchSessionId);
          const candidateSummary = buildFallbackSummaryV2FromCandidates({ candidates: citableCandidates, limitations });
          if (candidateSummary) {
            traceV2AnswerFinalize(
              outcome.researchSessionId,
              { destination: 'fallback', coverage: candidateSummary.coverage },
            );
            return candidateSummary;
          }
          traceV2AnswerFinalize(outcome.researchSessionId, { destination: 'no_evidence_blocked' });
          throw new NoFallbackEvidenceError(task.taskId);
        },
      }));
    },
  };
}
