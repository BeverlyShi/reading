/**
 * research/researchAgentPolicy.ts — 研究环状态与路由的纯函数 Policy（方案 §3.1 / §3.6 / §3.8）
 *
 * 阶段 1（§五-阶段1 第 1-4 项）：先把状态和路由从 loopDriver 的条件分支里**抽成纯函数**，
 * 不改变模型职责、不接线——loopDriver/loopGuard/sufficiencyGate 的行为一个字不动，WP-6 才把
 * mainLoop 改成消费本文件。因此每个输入字段都必须在现状里有明确事实来源（见各字段注释），
 * 接线时能廉价构造出来，而不是要求现状先长出同名结构。
 *
 * 纯函数约束：输入全部来自参数，不 import 数据库、模型与 loopDriver；本文件只 import 类型、
 * 常量与另一个纯模块（researchStopReason.ts）。测试可完全离线跑。
 *
 * 三条必须显式建模的规则（§3.1 迁移优先级 3/6/7、§3.6 末段）：
 * 1. 最后一批证据先评估再收口——存在未评估 revision 时，guard 的收口请求让位于 ASSESS_EVIDENCE；
 * 2. assessment 绑定 revision——绑定的不是最新 revision 即 stale，禁止用于路由与 packaging；
 * 3. no-revision 未耗尽各自 streak 预算前按同一种意图恢复（P2-3：曾经的「首次至多一次 Resolver
 *    换向」已删除，Runtime 改为原地再问一次 Gate），耗尽后按 empty/duplicate/protocol 各自预算收口。
 *
 * canonical progress 合并与逐 gap blocked 事实已由阶段 3 接通（research/researchProgress.ts），
 * 本文件只消费它给出的 remainingGapsBlocked 结论。「意图无法直接映射时的补全」曾交给阶段 4 的
 * Action Resolver，P2-3 已删除该服务——这部分职责现在完全在 Runtime 侧（loopDriver.ts
 * repairAssessment），本文件不建模具体怎么补，只给出「还没到收口预算」这一个结论。
 */

import { DEFAULT_LOOP_LIMITS } from './loopGuard';
import type { LoopGuardVerdict } from './loopTypes';
import {
  isGuardClosureDimension,
  isBlockedReasonCode,
  stopReasonForBlockedReasonCode,
  stopReasonForGuardDimension,
  type GuardClosureDimension,
  type ResearchStopReason,
} from './researchStopReason';

// ── 状态（§3.1）─────────────────────────────────────────────────────────────

/**
 * 目标状态机的全部状态。`RESOLVE_NEXT_ACTION`/`RESOLVE_NEW_ACTION` 不是独立状态——它们是
 * ACQUIRE_EVIDENCE 之前的动作解析步骤（§3.6 三条路径），由决策返回值里的 intent 表达。
 */
export const RESEARCH_AGENT_STATES = [
  'PRECHECK',
  'ACQUIRE_EVIDENCE',
  'ASSESS_EVIDENCE',
  'CLASSIFY_NO_REVISION',
  'PACKAGE_COMPLETE',
  'PACKAGE_PARTIAL',
  'BLOCKED',
] as const;

export type ResearchAgentState = (typeof RESEARCH_AGENT_STATES)[number];

// ── 失败边与独立预算（§3.6 预算语义表）──────────────────────────────────────

