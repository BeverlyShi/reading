/**
 * research/loopPhases.ts — Research Agent Runtime 的纯派生层（方案 §3.1 / §五-阶段1 第 5-6 项）
 *
 * loopDriver.ts 的 mainLoop 拆成 precheck / acquire / assess / recover / exit 五个相位之后，
 * 「下一步去哪」一律由 research/researchAgentPolicy.ts 的纯函数决定，loopDriver 只做 IO
 * （取数据、执行动作、落库）。本文件是两者之间的适配层：把持久化事实（guard 裁决、会话上的
 * forced_closure 标记、transcript、Gate checkpoint）翻译成 Policy 的输入快照。
 *
 * 纯函数约束：不 import loopDriver（否则与它形成循环 import），不碰数据库与模型，输入全部
 * 来自参数——因此可以完全离线单测（见 __tests__/loopPhases.test.ts）。
 *
 * 幂等哲学（同 loopGuard.ts 头注释）：所有派生量都从持久化 transcript 重算，不用内存计数器。
 * 跨进程重建同一份 transcript 必须得到同一份 streak / 已消费动作集合，否则重启一次就等于
 * 放过了本该在上一进程收口的空转。
 *
 * 阶段 2（WP-8）已经把 revision 身份换成 research/evidenceRevision.ts 的真派生；阶段 3 又把
 * streak 的「这一轮有没有新证据」从结果展示文本扫别名换成登记簿事实（citableCountsByTurn），
 * 至此本文件不再解析任何模型可见文本。
 */

import type { ResearchSessionV2, TranscriptEntry } from '../protocol';
import { acquisitionActionKey } from './actionId';
import type { LoopGuardVerdict } from './loopTypes';
import {
  isBlockedReasonCode,
  isGuardClosureDimension,
  stopReasonForBlockedReasonCode,
  type GuardClosureDimension,
  type ResearchStopReason,
} from './researchStopReason';
import {
  EMPTY_NO_REVISION_STREAKS,
  accumulateStreaks,
  policyGuardVerdictOf,
  type AcquisitionOutcome,
  type AcquisitionOutcomeKind,
  type NoRevisionStreaks,
  type PolicyAcquisitionIntent,
  type CoveragePolicyState,
  type PolicyAssessment,
  type PolicyGuardVerdict,
  type ResearchLoopSnapshot,
} from './researchAgentPolicy';
import { reduceResearchTurnProgress, type ResearchTurnProgress } from './turnProgress';
import type { SufficiencyCheckpoint } from './sufficiencyCheckpoint';
import type { SufficiencyGateResult } from './sufficiencyGate';

/**
 * Gate 的 checkpoint + 判定 → Policy 的 assessment 快照（字段来源见 PolicyAssessment 注释）。
 * revision 身份直接取 checkpoint 绑定的那一个（§3.9：assessment 必须绑定
 * `{evidenceRevisionId, taskContractHash}`），不在这里另算一遍。
 */
export function policyAssessmentOf(
  checkpoint: SufficiencyCheckpoint,
  result: SufficiencyGateResult,
): PolicyAssessment {
  const nextAcquisitions: PolicyAcquisitionIntent[] = result.nextAcquisitions.map(next => (
    next.kind === 'expand_page'
      ? {
          kind: 'expand_page',
          gapId: next.gapId,
          targetAlias: next.targetAlias,
          ...(next.rationale ? { rationale: next.rationale } : {}),
        }
      : {
          kind: 'search',
          gapId: next.gapId,
          query: next.query,
          queryLanguage: next.queryLanguage,
          ...(next.rationale ? { rationale: next.rationale } : {}),
        }
  ));
  return {
    evidenceRevisionId: checkpoint.evidenceRevisionId,
    verdict: result.verdict,
    nextAcquisitions,
    openRequiredGapIds: checkpoint.openRequiredGapIds,
  };
}

// ── guard 裁决的边界归一 ────────────────────────────────────────────────────

/**
 * guard 裁决在 IO 边界上的归一结果。Policy 只吃 typed 形状（policy 字段）；blocked 分支额外
 * 保留 guard 给的原始 reasonCode/message：那对 (码, 文案) 是既有的落库与出口口径，本阶段不改
 * schema，也不能在 typed reason 往返里被抹平（stop reason 里没有位置放自由文案）。
 */
