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
import { parseRef } from '../protocol';
import type { AgentRepository } from '../services';
import { recallTurns } from '../probe/recall';
import { buildProbeContext, isSummaryUsable } from './probeContext';

/**
 * BEV-380：从冻结焦点里收集书目类 ref（currentBook / mentionedResources）涉及的 bookId，
 * 供批量查语言。只看这两处——摘要 referents/挂起决策候选里的书目 ref 是次要场景，
 * 未覆盖时 available_refs 只是不带语言标注，不影响正确性。
 */
function bookIdsFromFocus(focus: FrozenTask['request']['focus']): string[] {
  const refs = [
    focus?.currentBook?.ref,
    ...(focus?.mentionedResources?.map(r => r.ref) ?? []),
  ];
  const ids = new Set<string>();
  for (const ref of refs) {
    if (!ref) continue;
    const parsed = parseRef(ref);
    if (parsed?.kind === 'book') ids.add(parsed.id);
  }
  return [...ids];
}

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

/**
 * 用户是否在 restricted 卡片上选了「允许本次检索」。
 * 只认本次驱动重探的那个决策：授权是一次性的，不得延续到后续问题（需求 §4）。
 */
export function retrievalGrantFrom(resolved?: PendingDecision): 'allow_once' | undefined {
  return resolved?.kind === 'restricted' && resolved.resolution?.optionId === 'allow_once'
    ? 'allow_once'
    : undefined;
}

/** 读会话记忆并组装终态 ProbeContext */
export async function loadProbeContext(
  repository: AgentRepository,
  task: FrozenTask,
  resolved?: PendingDecision,
): Promise<ProbeContext> {
  const conversationId = task.request.conversationId;
  const bookIds = bookIdsFromFocus(task.request.focus);
  const [recentTurnsRaw, rollingSummary, bookLanguages] = await Promise.all([
    repository.loadRecentTurns(conversationId),
    repository.loadRollingSummary(conversationId),
    bookIds.length > 0 ? repository.loadBookLanguages(bookIds) : Promise.resolve({}),
  ]);
  // 当前问题已由 task.userMessage 单独注入 task 块；这条 userMessageId 若也在
  // recentTurns 里，会造成双份注入。id 缺省（旧任务恢复等）时不过滤，保持兼容。
  const recentTurns = task.request.userMessageId
    ? recentTurnsRaw.filter(t => t.messageId !== task.request.userMessageId)
    : recentTurnsRaw;
  // 召回依赖摘要的 referents 索引，故必须排在摘要之后，不能并进上面的 Promise.all
  const recalledTurns = await recallTurns({
    userMessage: task.request.userMessage,
    summary: isSummaryUsable(rollingSummary) ? rollingSummary : undefined,
    load: ids => repository.loadTurnsByIds(ids),
  });
  return buildProbeContext({
    task,
    recentTurns,
    rollingSummary,
    // 焦点取自冻结的 request，不读实时状态——重放必须得到同一份输入
    focus: task.request.focus,
    recalledTurns,
    retrievalGrant: retrievalGrantFrom(resolved),
    pendingDecision: resolved ? toContextDecision(resolved) : undefined,
    bookLanguages,
  });
}