/**
 * 一次取证动作的结果分类。与 §3.6 表格逐行对应：
 * - `new_revision`：新 alias 进入 registry，创建 revision，重置全部 streak；
 * - `no_acquisition`（P2-4）：本轮根本没有发起过取证（neutral/交接轮、崩溃缝、或
 *   turnIndex 之前压根没有轮次）——与 `empty`（确实发起了取证但零结果）是两个不同的事实，
 *   不共享 evidence streak 桶，也不消耗任何真实工具预算；不耗尽、不重置，是否继续完全交给
 *   上层 guard 的轮次/耗时预算兜底（同 loopPhases.deriveNoRevisionStreaks 对无归类轮次的
 *   跳过口径）。事故背景见 docs/agent-v2-十题验收回答校验失败分析-20260810.md §P2-4：
 *   曾经用 `undefined ?? {kind:'empty'}` 把它和 `new_revision`/`empty` 三个不同事实压成一处；
 * - `empty` / `failure`：空结果 / timeout / search failure，消耗真实工具预算；
 * - `known_alias_only`：新 query 只返回 registry 已有 alias，消耗工具预算但不创建 revision；
 * - `duplicate`：exact duplicate query 或政策拒绝（现状 errorCode='duplicate_query'），不消耗真实工具预算；
 * - `protocol`：协议外形错误（现状 turnProgress 归为 protocol_repair），只消耗协议修复预算；
 * - `source_exhausted`：目标来源已耗尽（现状 toolGate 第 4 道闸 source_exhausted / loopDriver 坍缩检测），
 *   不消耗工具预算，且不可恢复——第一次命中即收口。
 */
export type AcquisitionOutcomeKind =
  | 'new_revision'
  | 'no_acquisition'
  | 'empty'
  | 'failure'
  | 'known_alias_only'
  | 'duplicate'
  | 'protocol'
  | 'source_exhausted';

/** streak 桶：同一桶内的失败共享一份连续计数与阈值 */
export type NoRevisionStreakBucket = 'evidence' | 'duplicate' | 'protocol' | 'source';

export interface NoRevisionStreaks {
  /** empty / failure / known_alias_only 共用（现状 loopGuard 的「连续零新增候选」同一语义） */
  evidence: number;
  duplicate: number;
  protocol: number;
  source: number;
}

export const EMPTY_NO_REVISION_STREAKS: NoRevisionStreaks = {
  evidence: 0,
  duplicate: 0,
  protocol: 0,
  source: 0,
};

export interface NoRevisionStreakLimits {
  evidence: number;
  duplicate: number;
  protocol: number;
  source: number;
}

/**
 * 阈值直接复用 loopGuard 的现有口径，不发明新数字：
 * - evidence / duplicate ← maxConsecutiveNoNewCandidateTurns（loopGuard 的 noProgressExceeded 与
 *   duplicateQueryLoopExceeded 现状就共用这一个上限）；
 * - protocol ← maxConsecutiveProtocolRepairTurns；
 * - source = 1 不是新阈值，而是现状行为的成文：loopDriver 的动作空间坍缩检测一命中就强制收口，
 *   没有「再试一次」的余地。
 */
export const DEFAULT_NO_REVISION_STREAK_LIMITS: NoRevisionStreakLimits = {
  evidence: DEFAULT_LOOP_LIMITS.maxConsecutiveNoNewCandidateTurns,
  duplicate: DEFAULT_LOOP_LIMITS.maxConsecutiveNoNewCandidateTurns,
  protocol: DEFAULT_LOOP_LIMITS.maxConsecutiveProtocolRepairTurns,
  source: 1,
};

/** §3.6 预算语义表的可执行版本：哪些消耗真实工具预算、各自计入哪个 streak 桶 */
export const NO_REVISION_BUDGET_SEMANTICS: Record<
  AcquisitionOutcomeKind,
  { consumesToolBudget: boolean; streak: NoRevisionStreakBucket | null }
> = {
  new_revision: { consumesToolBudget: true, streak: null },
  // 没有发起取证 → 没有可消耗的工具预算，也没有对应的失败 streak 可累计（见上方 kind 注释）。
  no_acquisition: { consumesToolBudget: false, streak: null },
  empty: { consumesToolBudget: true, streak: 'evidence' },
  failure: { consumesToolBudget: true, streak: 'evidence' },
  known_alias_only: { consumesToolBudget: true, streak: 'evidence' },
  duplicate: { consumesToolBudget: false, streak: 'duplicate' },
  protocol: { consumesToolBudget: false, streak: 'protocol' },
  source_exhausted: { consumesToolBudget: false, streak: 'source' },
};

