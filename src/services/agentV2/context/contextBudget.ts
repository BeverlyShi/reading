/**
 * context/contextBudget.ts — 裁剪优先级表（方案 §5）
 *
 * 「谁先被牺牲」是一张表（数据），不是散落在各处的 if：片段自带优先级与 token 数，
 * 预算阶段只做一件事——按表从低到高砍到装得下为止。调整取舍是改表，不是改代码。
 *
 * 表在这里，执行也在这里：预算只认 priority 与 tokens 两个字段，不认任何片段的身份。
 */

import type { ContextSection, ExcludedSection } from '../protocol/contextCompiler';

/**
 * 优先级表：数字越大越晚被砍。刻意留出的空档是缓做项的插槽——将来做
 * Session Archive / User Memory，各写一个 Provider 注册进流水线即可，位置在这里已排好。
 */
export const SECTION_PRIORITY = {
  /** system 规则：不可裁剪 */
  systemRules: 100,
  /** 本轮问题：不可裁剪 */
  currentQuestion: 100,
  /** 运行环境 / taskScope / 检索沙箱：不可丢失，只可缩短书目展示 */
  runtimeContext: 90,
  /**
   * 大纲存在性提示那一行（PRD 13.5 第一层）：同属「用户此刻的处境」，与运行环境同档。
   * 它只有一行，砍它省不出多少 token，砍掉却会让模型以为这个主题没有大纲、上来就全建新的。
   */
  outlineHint: 90,
  /**
   * 点击入口预载的大纲骨架（PRD 13.5 第三层）：比那一行贵得多（整份结构），所以排在
   * 运行环境与存在性提示之下——真到了要砍的地步，模型还有 read_outline 这条退路，
   * 而运行环境砍掉就没有替代取法了。但它高于摘要：这一轮的活就是往这份结构上挂内容，
   * 砍掉它等于让模型闭着眼睛提交计划，比少带一段更早的记忆严重得多。
   */
  outlinePreload: 80,
  /** 本 Session 的已验证约束、会话全局桶、未决线程 */
  summaryGlobal: 70,
  /** 与 taskScope 匹配的摘要条目与旧答案 */
  summaryScoped: 60,
  /** 近期原文 */
  recentTurns: 50,
  /** 缓做插槽：命中的历史 Session 摘要 */
  sessionArchive: 40,
  /** 缓做插槽：相关 User Memory */
  userMemory: 35,
  /**
   * 预留位：Loop 内的工具消息目前不经这张预算表，由 agentDriver 的 compactToolContext 管理
   * （旧工具原文压成回执，经 tool_context_compacted 事件记账）。接入每轮 Manifest 时启用。
   */
  toolWorkingSet: 20,
} as const;

/** 达到此优先级的片段永不裁剪——砍掉它们这一轮就没法问了 */
export const UNTRIMMABLE_PRIORITY = 100;

export interface BudgetOutcome {
  /** 进 prompt 的片段，保持传入顺序（裁剪只做减法，不重排） */
  kept: ContextSection[];
  dropped: ExcludedSection[];
}

/**
 * 按优先级表裁到装得下为止。
 *
 * 排序口径：优先级低的先砍；同优先级砍靠前的——近期原文与工具轮次都是越早的越该让位，
 * 而这两类恰好是同优先级内条目最多的。
 *
 * limit <= 0 视为不设上限（阶段 2 的默认值：分区预算目前仍由上游各自把关，
 * 全局上限等评测定出数字再开）。砍光所有可裁片段仍超限时如实超出，不动不可裁剪的那几段：
 * 砍掉 system 或本轮问题，这一轮就没法问了。
 */
export function applyBudget(sections: readonly ContextSection[], limit: number): BudgetOutcome {
  const total = sections.reduce((sum, section) => sum + section.tokens, 0);
  if (limit <= 0 || total <= limit) return { kept: [...sections], dropped: [] };

  const victims = sections
    .map((section, index) => ({ section, index }))
    .filter(item => item.section.priority < UNTRIMMABLE_PRIORITY)
    .sort((a, b) => a.section.priority - b.section.priority || a.index - b.index);

  const droppedIndexes = new Set<number>();
  let used = total;
  for (const victim of victims) {
    if (used <= limit) break;
    droppedIndexes.add(victim.index);
    used -= victim.section.tokens;
  }

  const kept: ContextSection[] = [];
  const dropped: ExcludedSection[] = [];
  sections.forEach((section, index) => {
    if (droppedIndexes.has(index)) {
      dropped.push({ section, status: 'dropped_budget', reason: `预算不足（上限 ${limit}）` });
    } else {
      kept.push(section);
    }
  });
  return { kept, dropped };
}
