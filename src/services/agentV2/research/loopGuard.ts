/**
 * research/loopGuard.ts — Researcher Loop 兜底终止闸（BEV-375）
 *
 * loopDriver.ts 的 mainLoop 每轮工具结果落地后、下一轮模型调用前都会 `await guard.check(...)`
 * （见 loopTypes.ts LoopGuard 头注释）。BEV-372 只留了默认永续实现（neverStopGuard，见
 * loopDriver.ts），本文件补上真正会触发的实现：轮次/检索/翻页/墙钟任一耗尽 → 强制收口；
 * 连续多轮零新增候选（含整轮全被拒）→ 同样强制收口，防止模型在无效方向上空转到预算见底。
 *
 * 触发即 blocked 的例外：force_closure 条件已命中，但会话内一条 citable 候选都没有——
 * 没有任何可引用材料时，再花一次模型调用去争取 partial 答案没有意义（作答闸门的
 * no_citations 机械检查最终也会拒它），不如直接如实阻塞。
 *
 * 连续无进展判定从持久化事实派生（newCandidateCountsByTurn 现算，不在内存记状态）：
 * loopDriver 每次调用都是新的 LoopGuard 实例读同一个 deps，跨进程重建后这个判定天然不归零，
 * 与「已完成的工作不重做」同一套幂等哲学（BEV-367 边界）——如果改成内存计数器，重启一次
 * 计数器就清零，等于放过了本该在上一进程里就该收口的一次空转。
 */

import type { EvidenceGoal, QuestionComplexity, ResearchBudgetState, SearchCandidateRecord } from '../protocol';
import type { LoopGuard, LoopGuardVerdict } from './loopTypes';
import { COVERAGE_SEARCH_CALLS_BUDGET, SINGLE_POINT_SEARCH_CALLS_BUDGET } from './limits';

export interface ResearchLoopLimits {
  /** 轮次上限（含种子轮 turn 0） */
  maxTurns: number;
  /** = 会话 budgetLimits.searchCalls，guard 侧独立配置一份，不反查 session（deriveBudgetState 已带 limits，但 guard 只信自己的固定上限，不受任务级配置漂移影响） */
  maxSearchCalls: number;
  maxPageReads: number;
  /** 跨进程累计墙钟（ms），对应 session.elapsedMs */
  maxElapsedMs: number;
  /** 连续多少轮零新增候选（含全被拒）即判定空转 */
  maxConsecutiveNoNewCandidateTurns: number;
}

/**
 * 6 轮、12 次检索、6 次翻页、3 分钟墙钟。检索/翻页两维对齐 DEFAULT_RESEARCH_BUDGET
 * （research/limits.ts）；墙钟这一维**只在这里定义**——limits.ts 曾有个无人消费的
 * timeMs=120s 与此处的 180s 长期矛盾，已随 C1-b 删除，maxElapsedMs 是唯一生效口径。
 * maxTurns 按「单问题计划不该陪多问题计划跑满」的既有口径定；
 * 实测第二轮：定义题/单一事实类问题常见 7-9 轮单 query 串行试探（66-90s 白耗），
 * maxTurns 从 8 收紧到 6——v2 自由工具循环一轮可以是多个并行检索，6 轮仍比 v1 的
 * 6 轮督导上限（已删除的 MAX_SUPERVISOR_ROUNDS）宽松（那是「一轮=一次 Supervisor
 * 决策」的单位，这里一轮可并发多个检索）。
 */
export const DEFAULT_LOOP_LIMITS: ResearchLoopLimits = {
  maxTurns: 6,
  maxSearchCalls: 12,
  maxPageReads: 6,
  maxElapsedMs: 180_000,
  maxConsecutiveNoNewCandidateTurns: 2,
};

/**
 * coverage 任务专用覆盖（延迟优化第二轮）：实测概览题骨架注入后模型仍把 12 次检索预算
 * 烧光（8-9 轮、~60s 白耗）——骨架已覆盖结构信息，补搜必须限量，只覆盖 maxTurns/
 * maxSearchCalls 两维，其余（翻页/墙钟/无进展判定）仍随 DEFAULT_LOOP_LIMITS 走。
 * maxSearchCalls 复用 limits.ts 的 COVERAGE_SEARCH_CALLS_BUDGET（与 loopDriver.ts run()
 * 建会话时写入 session.budgetLimits.searchCalls 同一个真值，见该常量注释）。
 *
 * P0-4b（BEV-368 §8.5）：这里比对的 budget.spentSearchCalls 来自
 * persistence/registryAttemptStore.ts deriveBudgetState，已排除 coverage 会话 turn 0 的
 * bootstrap 消耗——本文件不需要（也不应该）再单独处理 bootstrap，判据只在一处维护。
 */