/**
 * 一次取证动作的结构化结果。事实来源（WP-6 接线）：kind 由 loopLand 落地后的
 * tool_result（isError/errorCode/新登记候选数）归类；gapId 取本次工具调用 input.gapId；
 * actionKey 取 research/actionId.ts 派生的稳定动作 id（已消费/已失败者禁止重放，§3.1 优先级 6）。
 */
export interface AcquisitionOutcome {
  kind: AcquisitionOutcomeKind;
  gapId?: string;
  actionKey?: string;
}

/**
 * 累计 streak：`new_revision` 重置全部计数（成功，抹掉此前的失败历史）；`no_acquisition`
 * 没有归属桶，原样透传不动（P2-4：它既不是"成功重置"也不是某个失败桶的+1，两者不能共用
 * "bucket 为空"这一个判据，否则会把"没发起取证"误判成"取得新证据"而错误清零其它 streak）；
 * 其余结果按所属桶 +1（不消耗别的桶）。
 */
export function accumulateStreaks(
  streaks: NoRevisionStreaks,
  outcome: AcquisitionOutcome,
): NoRevisionStreaks {
  if (outcome.kind === 'new_revision') return { ...EMPTY_NO_REVISION_STREAKS };
  const bucket = NO_REVISION_BUDGET_SEMANTICS[outcome.kind].streak;
  if (!bucket) return { ...streaks };
  return { ...streaks, [bucket]: streaks[bucket] + 1 };
}

export function consumesToolBudget(kind: AcquisitionOutcomeKind): boolean {
  return NO_REVISION_BUDGET_SEMANTICS[kind].consumesToolBudget;
}

// ── Policy 的输入快照 ───────────────────────────────────────────────────────

/**
 * 一次取证意图。事实来源：SufficiencyGateResult.nextQueries 逐条映射（P2-1 起 Gate 只产出纯
 * search 意图，loopPhases.policyAssessmentOf 补上 kind='search'；expand_page 分支保留在这个
 * 联合类型里只是为了不动 Policy 既有面，Gate 契约本身不再产出它）。意图不是工具调用授权：
 * 能否变成动作由 Runtime 按门禁/来源/预算判定（sufficiencyCheckpoint.ts acquisitionCallsFromGate）。
 */
export type PolicyAcquisitionIntent =
  | { kind: 'search'; gapId: string; query: string; queryLanguage: string; rationale?: string }
  | { kind: 'expand_page'; gapId: string; targetAlias: string; rationale?: string };

/**
 * 一次已完成的 Gate 评估。现状事实来源：
 * - `evidenceRevisionId`：阶段 2 起就是 research/evidenceRevision.ts 派生的 EvidenceRevision.id
 *   （与 Gate operation 幂等键同源）；
 * - `verdict` / `nextAcquisitions`：SufficiencyGateResult.verdict / nextQueries；
 * - `openRequiredGapIds`：SufficiencyCheckpoint.openRequiredGapIds（阶段 3 改由 canonical progress 出）。
 */
export interface PolicyAssessment {
  evidenceRevisionId: string;
  verdict: 'sufficient' | 'insufficient';
  nextAcquisitions: readonly PolicyAcquisitionIntent[];
  openRequiredGapIds: readonly string[];
}

/**
 * Coverage Policy Gate 的裁决投影（§3.7）。`policyPassed` 是「不留未触达单元」的结论；
 * `pendingUnitRefs` 是下一步该补的单元（unread 优先、其次只有结构性证据的 partial），
 * 供 Runtime 确定性合成取证动作。两者都由代码判定，模型无从影响。
 */
export interface CoveragePolicyState {
  policyPassed: boolean;
  pendingUnitRefs: readonly string[];
}

/** guard 裁决的归一形状：字符串维度已在边界换成领域值，Policy 内部不再解析字符串。 */
export type PolicyGuardVerdict =
  | { kind: 'continue' }
  | { kind: 'force_closure'; dimension: GuardClosureDimension; stopReason: ResearchStopReason }
  | { kind: 'blocked'; stopReason: ResearchStopReason };