export interface GuardDecision {
  policy: PolicyGuardVerdict;
  /** 仅 blocked：guard 原样给出的落库/出口值 */
  blocked?: { reasonCode: string; message: string };
}

export function guardDecisionOf(verdict: LoopGuardVerdict): GuardDecision {
  if (verdict === 'continue' || 'forceClosure' in verdict) {
    // 未收录的 forceClosure 维度由 policyGuardVerdictOf 直接抛错（§3.10：不静默降级）——
    // 该维度要写进 termination_reason 与 ClosureReason，猜错比炸掉更糟。
    return { policy: policyGuardVerdictOf(verdict) };
  }
  const { reasonCode, message } = verdict.blocked;
  // blocked 是「没有可引用材料，如实终止」的单一语义，Policy 侧不按 reasonCode 分流；未收录的
  // 码不抛错也不丢信息：路由用 no_usable_evidence，落库与出口仍用 guard 的原始码与文案。
  const stopReason = (isBlockedReasonCode(reasonCode) ? stopReasonForBlockedReasonCode(reasonCode) : null)
    ?? { kind: 'no_usable_evidence' as const };
  return { policy: { kind: 'blocked', stopReason }, blocked: { reasonCode, message } };
}

// ── 会话上的强制收口标记 ────────────────────────────────────────────────────

const FORCED_CLOSURE_PREFIX = 'forced_closure:';

/**
 * 这一轮是否处于强制收口状态、因哪个维度——从持久化事实判定，不重算 guard。
 *
 * markForcedClosure（persistence/registrySessionStore.ts）在 forced 轮的模型调用**之前**就把
 * `forced_closure:<dimension>` 写进 termination_reason（会话仍 active），所以这个标记是「这一轮
 * 是否 forced」的第一手事实；且预算维度单调、no_progress 在全拒轮下也不会解除，一旦触发后续轮
 * 恒 forced。
 *
 * 两处调用方：resume() 的补执行分支据此判定——重算 guard 会失真，补执行时 assistant 行已落库、
 * turnCount 已 +1，与原判定时点的口径对不上；mainLoop 每轮读取它作为 guard 裁决之外的第二个
 * 收口事实来源（Policy 的 snapshot.forcedClosure）。
 *
 * 与 answerActorsV2.ts 的 forcedClosureOf 同口径（同一前缀约定的两个读取方）。不强行共享代码：
 * 那边是作答闸门读「研究期间是否发生过强制收口」，这边是研究环读「当前轮是否 forced」。
 *
 * 未收录的维度后缀一律抛错（§3.10）：这一列只由 loopDriver 用 typed stop reason 换算后写入，
 * 出现别的值说明有人绕过了换算，静默当成「未标记」会把已判死的会话放回研究状态。
 */
export function forcedClosureDimensionOf(session: ResearchSessionV2): GuardClosureDimension | undefined {
  const reason = session.terminationReason ?? '';
  if (!reason.startsWith(FORCED_CLOSURE_PREFIX)) return undefined;
  const dimension = reason.slice(FORCED_CLOSURE_PREFIX.length);
  if (!isGuardClosureDimension(dimension)) {
    throw new Error(`loopPhases: 未收录的 forced_closure 维度 ${dimension}`);
  }
  return dimension;
}

// ── transcript 派生：streak 与已消费动作 ────────────────────────────────────

type ToolResultEntry = Extract<TranscriptEntry, { kind: 'tool_result' }>;
type AssistantEntry = Extract<TranscriptEntry, { kind: 'assistant' }>;

/**
 * 逐轮新增可引用别名数，即「这一轮有没有形成新 Evidence Revision」的事实来源。
 *
 * 阶段 3（§五-阶段3 第 5 项）：从工具结果展示文本扫 `src_N` 换成登记簿事实——调用方
 * （loopDriver.readTurnFacts）本来就已经为 revision 派生读了 citable 候选与
 * candidateAcquisitionTurns（alias → 产出轮次），两者做一次分组即得。这样 Policy 的
 * `new_revision` 与 evidenceRevision.ts 的 revision 切分口径**完全一致**，不再是文本近似。
 *
 * 与 loopGuard 的 `newCandidateCountsByTurn`（registryAttemptStore，含非 citable 候选）仍是两把
 * 尺子：guard 判的是「这一轮登记了任何东西没有」，这里判的是「有没有新的可引用证据」，
 * 后者才是 revision 与 Gate 触发的定义。不合并成一处，避免把两种语义压成一个数字。
 */
