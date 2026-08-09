/**
 * research/loopGuard.ts — Researcher Loop 兜底终止闸（BEV-375）
 *
 * loopDriver.ts 的 mainLoop 每轮工具结果落地后、下一轮模型调用前都会 `await guard.check(...)`
 * （见 loopTypes.ts LoopGuard 头注释）。BEV-372 只留了默认永续实现（neverStopGuard，见
 * loopDriver.ts），本文件补上真正会触发的实现：轮次/检索/翻页/墙钟任一耗尽 → 强制收口；
 * 连续多轮语义零进展 → 同样强制收口。整轮仅因可修复协议错误被拒时不消耗这份预算，改走
 * 独立且有限的 protocol-repair 预算，避免把调用格式错误误判为检索方向无效，也避免无限修复。
 *
 * 触发即 blocked 的例外：force_closure 条件已命中，但会话内一条 citable 候选都没有——
 * 没有任何可引用材料时，再花一次模型调用去争取 partial 答案没有意义（作答闸门的
 * no_citations 机械检查最终也会拒它），不如直接如实阻塞。
 *
 * 连续无进展判定从持久化事实派生（候选登记 + transcript，不在内存记状态）：
 * loopDriver 每次调用都是新的 LoopGuard 实例读同一个 deps，跨进程重建后这个判定天然不归零，
 * 与「已完成的工作不重做」同一套幂等哲学（BEV-367 边界）——如果改成内存计数器，重启一次
 * 计数器就清零，等于放过了本该在上一进程里就该收口的一次空转。
 */

import {
  parseAlias,
  type EvidenceGoal,
  type QuestionComplexity,
  type ResearchBudgetState,
  type ResearchProgress,
  type SearchCandidateRecord,
  type TranscriptEntry,
} from '../protocol';
import type { LoopGuard, LoopGuardVerdict } from './loopTypes';
import { COVERAGE_SEARCH_CALLS_BUDGET, SINGLE_POINT_SEARCH_CALLS_BUDGET } from './limits';
import { deriveEntranceAssessment, parseEvidenceAssessment } from './evidenceAssessment';
import {
  applyProgressProposal,
  applyResearchProgressUpdate,
  parseResearchProgressUpdate,
  progressFromEntrance,
  TRANSITION_REJECTION_CODES,
} from './researchProgress';
import { reduceResearchTurnProgress, type ResearchTurnProgress } from './turnProgress';

export interface ResearchLoopLimits {
  /** Researcher 决策轮上限（不含 Probe 建立清单的 Turn 0） */
  maxTurns: number;
  /** = 会话 budgetLimits.searchCalls，guard 侧独立配置一份，不反查 session（deriveBudgetState 已带 limits，但 guard 只信自己的固定上限，不受任务级配置漂移影响） */
  maxSearchCalls: number;
  maxPageReads: number;
  /** 跨进程累计墙钟（ms），对应 session.elapsedMs */
  maxElapsedMs: number;
  /** 连续多少个语义研究轮零新增候选即判定空转（协议修复轮不计入） */
  maxConsecutiveNoNewCandidateTurns: number;
  /** 连续多少轮只有可修复协议拒绝后，独立判定协议修复耗尽 */
  maxConsecutiveProtocolRepairTurns: number;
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
  maxConsecutiveProtocolRepairTurns: 2,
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
  /** 已持久化 transcript；协议修复轮只能从结构化 errorCode 判定，不解析自然语言结果 */
  loadTranscript?: (researchSessionId: string) => Promise<TranscriptEntry[]>;
  /** citable 候选是否为空，决定 force_closure 命中时是直接 blocked 还是放行收口轮 */
  citableCandidatesForSession: (researchSessionId: string) => Promise<SearchCandidateRecord[]>;
}