/**
 * Policy 的全部输入。字段旁标注的是**现状**事实来源，WP-6 按此接线（顺序即 mainLoop 每轮
 * 顶部已有的读取顺序，不需要新增查询）：
 */
export interface ResearchLoopSnapshot {
  /** 来自 deps.guard.check(...)，经 policyGuardVerdictOf 归一 */
  guard: PolicyGuardVerdict;
  /** 来自 loopDriver.forcedClosureMarked(session)——session.terminationReason 的 `forced_closure:<dimension>` 前缀 */
  forcedClosure?: GuardClosureDimension;
  /** 来自 tools/toolGate.allSourcesExhausted(contract, completedSourceRefs)（动作空间坍缩检测） */
  allSourcesExhausted: boolean;
  /**
   * 阶段 3（§3.5）：剩余 required 缺口**全部**被结构化执行事实判死时的终止原因，来自 canonical
   * 快照（researchProgress.allRemainingGapsBlocked）。只承载执行事实（来源耗尽 / 单 gap 尝试
   * 上限），Gate 判 missing 不会产出它——那只说明证据还不够，不是缺口取不到。
   */
  remainingGapsBlocked?: ResearchStopReason;
  /** 来自 registry.citableCandidatesForSession(...).length > 0 */
  hasCitableEvidence: boolean;
  /**
   * registry 当前最新 revision（research/evidenceRevision.ts latestEvidenceRevision 的 id）；
   * 没有任何可引用证据时缺省。
   */
  latestRevisionId?: string;
  /** 最近一次已完成的 Gate 评估（含从 operation 恢复的缓存结果）；从未评估时缺省 */
  latestAssessment?: PolicyAssessment;
  /**
   * 阶段 2：本轮已经尝试过评估、但 Gate 不可用（未装配 / checkpoint 不成立 / 判定降级）。
   * 阶段 1 是把这种情形伪装成「没有 revision」来避免 PRECHECK 反复要求评估同一批证据；接通真
   * revision 之后不能再那样——latestRevisionId 是登记簿的客观事实，抹掉它会让 assessment 的
   * stale 判定和 Trace 一起失真。改成独立事实：revision 照常存在，只是本轮不再要求评估它。
   */
  evidenceAssessmentUnavailable?: boolean;
  /** 连续失败计数，由 accumulateStreaks 逐轮推进；WP-6 从持久化事实重建（同 loopGuard 的幂等哲学） */
  streaks: NoRevisionStreaks;
  /** 已消费或已失败的动作键，恢复/换向时禁止重放（§3.1 优先级 6） */
  consumedActionKeys: readonly string[];
  /**
   * 阶段 5（§3.7）：coverage 会话的来源遍历事实。**只有 coverage 任务才有**，relevance 恒缺省，
   * 因此下面所有判定在 relevance 路径上逐字保持阶段 4 行为。
   * 事实来源：research/coveragePolicy.ts（冻结契约 + 目录结构展开出 required unit，
   * 登记簿候选投影出逐单元状态），全程不经模型。
   */
  coverage?: CoveragePolicyState;
  /** 缺省用 DEFAULT_NO_REVISION_STREAK_LIMITS；只有测试与特殊任务级配置才会传 */
  streakLimits?: NoRevisionStreakLimits;
}

/**
 * LoopGuardVerdict（现状自由字符串）→ PolicyGuardVerdict。未收录的 dimension/reasonCode 一律
 * 抛错：§3.10 不允许未知值静默变 undefined 或压成统一失败，宁可在接线处炸出来。
 */