export function citableCountsByTurn(
  aliasOrdinals: readonly number[],
  turnByAlias: ReadonlyMap<number, number> | undefined,
): Map<number, number> {
  const counts = new Map<number, number>();
  if (!turnByAlias) return counts;
  for (const ordinal of aliasOrdinals) {
    const turnIndex = turnByAlias.get(ordinal);
    if (turnIndex === undefined) continue;
    counts.set(turnIndex, (counts.get(turnIndex) ?? 0) + 1);
  }
  return counts;
}

function resultsByTurn(transcript: TranscriptEntry[]): Map<number, ToolResultEntry[]> {
  const byTurn = new Map<number, ToolResultEntry[]>();
  for (const entry of transcript) {
    if (entry.kind !== 'tool_result') continue;
    const entries = byTurn.get(entry.turnIndex) ?? [];
    entries.push(entry);
    byTurn.set(entry.turnIndex, entries);
  }
  return byTurn;
}

/**
 * 一轮的取证结果归类（§3.6 预算语义表）。归约器（turnProgress.ts）已经把「有新证据 / 只是
 * 协议修复 / 交接轮 / 语义零进展」分好，这里只补一条 transcript 独有的细分：整轮都被
 * duplicate_query 拒绝时归 duplicate（不消耗真实工具预算，有独立预算桶）。
 *
 * `source_exhausted` 不在这里产出：来源耗尽是快照事实（allSourcesExhausted 由 toolGate 当场
 * 判定），不是 transcript 上的历史轮次。
 */
function acquisitionOutcomeKindOf(
  turnIndex: number,
  progress: Map<number, ResearchTurnProgress>,
  byTurn: Map<number, ToolResultEntry[]>,
): AcquisitionOutcomeKind | undefined {
  const state = progress.get(turnIndex);
  // 没有 assistant 记录的轮次与交接轮（只有 begin_research）都不是一次取证尝试。结果没落全的
  // 崩溃缝由归约器缺省判为语义零进展——这里沿用 loopGuard 的既有口径，不另立第二套判定。
  if (state === undefined || state === 'neutral') return undefined;
  if (state === 'progress') return 'new_revision';
  if (state === 'protocol_repair') return 'protocol';
  const results = byTurn.get(turnIndex) ?? [];
  if (results.length > 0 && results.every(result => result.errorCode === 'duplicate_query')) return 'duplicate';
  // empty / failure / known_alias_only 共用 evidence 桶，这里不再细分（三者阈值相同）。
  return 'empty';
}

/**
 * 从持久化 transcript 重建各 streak 桶的当前值：从 turn 0 正序重放 accumulateStreaks——
 * 新 revision 清零全部计数，其余按所属桶 +1，与 Policy 在线推进时的语义逐字相同。
 */
export function deriveNoRevisionStreaks(
  transcript: TranscriptEntry[],
  turnCount: number,
  newCitableCountsByTurn: ReadonlyMap<number, number> = new Map(),
): NoRevisionStreaks {
  const progress = reduceResearchTurnProgress(transcript, new Map(newCitableCountsByTurn));
  const byTurn = resultsByTurn(transcript);
  let streaks = { ...EMPTY_NO_REVISION_STREAKS };
  for (let turnIndex = 0; turnIndex < turnCount; turnIndex += 1) {
    const kind = acquisitionOutcomeKindOf(turnIndex, progress, byTurn);
    if (!kind) continue;
    streaks = accumulateStreaks(streaks, { kind });
  }
  return streaks;
}

const ACQUISITION_TOOLS = new Set(['search_books', 'search_web', 'read_page']);

/**
 * 已经发生过的取证轮数，同时也是「下一次取证动作」的序号（0 起）——Trace v2 的
 * acquisitionIndex（§3.10）。按轮计数而不是按工具调用计数：同一轮里的多条 query 属于同一次
 * 取证尝试，这与 §3.6 的预算语义（一轮一次结果归类）同口径。
 *
 * 与 transcript 的 turnIndex 是两把尺子：turnIndex 数的是全部轮次（含种子轮、收口轮、
 * 协议修复轮），这里只数真正发起过取证工具调用的轮次，测评侧不得把两者混用。
 *
 * 纯派生（同本文件其余函数）：跨进程重放同一份 transcript 必得同一个序号。
 */
