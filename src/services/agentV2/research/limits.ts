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

/**
 * Supervisor 最多督导几轮。触顶不算失败——已有证据就按 partial 收口交给作答环，
 * 让用户看到「查到了这些、还差这些」，比空转到预算见底有用得多。
 * 实际生效的轮次上限按问题数收缩，见 researchService.ts 主循环（单问题计划不该陪多
 * 问题计划一起跑满这个上限）。
 */
export const MAX_SUPERVISOR_ROUNDS = 6;

/** 一批检索的并发上限。再高只会同时压向量库与联网供应商，换不来更快的收敛 */
export const MAX_BATCH_CONCURRENCY = 3;

/** 单条检索动作的超时。超时按失败记一次尝试，不拖垮整批 */
export const ACTION_TIMEOUT_MS = 20_000;

/** 单条书内检索取回的段数上限 */
export const BOOK_SEARCH_TOP_K = 6;

/**
 * 进 Supervisor payload 的单条动作命中数上限。BOOK_SEARCH_TOP_K 已经卡住书内检索，
 * 这条主要约束联网结果——供应商一次回多少条不由我们决定。
 *
 * 被截掉的命中在本轮不可能被登记成证据（模型看不到就引不到），故取值不低于
 * BOOK_SEARCH_TOP_K：书内检索永远整批可见，只有超量的联网结果会被裁。
 */
export const PAYLOAD_RESULTS_PER_ACTION = BOOK_SEARCH_TOP_K;

/**
 * 进 Supervisor payload 的单问题尝试史条数上限（先按 queryFingerprint 去重再算）。
 * 尝试史每轮只增不减，6 轮下来能累到几十条，而它的作用只是「别再搜同一个方向」。
 */
export const PAYLOAD_ATTEMPTS_PER_QUESTION = 8;

/**
 * 进 Planner payload 的资源条数上限。topic 展开可能是整个书架，而 Planner 只需要
 * 看到能选的 targetRefs——列到几百本时它既选不准也把预算烧在读清单上。
 */
export const PAYLOAD_RESOURCES_MAX = 30;

/**
 * BEV-370：v2 自由工具循环 transcript 逐轮持久化的注入尺寸上限。
 * 单条工具结果 / 单轮全量分别设上限，超出部分由工具实现（BEV-371）裁剪后再落库与
 * 回灌模型——本 issue 只定常量，enforcement 不在此处。
 */
export const TRANSCRIPT_RESULT_MAX_CHARS = 2000;
export const TRANSCRIPT_TURN_MAX_CHARS = 8000;