export function policyGuardVerdictOf(verdict: LoopGuardVerdict): PolicyGuardVerdict {
  if (verdict === 'continue') return { kind: 'continue' };
  if ('forceClosure' in verdict) {
    const { dimension } = verdict.forceClosure;
    if (!isGuardClosureDimension(dimension)) {
      throw new Error(`researchAgentPolicy: 未收录的 guard dimension ${dimension}`);
    }
    return { kind: 'force_closure', dimension, stopReason: stopReasonForGuardDimension(dimension) };
  }
  const { reasonCode } = verdict.blocked;
  if (!isBlockedReasonCode(reasonCode)) {
    throw new Error(`researchAgentPolicy: 未收录的 blocked reasonCode ${reasonCode}`);
  }
  const stopReason = stopReasonForBlockedReasonCode(reasonCode);
  if (!stopReason) {
    // 'research_failed' 只出现在 resume 读旧数据的兜底路径，guard 不会产出它。
    throw new Error(`researchAgentPolicy: blocked reasonCode ${reasonCode} 没有可用的终止原因`);
  }
  return { kind: 'blocked', stopReason };
}

// ── 出口（§3.8 退出矩阵）────────────────────────────────────────────────────

/**
 * 每个出口都在类型上携带 ResearchStopReason 或 assessment 引用（§3.8 的硬要求）：
 * complete 必有 assessment；partial 必有 stopReason，assessment 可缺省（Gate 从未跑过、
 * 或 coverage 模式被 skip 时仍要保住 partial 兜底）；blocked 只有 stopReason（无证据可引）。
 *
 * `trigger` 即 §3.8 的 packageTrigger：gate_sufficient=Gate 判足；guard_limit=预算/来源/空转
 * 收口；protocol_fallback=协议修复预算耗尽的确定性 partial。
 */
export type ResearchExit =
  | { state: 'PACKAGE_COMPLETE'; trigger: 'gate_sufficient'; assessment: PolicyAssessment }
  | {
      state: 'PACKAGE_PARTIAL';
      trigger: 'guard_limit' | 'protocol_fallback';
      stopReason: ResearchStopReason;
      assessment?: PolicyAssessment;
    }
  | { state: 'BLOCKED'; stopReason: ResearchStopReason };

// ── 决策类型 ────────────────────────────────────────────────────────────────

export type PrecheckDecision =
  | { type: 'continue'; next: 'ACQUIRE_EVIDENCE' }
  /** 存在未评估 revision：guard 的收口请求让位，先补评估（§3.1 末段） */
  | { type: 'assess_first'; next: 'ASSESS_EVIDENCE'; evidenceRevisionId: string }
  | { type: 'close'; exit: ResearchExit };

/**
 * P2-3：no-revision 的恢复意图。曾经的「首次 no-revision 至多一次 Resolver 换向」已随 Action
 * Resolver 删除——不足预算耗尽前统一按同一种意图恢复：Runtime 原地再问一次 Evidence
 * Sufficiency Gate（同一 revision，但检索历史已经更新，Gate 能给出真正不同的下一条 query），
 * 拿不到判官时才退回契约兜底首搜。真正把意图变成工具调用/模型调用是 Runtime 的事，Policy 只
 * 给出「还没到收口预算」这一个结论，必须排除已消费/已失败动作（§3.1 优先级 6）。
 */
export type RecoveryIntent = {
  kind: 'retry_acquisition';
  cause: AcquisitionOutcomeKind;
  excludeActionKeys: readonly string[];
};

export type NoRevisionDecision =
  | { type: 'recover'; next: 'PRECHECK'; intent: RecoveryIntent; streaks: NoRevisionStreaks }
  /** 有未评估 revision 时禁止收口（§3.1 优先级 7），先补评估再谈 partial/blocked */
  | { type: 'assess_first'; next: 'ASSESS_EVIDENCE'; evidenceRevisionId: string; streaks: NoRevisionStreaks }
  | { type: 'close'; exit: ResearchExit; streaks: NoRevisionStreaks };

