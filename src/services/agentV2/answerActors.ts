/**
 * answerActors.ts — 作答环 actor：answerDirect/compose/review/repair/finalize/
 * summarizeEvidence（BEV-364）
 *
 * 前五个从 workflowActors.ts 纯搬运（BEV-364：原文件已超 400 行约束，拆分不改行为）。
 * summarizeEvidence 是本期新增的兜底 actor（决策三）：Repair 后第二次 review 仍未通过时，
 * 不再进 failing，改调 AnswerService 之外的纯代码渲染（answer/fallbackSummary.ts，不走
 * 模型）。没有任何 supported/contradicted finding 可展示时抛 NoFallbackEvidenceError，
 * 状态机的 summarizing_evidence.onError 统一按 validationFailure() 收口进 failing
 * （retryable: true，即需求的"展示生成失败并提供重试"）。
 */

import {
  assertAnswerDraft,
  assertAnswerValidation,
  assertFinalAnswer,
  assertProbeDecision,
  assertResearchPhaseResult,
  type AnswerDraft,
  type AnswerValidation,
  type FinalAnswer,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import type { AgentWorkflowServices } from './services';
import { buildFallbackSummary } from './answer/fallbackSummary';
import { call, completed, taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

export class NoFallbackEvidenceError extends Error {
  constructor(taskId: string) {
    super(`No supported/contradicted finding to summarize for task: ${taskId}`);
    this.name = 'NoFallbackEvidenceError';
  }
}

export function createAnswerActors(services: AgentWorkflowServices) {
  const now = services.now ?? (() => new Date().toISOString());

  return {
    answerDirect: async (input: WorkflowActorInput, signal: AbortSignal): Promise<FinalAnswer> => {
      const task = await taskFor(services, input.taskId);
      const probe = await completed(
        services,
        operationId(task.taskId, 'probe', input.probeAttempt),
        assertProbeDecision,
      );
      if (probe.kind !== 'direct') throw new Error('Direct answer requires direct decision');
      const id = operationId(task.taskId, 'direct', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: () => services.answer.answerDirect({ ...call(id, signal), task, decision: probe }),
      }));
    },

    compose: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerDraft> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      if (research.kind !== 'completed') throw new Error('Answer requires completed research');
      const id = operationId(task.taskId, 'compose', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.probeAttempt,
        recover: input.recover,
        now,
        validate: assertAnswerDraft,
        execute: () => services.answer.compose({ ...call(id, signal), task, researchOutput: research.output }),
      }));
    },

    review: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerValidation> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      if (research.kind !== 'completed') throw new Error('Review requires completed research');
      const draftId = input.repairCount === 0 ? 'compose' : 'repair';
      const draft = await completed(
        services,
        operationId(task.taskId, draftId, input.probeAttempt),
        assertAnswerDraft,
      );
      const reviewAttempt = input.probeAttempt * 2 + input.repairCount;
      const id = operationId(task.taskId, 'review', reviewAttempt);
      return withPhaseEvents(services, task, 'review', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'review',
        operationId: id,
        attempt: reviewAttempt,
        recover: input.recover,
        now,
        validate: assertAnswerValidation,
        execute: () => services.answer.review({ ...call(id, signal), task, researchOutput: research.output, draft }),
      }));
    },

    repair: async (input: WorkflowActorInput, signal: AbortSignal): Promise<AnswerDraft> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      const draft = await completed(
        services,
        operationId(task.taskId, 'compose', input.probeAttempt),
        assertAnswerDraft,
      );
      const validation = await completed(
        services,
        operationId(task.taskId, 'review', input.probeAttempt * 2),
        assertAnswerValidation,
      );
      if (research.kind !== 'completed') throw new Error('Repair requires completed research');
      const id = operationId(task.taskId, 'repair', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: 0,
        recover: input.recover,
        now,
        validate: assertAnswerDraft,
        execute: () => services.answer.repair({
          ...call(id, signal),
          task,
          researchOutput: research.output,
          draft,
          validation,
        }),
      }));
    },

    finalize: async (input: WorkflowActorInput, signal: AbortSignal): Promise<FinalAnswer> => {
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      const draft = await completed(
        services,
        operationId(task.taskId, input.repairCount === 0 ? 'compose' : 'repair', input.probeAttempt),
        assertAnswerDraft,
      );
      if (research.kind !== 'completed') throw new Error('Finalize requires completed research');
      const id = operationId(task.taskId, 'finalize', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: () => services.answer.finalize({
          ...call(id, signal),
          task,
          researchOutput: research.output,
          draft,
        }),
      }));
    },

    summarizeEvidence: async (input: WorkflowActorInput, signal: AbortSignal): Promise<FinalAnswer> => {
      void signal; // 纯代码渲染，不发起可中止的网络调用
      const task = await taskFor(services, input.taskId);
      const research = await completed(
        services,
        operationId(task.taskId, 'research', input.probeAttempt),
        assertResearchPhaseResult,
      );
      if (research.kind !== 'completed') throw new Error('Fallback requires completed research');
      const id = operationId(task.taskId, 'fallback', input.probeAttempt);
      return withPhaseEvents(services, task, 'answer', now, () => runIdempotentOperation({
        repository: services.repository,
        task,
        phase: 'answer',
        operationId: id,
        attempt: input.repairCount,
        recover: input.recover,
        now,
        validate: assertFinalAnswer,
        execute: async () => {
          const summary = buildFallbackSummary(research.output);
          if (!summary) throw new NoFallbackEvidenceError(task.taskId);
          return summary;
        },
      }));
    },
  };
}
