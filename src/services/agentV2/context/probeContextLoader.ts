/**
 * context/probeContextLoader.ts — 从仓库取会话记忆并组装 ProbeContext（BEV-362）
 *
 * 定位：Builder 本体（buildProbeContext）是纯函数；本模块只负责「读仓库 → 调 Builder」这层胶水，
 * 让 workflow actor 保持精简，也让 ProbeService 依旧只消费终态上下文、不碰数据库。
 *
 * 调用时机：必须在幂等操作 **认领之后、真正执行阶段之内** 调用。
 * 若在 runIdempotentOperation 之前预取，已完成操作的重放会白跑两次查询，
 * 且读取失败会在认领前抛错，把「本可从持久结果恢复」的任务变成硬失败。
 */

import type {
  FrozenTask,
  PendingDecision,
  ProbeContext,
  ProbeContextDecision,
} from '../protocol';
import type { AgentRepository } from '../services';
import { buildProbeContext } from './probeContext';

/**
 * 把挂起决策还原成模型可理解的决议：必须带上选中项的 label 与 targetRefs。
 * 只回传 optionId（形如 `book:42`）时，模型既无法还原用户选的是哪本书，
 * 也拼不出合法 ScopeTarget（label 为必填），会陷入重复澄清或直接校验失败。
 */
export function toContextDecision(pending: PendingDecision): ProbeContextDecision {
  const selectedId = pending.resolution?.optionId;
  const option = selectedId
    ? pending.options.find(o => o.id === selectedId)
    : undefined;
  return {
    originalQuestion: pending.question,
    freeText: pending.resolution?.freeText?.trim() || undefined,
    selectedOption: option
      ? { id: option.id, label: option.label, targetRefs: option.targetRefs }
      : selectedId
        // 选项已不在列表中（决策定义变更）：至少保留 id，不要静默丢掉用户的选择
        ? { id: selectedId, label: selectedId }
        : undefined,
  };
}

/** 本次探测是否要带上已解决的挂起决策（仅当它正是驱动本轮重探的那个） */
export function resolvedDecisionFor(
  pending: PendingDecision | null,
  probeAttempt: number,
): PendingDecision | undefined {
  return pending?.resolvedAt && pending.nextProbeAttempt === probeAttempt
    ? pending
    : undefined;
}

/** 读会话记忆并组装终态 ProbeContext */
export async function loadProbeContext(
  repository: AgentRepository,
  task: FrozenTask,
  resolved?: PendingDecision,
): Promise<ProbeContext> {
  const conversationId = task.request.conversationId;
  const [recentTurns, rollingSummary] = await Promise.all([
    repository.loadRecentTurns(conversationId),
    repository.loadRollingSummary(conversationId),
  ]);
  return buildProbeContext({
    task,
    recentTurns,
    rollingSummary,
    pendingDecision: resolved ? toContextDecision(resolved) : undefined,
  });
}