const COVERAGE_MAX_TURNS = 5;

/**
 * 延迟优化第三轮：单点题（complexity=single_point）预算硬闸，同 coverage 一样的模式——
 * 实测定义/单一事实类问题模型串行 6 轮近义改写检索（~45s），prompt 引导无效。
 * maxSearchCalls 复用 limits.ts 的 SINGLE_POINT_SEARCH_CALLS_BUDGET（与 loopDriver.ts run()
 * 建会话时写入 session.budgetLimits.searchCalls 同一个真值）。
 */
const SINGLE_POINT_MAX_TURNS = 3;

function effectiveLimits(
  limits: ResearchLoopLimits,
  evidenceGoal: EvidenceGoal | undefined,
  complexity: QuestionComplexity | undefined,
): ResearchLoopLimits {
  // coverage 优先级高于 complexity：normalize.ts 已把 coverage 任务的 complexity 恒滤为
  // undefined，这里的先后顺序只是双重保险，不依赖那份前置约定。
  if (evidenceGoal === 'coverage') {
    return { ...limits, maxTurns: COVERAGE_MAX_TURNS, maxSearchCalls: COVERAGE_SEARCH_CALLS_BUDGET };
  }
  if (complexity === 'single_point') {
    return { ...limits, maxTurns: SINGLE_POINT_MAX_TURNS, maxSearchCalls: SINGLE_POINT_SEARCH_CALLS_BUDGET };
  }
  return limits;
}

export interface LoopGuardDeps {
  /** 按 turn_index 聚合的新增候选数（persistence/registryAttemptStore.ts） */
  newCandidateCountsByTurn: (researchSessionId: string) => Promise<Map<number, number>>;
  /** citable 候选是否为空，决定 force_closure 命中时是直接 blocked 还是放行收口轮 */
  citableCandidatesForSession: (researchSessionId: string) => Promise<SearchCandidateRecord[]>;
}

function budgetExceeded(limits: ResearchLoopLimits, turnCount: number, budget: ResearchBudgetState): string | null {
  if (turnCount >= limits.maxTurns) return 'max_turns';
  if (budget.spentSearchCalls >= limits.maxSearchCalls) return 'max_search_calls';
  if (budget.spentPageReads >= limits.maxPageReads) return 'max_page_reads';
  if (budget.elapsedMs >= limits.maxElapsedMs) return 'max_elapsed_ms';
  return null;
}

/**
 * 最近 N 轮（turnCount-1 .. turnCount-N）是否连续零新增候选。turnCount 是「已经跑完的轮数」
 * （见 loopTypes.ts LoopGuardStats 注释），故最近一轮的 turnIndex = turnCount-1。
 * 历史轮数不足 N 时（研究刚起步）一律判 false——不能拿「还没攒够 N 轮」当「连续 N 轮无进展」。
 */
async function noProgressExceeded(
  researchSessionId: string,
  turnCount: number,
  limits: ResearchLoopLimits,
  deps: LoopGuardDeps,
): Promise<boolean> {
  if (turnCount < limits.maxConsecutiveNoNewCandidateTurns) return false;
  const counts = await deps.newCandidateCountsByTurn(researchSessionId);
  for (let i = 1; i <= limits.maxConsecutiveNoNewCandidateTurns; i += 1) {
    const turnIndex = turnCount - i;
    if ((counts.get(turnIndex) ?? 0) > 0) return false;
  }
  return true;
}

export function createLoopGuard(limits: ResearchLoopLimits, deps: LoopGuardDeps): LoopGuard {
  return {
    async check(stats): Promise<LoopGuardVerdict> {
      const { researchSessionId, turnCount, budget, evidenceGoal, complexity } = stats;
      const activeLimits = effectiveLimits(limits, evidenceGoal, complexity);
      const exceededDimension = budgetExceeded(activeLimits, turnCount, budget);
      const dimension = exceededDimension
        ?? (await noProgressExceeded(researchSessionId, turnCount, activeLimits, deps) ? 'no_progress' : null);
      if (!dimension) return 'continue';

      const citable = await deps.citableCandidatesForSession(researchSessionId);
      if (citable.length === 0) {
        return {
          blocked: {
            reasonCode: 'no_usable_evidence',
            message: '本次研究未能取回任何可引用的材料（书内命中或已读网页），继续检索也不会有更好的结果，如实终止。',
          },
        };
      }
      return { forceClosure: { dimension } };
    },
  };
}