function budgetExceeded(limits: ResearchLoopLimits, turnCount: number, budget: ResearchBudgetState): string | null {
  // turnCount 同时是下一个 transcript turnIndex，因此仍保留 MAX(turn_index)+1
  // 的持久化语义。预算只扣除 Probe 建立研究清单的 Turn 0，避免把
  // begin_research 误当成 Researcher 已消耗的一轮。
  const completedResearcherTurns = Math.max(0, turnCount - 1);
  if (completedResearcherTurns >= limits.maxTurns) return 'max_turns';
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
function noProgressExceeded(
  turnCount: number,
  limits: ResearchLoopLimits,
  progress: Map<number, ResearchTurnProgress>,
): boolean {
  let semanticNoProgressTurns = 0;
  for (let turnIndex = turnCount - 1; turnIndex >= 0; turnIndex -= 1) {
    const state = progress.get(turnIndex) ?? 'semantic_no_progress';
    if (state === 'progress') return false;
    if (state === 'protocol_repair' || state === 'neutral') continue;
    semanticNoProgressTurns += 1;
    if (semanticNoProgressTurns >= limits.maxConsecutiveNoNewCandidateTurns) return true;
  }
  return false;
}

function protocolRepairExceeded(
  turnCount: number,
  limits: ResearchLoopLimits,
  progress: Map<number, ResearchTurnProgress>,
): boolean {
  let repairTurns = 0;
  for (let turnIndex = turnCount - 1; turnIndex >= 0; turnIndex -= 1) {
    const state = progress.get(turnIndex) ?? 'semantic_no_progress';
    if (state === 'neutral') continue;
    if (state !== 'protocol_repair') return false;
    repairTurns += 1;
    if (repairTurns >= limits.maxConsecutiveProtocolRepairTurns) return true;
  }
  return false;
}

function duplicateQueryLoopExceeded(
  turnCount: number,
  limits: ResearchLoopLimits,
  transcript: TranscriptEntry[],
): boolean {
  const byTurn = new Map<number, Array<Extract<TranscriptEntry, { kind: 'tool_result' }>>>();
  for (const entry of transcript) {
    if (entry.kind !== 'tool_result') continue;
    const entries = byTurn.get(entry.turnIndex) ?? [];
    entries.push(entry);
    byTurn.set(entry.turnIndex, entries);
  }
  let duplicateTurns = 0;
  for (let turnIndex = turnCount - 1; turnIndex >= 0; turnIndex -= 1) {
    const results = byTurn.get(turnIndex) ?? [];
    if (results.length === 0 || results.some(result => result.errorCode !== 'duplicate_query')) return false;
    duplicateTurns += 1;
    if (duplicateTurns >= limits.maxConsecutiveNoNewCandidateTurns) return true;
  }
  return false;
}

/**
 * 重放归约时不再校验别名合法性——那是落地时 toolGate/loopLand 的职责，被拒的调用带 errorCode
 * 天然不参与重放。这里把 transcript 里出现过的别名一律视为已知，免得 guard 为了重放既成事实
 * 再引一份 registry 依赖（两处判定迟早漂移）。
 */
function aliasOrdinalsInTranscript(transcript: TranscriptEntry[]): Set<number> {
  const ordinals = new Set<number>();
  const add = (alias: string): void => {
    const ordinal = parseAlias(alias);
    if (ordinal !== null) ordinals.add(ordinal);
  };
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of entry.toolCalls) {
      for (const dimension of parseEvidenceAssessment(call.input.assessment)?.answerDimensions ?? []) {
        dimension.supportingAliases.forEach(add);
      }
      for (const patch of parseResearchProgressUpdate(call.input)?.patches ?? []) {
        patch.supportingAliases.forEach(add);
      }
    }
  }
  return ordinals;
}

/** attempts/lastUpdatedTurn 是记账字段，只有维度状态与支撑别名的变化才算研究进展有变化。 */
function progressStateEqual(a: ResearchProgress, b: ResearchProgress): boolean {
  return a.answerDimensions.length === b.answerDimensions.length
    && a.answerDimensions.every((dimension, index) => {
      const other = b.answerDimensions[index];
      return other.id === dimension.id
        && other.status === dimension.status
        && other.supportingAliases.length === dimension.supportingAliases.length
        && other.supportingAliases.every((alias, aliasIndex) => alias === dimension.supportingAliases[aliasIndex]);
    });
}

