/**
 * context/contextBudget.ts — 裁剪优先级表（方案 §5）
 *
 * 「谁先被牺牲」是一张表（数据），不是散落在各处的 if：片段自带优先级与 token 数，
 * 预算阶段只做一件事——按表从低到高砍到装得下为止。调整取舍是改表，不是改代码。
 *
 * 阶段 1 只落这张表（片段需要一个优先级位），预算执行随阶段 2 的流水线一起进来。
 */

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
  /** 旧工具原文：最先被压成回执 */
  toolWorkingSet: 20,
} as const;

/** 达到此优先级的片段永不裁剪——砍掉它们这一轮就没法问了 */
export const UNTRIMMABLE_PRIORITY = 100;