export type AssessmentRoute =
  /** assessment 绑定的不是最新 revision：禁止路由与收口，必须重新评估（§3.6 末段） */
  | { type: 'stale'; next: 'ASSESS_EVIDENCE'; evidenceRevisionId: string }
  | { type: 'package'; exit: ResearchExit }
  | { type: 'next_acquisition'; next: 'ACQUIRE_EVIDENCE'; intents: readonly PolicyAcquisitionIntent[] }
  /**
   * 阶段 5（§3.7）：语义已足但来源遍历未完成——继续覆盖，按未覆盖单元取证。
   * 它排在 package 之前，是「复合判定」里 Coverage Policy 唯一能改变路由的地方。
   */
  | { type: 'coverage_traversal'; next: 'ACQUIRE_EVIDENCE'; unitRefs: readonly string[] }
  /**
   * 不足但 Gate 没给出任何可映射意图（协议上不该发生——insufficient 时 nextQueries 必须非空，
   * 见 sufficiencyGate.parseSufficiencyGateResult；这里仅作类型上的穷尽兜底）。P2-3 起
   * Runtime 按协议失败路径处理（research/loopDriver.ts repairAssessment）：原地再问一次判官，
   * 预算耗尽才收口，不再问 Action Resolver。
   */
  | { type: 'resolve_action'; next: 'ACQUIRE_EVIDENCE'; cause: 'no_mappable_intent' };

// ── 共用判定 ────────────────────────────────────────────────────────────────

/**
 * 阶段 5（§3.7）：Coverage Policy 是否满足。relevance 会话没有 coverage 事实，恒 true——
 * 复合判定退化成「只看语义」，与阶段 4 逐字相同。
 */
export function coveragePolicySatisfied(state: ResearchLoopSnapshot): boolean {
  return state.coverage?.policyPassed !== false;
}

/**
 * 还有待覆盖的遍历单元吗（unread 优先，其次结构性证据单元）。语义侧给不出可执行意图时，
 * Runtime 用它确定性地推进覆盖，而不是先去问 Action Resolver——覆盖目标是代码算出来的，
 * 没有任何需要模型消歧的地方。
 */
export function pendingCoverageUnits(state: ResearchLoopSnapshot): readonly string[] {
  return state.coverage?.pendingUnitRefs ?? [];
}

/** assessment 是否已经过期：registry 已产生新 revision，而它仍绑定旧 revision。 */
export function isAssessmentStale(
  assessment: PolicyAssessment,
  latestRevisionId: string | undefined,
): boolean {
  return latestRevisionId !== undefined && assessment.evidenceRevisionId !== latestRevisionId;
}

/**
 * 是否存在「已产生但尚未评估」的 revision——它是所有收口路径的前置否决条件。
 * Gate 本轮已判定不可用时恒 false：那批证据这一轮评估不了，再要求评估只会原地打转
 * （latestRevisionId 仍是真值，stale 判定不受影响）。
 */
export function hasUnassessedRevision(state: ResearchLoopSnapshot): boolean {
  if (!state.latestRevisionId || state.evidenceAssessmentUnavailable) return false;
  return !state.latestAssessment || isAssessmentStale(state.latestAssessment, state.latestRevisionId);
}

/** 可用于路由/收口的 assessment：必须存在且不 stale。 */
function usableAssessment(state: ResearchLoopSnapshot): PolicyAssessment | undefined {
  const assessment = state.latestAssessment;
  if (!assessment || isAssessmentStale(assessment, state.latestRevisionId)) return undefined;
  return assessment;
}

/**
 * §3.1 优先级 7 的收口口径：无证据 → BLOCKED；最新 assessment 已判足 → COMPLETE
 * （预算恰好在这一轮耗尽时不该把充分证据降级成 partial）；否则 PARTIAL 并带上终止原因。
 *
 * WP-13 起对外导出：Runtime 在「没有任何可执行取证动作、Resolver 也给不出建议」时要按同一
 * 口径收口（loopDriver.planResolveAction 的 fail-safe），不能另写一份 partial/blocked 判定。
 */
