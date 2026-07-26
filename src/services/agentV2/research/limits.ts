/**
 * research/limits.ts — 研究环上限常量（BEV-363）
 *
 * 单独成文件而非塞进 researchService.ts：上限是「跨 Planner / Scheduler / Supervisor 都要读」
 * 的共享口径，写在任一实现文件里都会让另两个反向依赖实现。同 probeAttempts.ts 的取舍。
 */

import type { ResearchBudget } from '../protocol';

/**
 * 一次研究最多拆几个问题。超过 5 个的计划在实践中不是「更周全」，
 * 而是把预算摊薄到每个问题都搜不透——宁可少而深。
 */
export const MAX_RESEARCH_QUESTIONS = 5;

/**
 * 一次研究的检索预算。searchCalls 按「每问题约两轮」定：5 个问题 × 2 轮 + 2 次回旋；
 * readCalls 是 web 摘要不足时补正文的次数；timeMs 是整轮研究的墙钟上限。
 */
export const DEFAULT_RESEARCH_BUDGET: ResearchBudget = {
  searchCalls: 12,
  readCalls: 6,
  timeMs: 120_000,
};
