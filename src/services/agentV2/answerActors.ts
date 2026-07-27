/**
 * answerActors.ts — 作答环 actor：answerDirect/finalize/summarizeEvidence（BEV-364；BEV-375 收窄）
 *
 * BEV-375：v1 固定阶段链下线，compose/review/repair 三个 actor（连同 workflowMachine.ts 的
 * answering/reviewing/repairing 三个状态）一并删除——研究环只走 researcherLoop
 * （services.researcherLoop 恒装配），不再有第二条经 AnswerService.compose/review/repair
 * 编排答案草稿的路径。finalize 保留：它是纯代码渲染（不调模型），且 workflowMachine.ts
 * 的 finalizing 状态原样保留（现只作为遗留 machine 状态存在，recovery.ts 不再路由进它，
 * 遗留恢复统一收口到 summarizing_evidence，见 recovery.ts 头注释）。
 *
 * summarizeEvidence 是 BEV-364 新增的兜底 actor（决策三）：research 结果无法交付通过审查
 * 的完整回答时，调 AnswerService 之外的纯代码渲染（answer/fallbackSummary.ts，不走模型）。
 * findings 与 evidenceLedger 都拿不出可摘内容时抛 NoFallbackEvidenceError，状态机的
 * summarizing_evidence.onError 交给 fallbackFailure() 收口进 failing
 * （retryable: true，即需求的"展示生成失败并提供重试"）。BEV-375 起，这是遗留 v1 研究结果
 * （ResearchPhaseResult 形状）恢复时唯一的作答收口路径——recovery.ts 不再回放已删除的
 * compose/review/repair 中间态。
 */

import {
  assertAnswerDraft,
  assertFinalAnswer,
  assertProbeDecision,
  assertResearchPhaseResult,
  type FinalAnswer,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import type { AgentWorkflowServices } from './services';
import { buildFallbackSummary, NoFallbackEvidenceError } from './answer/fallbackSummary';
import { call, completed, taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

// 类定义搬到 answer/fallbackSummary.ts（叶子模块，避免 workflowMachineHelpers 反向依赖本文件）；
// 这里 re-export 保住既有 import 路径
export { NoFallbackEvidenceError } from './answer/fallbackSummary';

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