export function acquisitionTurnCountOf(transcript: TranscriptEntry[]): number {
  const turns = new Set<number>();
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    if ((entry as AssistantEntry).toolCalls.some(call => ACQUISITION_TOOLS.has(call.tool))) {
      turns.add(entry.turnIndex);
    }
  }
  return turns.size;
}

/**
 * 某一轮取证是否落在「无新 revision」的失败边上，是哪一种（§3.10 的 no_revision 相位）。
 * 只服务 Trace：路由用的 streak 由 deriveNoRevisionStreaks 给出，两者共用同一个归类函数，
 * 不另立第二套判定。非取证轮（种子/收口/无记录）与产出了新 revision 的轮次都返回 undefined。
 */
export function noRevisionOutcomeOf(
  transcript: TranscriptEntry[],
  turnIndex: number,
  newCitableCountsByTurn: ReadonlyMap<number, number> = new Map(),
): AcquisitionOutcomeKind | undefined {
  return noRevisionAcquisitionOutcomeOf(transcript, turnIndex, newCitableCountsByTurn)?.kind;
}

/**
 * WP-13（§3.6 AcquisitionOutcome）：同 noRevisionOutcomeOf 的归类结果，外加该轮取证动作的
 * 结构化身份——`gapId`（source_exhausted 的终止原因要带它）与 `actionKey`（已消费动作禁止
 * 重放）。两个字段取自该轮第一条取证工具调用的 acquisition 元信息，没有元信息（模型自主
 * 调用的旧 transcript）时按同一函数从 (tool, input) 现算 actionKey、gapId 取 input.gapId。
 *
 * 这是 Policy 侧 AcquisitionOutcome.gapId/actionKey 的唯一写入方（此前只有形状、无来源）。
 */
export function noRevisionAcquisitionOutcomeOf(
  transcript: TranscriptEntry[],
  turnIndex: number,
  newCitableCountsByTurn: ReadonlyMap<number, number> = new Map(),
): AcquisitionOutcome | undefined {
  if (turnIndex < 0) return undefined;
  const progress = reduceResearchTurnProgress(transcript, new Map(newCitableCountsByTurn));
  const kind = acquisitionOutcomeKindOf(turnIndex, progress, resultsByTurn(transcript));
  if (!kind || kind === 'new_revision') return undefined;
  const call = transcript
    .filter((entry): entry is AssistantEntry => entry.kind === 'assistant' && entry.turnIndex === turnIndex)
    .flatMap(entry => entry.toolCalls)
    .find(item => ACQUISITION_TOOLS.has(item.tool));
  const gapId = call?.acquisition?.gapId
    ?? (typeof call?.input.gapId === 'string' && call.input.gapId.trim() ? call.input.gapId.trim() : undefined);
  const actionKey = call
    ? call.acquisition?.actionKey ?? acquisitionActionKey(call.tool, call.input)
    : undefined;
  return {
    kind,
    ...(gapId ? { gapId } : {}),
    ...(actionKey ? { actionKey } : {}),
  };
}

/**
 * WP-13（§3.6 末段）：已经用掉的换向次数。事实来源是 transcript 上 origin='action_resolver'
 * 的取证动作所在轮数（同一轮的多条动作只算一次换向）——与 streak 同一条幂等哲学：跨进程
 * 重启后换向预算不归零，Resolver 不会被反复问。
 */
export function resolverRedirectsOf(transcript: TranscriptEntry[]): number {
  const turns = new Set<number>();
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of (entry as AssistantEntry).toolCalls) {
      if (call.acquisition?.origin === 'action_resolver') turns.add(entry.turnIndex);
    }
  }
  return turns.size;
}

/**
 * WP-13：已经消费过的检索 query（成功、空结果、被拒都算）。Action Resolver 的输入用它，
 * 保证换向给出的新 query 不会重复历史方向；Gate 侧的同类事实由 checkpoint 自己按 gap 维护。
 */
export function consumedQueriesOf(transcript: TranscriptEntry[]): string[] {
  const queries = new Set<string>();
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of (entry as AssistantEntry).toolCalls) {
      if (call.tool !== 'search_books' && call.tool !== 'search_web') continue;
      const query = typeof call.input.query === 'string' ? call.input.query.trim() : '';
      if (query) queries.add(query);
    }
  }
  return [...queries];
}

