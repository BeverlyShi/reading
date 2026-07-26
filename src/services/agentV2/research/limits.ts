/**
 * research/limits.ts — 研究环上限常量（BEV-363）
 *
 * 单独成文件而非塞进 researchService.ts：上限是「跨 Planner / Scheduler / Supervisor 都要读」
 * 的共享口径，写在任一实现文件里都会让另两个反向依赖实现。同 probeAttempts.ts 的取舍。
 */

/**
 * 一次研究最多拆几个问题。超过 5 个的计划在实践中不是「更周全」，
 * 而是把预算摊薄到每个问题都搜不透——宁可少而深。
 */
export const MAX_RESEARCH_QUESTIONS = 5;
