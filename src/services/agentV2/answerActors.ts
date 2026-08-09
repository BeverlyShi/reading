/**
 * answerActors.ts — 作答环 actor：answerDirect（BEV-364 拆出；BEV-375/368/P2-9 逐步收窄）
 *
 * BEV-375：v1 固定阶段链下线，compose/review/repair 三个 actor（连同 workflowMachine.ts 的
 * answering/reviewing/repairing 三个状态）一并删除——研究环只走 researcherLoop
 * （services.researcherLoop 恒装配），不再有第二条经 AnswerService.compose/review/repair
 * 编排答案草稿的路径。BEV-368 review 删除了恢复链路永不可达的 finalize actor；P2-9 第二批
 * 删除了只服务遗留 v1 研究结果恢复的 summarizeEvidence actor（recovery.ts 已不再产出
 * 'summarizing_evidence'，论证见其头注释）。v2 终端作答闸门的 actor 在 answerActorsV2.ts。
 */

import {
  assertFinalAnswer,
  assertProbeDecision,
  type FinalAnswer,
} from './protocol';
import { operationId, runIdempotentOperation } from './operation';
import { loadReusableFinalAnswer, PriorAnswerReuseInvalidError } from './probe/priorAnswerReuse';
import type { AgentWorkflowServices } from './services';
import { call, completed, taskFor, withPhaseEvents, type WorkflowActorInput } from './workflowActorShared';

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
      const reused = probe.kind === 'investigate' ? probe.reusedPriorAnswer : undefined;
      if (probe.kind !== 'direct' && !reused) {
        throw new Error('Direct answer requires direct decision or validated prior answer');
      }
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
        execute: async () => {
          if (reused) {
            const final = await loadReusableFinalAnswer(services.repository, task, reused);
            // 抛可识别信号而非普通 Error：workflowMachine 的 answering_direct 据此降级回
            // researching（方案 §3.9）。此时 direct operation 只是 claimed/running，没有
            // completed 结果落库；降级后走的 research operation 是另一个 id，不冲突。
            if (!final) throw new PriorAnswerReuseInvalidError(reused.taskIdentityKey);
            return final;
          }
          if (probe.kind !== 'direct') throw new Error('Direct decision is missing');
          return services.answer.answerDirect({ ...call(id, signal), task, decision: probe });
        },
      }));
    },
  };
}