/**
 * 已经落地过（有 tool_result）的取证动作键，恢复/换向时禁止重放（§3.1 迁移优先级 6）。
 *
 * WP-10：键一律取 AcquisitionAction.actionKey 的正式派生（actionId.ts acquisitionActionKey）——
 * 合成动作落库时钉在 acquisition.actionKey 上的就是同一个值，两边同源才对得上。模型自主调用
 * 没有 acquisition 元信息，按同一函数从 (tool, input) 现算，口径不变。
 *
 * 「已消费」的事实来源只有一个：该调用在 transcript 里有对应的 tool_result 行（成功、空结果、
 * 被拒都算——都意味着这个动作已经有过结论，重发只会得到同样的结论）。不另建状态表：状态表与
 * transcript 一旦不同步，恢复会按错的那份走。
 */
export function consumedActionKeysOf(transcript: TranscriptEntry[]): string[] {
  const settled = new Set<string>();
  for (const entry of transcript) {
    if (entry.kind === 'tool_result') settled.add(`${entry.turnIndex}:${entry.toolUseId}`);
  }
  const keys = new Set<string>();
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    for (const call of (entry as AssistantEntry).toolCalls) {
      if (!ACQUISITION_TOOLS.has(call.tool)) continue;
      if (!settled.has(`${entry.turnIndex}:${call.toolUseId}`)) continue;
      keys.add(call.acquisition?.actionKey ?? acquisitionActionKey(call.tool, call.input));
    }
  }
  return [...keys];
}

// ── Policy 输入快照 ─────────────────────────────────────────────────────────

/** buildLoopSnapshot 的输入：每一项都是 mainLoop 当轮已经读到手的持久化事实。 */
export interface LoopSnapshotFacts {
  guard: PolicyGuardVerdict;
  forcedClosure?: GuardClosureDimension;
  allSourcesExhausted: boolean;
  /** 阶段 3：剩余 required 缺口全部 blocked 时的终止原因（canonical 快照给出，见 §3.5） */
  remainingGapsBlocked?: ResearchStopReason;
  hasCitableEvidence: boolean;
  latestRevisionId?: string;
  latestAssessment?: PolicyAssessment;
  /** 本轮已经尝试过评估但 Gate 不可用（未装配 / checkpoint 不成立 / 判定降级） */
  evidenceAssessmentUnavailable?: boolean;
  transcript: TranscriptEntry[];
  /** deriveBudgetState().turnCount：已经跑完的轮数，同时是下一轮的 turnIndex */
  turnCount: number;
  /** 阶段 3：逐轮新增可引用别名数（citableCountsByTurn），streak 的 new_revision 判据 */
  newCitableCountsByTurn?: ReadonlyMap<number, number>;
  /** 阶段 5（§3.7）：coverage 会话的遍历事实（research/coveragePolicy.ts 派生），relevance 恒缺省 */
  coverage?: CoveragePolicyState;
}

export function buildLoopSnapshot(facts: LoopSnapshotFacts): ResearchLoopSnapshot {
  return {
    guard: facts.guard,
    ...(facts.forcedClosure ? { forcedClosure: facts.forcedClosure } : {}),
    allSourcesExhausted: facts.allSourcesExhausted,
    ...(facts.remainingGapsBlocked ? { remainingGapsBlocked: facts.remainingGapsBlocked } : {}),
    hasCitableEvidence: facts.hasCitableEvidence,
    ...(facts.latestRevisionId ? { latestRevisionId: facts.latestRevisionId } : {}),
    ...(facts.latestAssessment ? { latestAssessment: facts.latestAssessment } : {}),
    ...(facts.evidenceAssessmentUnavailable ? { evidenceAssessmentUnavailable: true } : {}),
    streaks: deriveNoRevisionStreaks(facts.transcript, facts.turnCount, facts.newCitableCountsByTurn),
    // WP-13：换向次数从 transcript 上 origin='action_resolver' 的动作重建（阶段 1 的恒 0 占位
    // 已接通真实事实来源）。
    resolverRedirectsUsed: resolverRedirectsOf(facts.transcript),
    consumedActionKeys: consumedActionKeysOf(facts.transcript),
    ...(facts.coverage ? { coverage: facts.coverage } : {}),
  };
}