export function closeFromLatestAssessment(
  state: ResearchLoopSnapshot,
  stopReason: ResearchStopReason,
  trigger: 'guard_limit' | 'protocol_fallback',
): ResearchExit {
  if (!state.hasCitableEvidence) return { state: 'BLOCKED', stopReason: { kind: 'no_usable_evidence' } };
  const assessment = usableAssessment(state);
  // 阶段 5（§3.7）：complete 需要语义与覆盖**同时**成立。coverage 会话在遍历未完成时即便
  // 语义充分也只能 partial——否则「预算刚好在这一轮耗尽」会绕过整条覆盖政策。
  if (assessment?.verdict === 'sufficient' && coveragePolicySatisfied(state)) {
    return { state: 'PACKAGE_COMPLETE', trigger: 'gate_sufficient', assessment };
  }
  return {
    state: 'PACKAGE_PARTIAL',
    trigger,
    stopReason,
    ...(assessment ? { assessment } : {}),
  };
}

/** 本轮是否存在「必须先收口」的确定性事实（guard/坍缩/已标记 forced），有则给出终止原因。 */
function closureRequest(state: ResearchLoopSnapshot): ResearchStopReason | null {
  if (state.guard.kind === 'blocked') return state.guard.stopReason;
  if (state.guard.kind === 'force_closure') return state.guard.stopReason;
  if (state.allSourcesExhausted) return { kind: 'source_exhausted' };
  // 排在会话级标记之前：快照给出的原因带 gapId，比从 termination_reason 反解的维度信息更全
  // （反解不出是哪个 gap，见 researchStopReason.ts）。
  if (state.remainingGapsBlocked) return state.remainingGapsBlocked;
  if (state.forcedClosure) return stopReasonForGuardDimension(state.forcedClosure);
  return null;
}

// ── 纯路由函数（§3.1 伪代码的可测版本）──────────────────────────────────────

/**
 * PRECHECK：工具执行前的权限、硬预算与安全约束（迁移优先级 1），但**让位于**「最后一批证据
 * 先评估」（迁移优先级 3 与 §3.1 末段的顺序变化）——这正是阶段 0 基线里冻结的待修行为。
 */
export function decidePrecheck(state: ResearchLoopSnapshot): PrecheckDecision {
  if (state.hasCitableEvidence && hasUnassessedRevision(state)) {
    return { type: 'assess_first', next: 'ASSESS_EVIDENCE', evidenceRevisionId: state.latestRevisionId! };
  }
  if (state.guard.kind === 'blocked') {
    return { type: 'close', exit: { state: 'BLOCKED', stopReason: state.guard.stopReason } };
  }
  const stopReason = closureRequest(state);
  if (stopReason) {
    return { type: 'close', exit: closeFromLatestAssessment(state, stopReason, 'guard_limit') };
  }
  return { type: 'continue', next: 'ACQUIRE_EVIDENCE' };
}

/**
 * CLASSIFY_NO_REVISION：没有新 revision 时的显式失败边（§3.1，不允许裸 continue）。
 * 先累计对应 streak，再决定换向、重试还是收口；换向机会全局只有一次。
 */