/**
 * 只有实质推进了 ResearchProgress 的 update_research_progress 才把该轮记为进展：no-op update
 * （维度已 supported 且没带来新别名）落地照样成功，若也算进展，模型每轮补一发空 patch 就能
 * 永久绕开空转闸。实质性从 researchProgress.ts 的归约器逐轮增量重算（一次遍历，不解析结果
 * 展示文本），因此同一份持久化数据跨进程重建判定不变。
 */
function markMaterialProgressUpdates(
  transcript: TranscriptEntry[],
  turnProgress: Map<number, ResearchTurnProgress>,
): void {
  const entrance = deriveEntranceAssessment(transcript);
  // 没有入口清单时 update 在落地阶段就被拒了（prior 为 undefined → invalid_progress_update），
  // 不存在需要判定的成功 update。
  if (!entrance) return;
  const results = new Map<string, Extract<TranscriptEntry, { kind: 'tool_result' }>>();
  for (const entry of transcript) {
    if (entry.kind === 'tool_result') results.set(`${entry.turnIndex}:${entry.toolUseId}`, entry);
  }
  const knownAliases = aliasOrdinalsInTranscript(transcript);
  const begin = transcript.find(entry => entry.kind === 'assistant'
    && entry.toolCalls.some(call => call.tool === 'begin_research'));
  let progress = progressFromEntrance(entrance, begin?.turnIndex ?? 0);

  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of entry.toolCalls) {
      const result = results.get(`${entry.turnIndex}:${call.toolUseId}`);
      if (!result) continue;
      if (call.tool === 'update_research_progress') {
        const update = result.isError ? undefined : parseResearchProgressUpdate(call.input);
        const transition = update && applyResearchProgressUpdate(progress, update, knownAliases, entry.turnIndex);
        if (!transition?.ok) continue;
        if (!progressStateEqual(progress, transition.progress)) turnProgress.set(entry.turnIndex, 'progress');
        progress = transition.progress;
        continue;
      }
      // 检索调用携带的 assessment 提案同样改变进展状态，不重放就会把「早已 supported」误判成
      // 首次落位，让后续 no-op update 看起来有实质。
      if (call.tool !== 'search_books' && call.tool !== 'search_web') continue;
      const proposal = parseEvidenceAssessment(call.input.assessment);
      if (!proposal || TRANSITION_REJECTION_CODES.has(result.errorCode ?? '')) continue;
      const transition = applyProgressProposal(progress, proposal, knownAliases, entry.turnIndex);
      if (transition.ok) progress = transition.progress;
    }
  }
}

export function createLoopGuard(limits: ResearchLoopLimits, deps: LoopGuardDeps): LoopGuard {
  return {
    async check(stats): Promise<LoopGuardVerdict> {
      const { researchSessionId, turnCount, budget, evidenceGoal, complexity } = stats;
      const activeLimits = effectiveLimits(limits, evidenceGoal, complexity);
      const exceededDimension = budgetExceeded(activeLimits, turnCount, budget);
      let dimension = exceededDimension;
      if (!dimension) {
        const counts = await deps.newCandidateCountsByTurn(researchSessionId);
        const transcript = deps.loadTranscript ? await deps.loadTranscript(researchSessionId) : [];
        const progress = reduceResearchTurnProgress(transcript, counts);
        markMaterialProgressUpdates(transcript, progress);
        dimension = protocolRepairExceeded(turnCount, activeLimits, progress)
          ? 'protocol_repair_exhausted'
          : noProgressExceeded(turnCount, activeLimits, progress)
            ? duplicateQueryLoopExceeded(turnCount, activeLimits, transcript)
              ? 'duplicate_query_loop'
              : 'no_progress'
            : null;
      }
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