export function classifyNoRevision(
  outcome: AcquisitionOutcome,
  state: ResearchLoopSnapshot,
): NoRevisionDecision {
  if (outcome.kind === 'new_revision') {
    throw new Error('researchAgentPolicy: classifyNoRevision 只处理无新 revision 的取证结果');
  }
  const streaks = accumulateStreaks(state.streaks, outcome);
  const limits = state.streakLimits ?? DEFAULT_NO_REVISION_STREAK_LIMITS;
  const bucket = NO_REVISION_BUDGET_SEMANTICS[outcome.kind].streak;
  // P2-4：`no_acquisition` 没有归属桶（bucket === null），永不因为它自身耗尽——是否继续完全
  // 交给上层 guard 的轮次/耗时预算兜底，不伪造一个不存在的失败计次。
  const exhausted = bucket !== null && streaks[bucket] >= limits[bucket];

  if (!exhausted) {
    const intent: RecoveryIntent = {
      kind: 'retry_acquisition',
      cause: outcome.kind,
      excludeActionKeys: state.consumedActionKeys,
    };
    return { type: 'recover', next: 'PRECHECK', intent, streaks };
  }

  // 预算耗尽也不能越过未评估的 revision（§3.1 优先级 7）——先补评估，再由 routeAfterAssessment 收口。
  if (state.hasCitableEvidence && hasUnassessedRevision(state)) {
    return {
      type: 'assess_first',
      next: 'ASSESS_EVIDENCE',
      evidenceRevisionId: state.latestRevisionId!,
      streaks,
    };
  }
  // exhausted===true 时 bucket 一定非空（上面已用 `bucket !== null` 短路），可安全非空断言。
  const stopReason = stopReasonForExhaustedStreak(bucket!, outcome);
  const trigger = bucket === 'protocol' ? 'protocol_fallback' : 'guard_limit';
  return { type: 'close', exit: closeFromLatestAssessment(state, stopReason, trigger), streaks };
}

function unmappedBucket(bucket: never): never {
  throw new Error(`researchAgentPolicy: 未收录的 streak 桶 ${String(bucket)}`);
}

function stopReasonForExhaustedStreak(
  bucket: NoRevisionStreakBucket,
  outcome: AcquisitionOutcome,
): ResearchStopReason {
  switch (bucket) {
    case 'evidence': return { kind: 'no_new_evidence', streak: 'evidence_no_progress' };
    case 'duplicate': return { kind: 'no_new_evidence', streak: 'duplicate_query_loop' };
    case 'protocol': return { kind: 'protocol_repair_exhausted' };
    case 'source': return outcome.gapId
      ? { kind: 'source_exhausted', gapId: outcome.gapId }
      : { kind: 'source_exhausted' };
    // 新增 streak 桶而忘了给终止原因时，这里编译期就会红（never 参数）
    default: return unmappedBucket(bucket);
  }
}

/**
 * ASSESS_EVIDENCE 之后的路由（§3.1 迁移优先级 3-5）：stale 一票否决 → 充分即 complete →
 * 本轮已被判定收口则 partial/blocked → 否则按 nextAcquisitions 继续取证。
 */
export function routeAfterAssessment(
  assessment: PolicyAssessment,
  state: ResearchLoopSnapshot,
): AssessmentRoute {
  if (isAssessmentStale(assessment, state.latestRevisionId)) {
    return { type: 'stale', next: 'ASSESS_EVIDENCE', evidenceRevisionId: state.latestRevisionId! };
  }
  if (assessment.verdict === 'sufficient') {
    // 复合判定（§3.7）：语义足 × 覆盖足 → complete；语义足 × 覆盖未完 → 继续覆盖。
    // 后者只有在还剩可补单元时才继续；一个都补不动时落到下面的收口/换向边，不空转。
    if (coveragePolicySatisfied(state)) {
      return { type: 'package', exit: { state: 'PACKAGE_COMPLETE', trigger: 'gate_sufficient', assessment } };
    }
    const pending = pendingCoverageUnits(state);
    if (pending.length > 0 && !closureRequest(state)) {
      return { type: 'coverage_traversal', next: 'ACQUIRE_EVIDENCE', unitRefs: pending };
    }
  }
  const stopReason = closureRequest(state);
  if (stopReason) {
    const exit = state.hasCitableEvidence
      ? closeFromLatestAssessment({ ...state, latestAssessment: assessment }, stopReason, 'guard_limit')
      : ({ state: 'BLOCKED', stopReason: { kind: 'no_usable_evidence' } } as const);
    return { type: 'package', exit };
  }
  if (assessment.nextAcquisitions.length === 0) {
    return { type: 'resolve_action', next: 'ACQUIRE_EVIDENCE', cause: 'no_mappable_intent' };
  }
  return { type: 'next_acquisition', next: 'ACQUIRE_EVIDENCE', intents: assessment.nextAcquisitions };
}
