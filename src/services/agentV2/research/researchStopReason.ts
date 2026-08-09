/**
 * research/researchStopReason.ts — 研究终止原因的封闭领域值（方案 §3.5 / §3.10）
 *
 * 现状里「为什么停止研究」散在三处字符串：loopGuard 的 forceClosure.dimension、loopDriver
 * blocked 出口的 reasonCode、以及落库的 ClosureReason（protocol/registry.ts）。本文件把它们
 * 收敛成一个 tagged union，并给出**现状值 ↔ union 的显式映射**：映射一律 exhaustive switch，
 * 未收录值抛错，不静默变 undefined、也不压成统一失败（§3.10 末段的硬要求）。
 *
 * 阶段 1 只定义与映射，不接线：loopGuard/loopDriver/持久化的字符串口径原样不动，WP-6 才把
 * Policy 出口的 stop reason 换算回这些字符串（用 guardDimensionForStopReason /
 * blockedReasonCodeForStopReason 两个反向函数，保证往返无损）。
 */

/**
 * 方案 §3.5 的 tagged union。三点与现状的对齐说明：
 * - `gap_attempt_limit` 阶段 3 已接通（事实来源见 research/researchProgress.ts
 *   canonicalProgressSnapshotOf / MAX_GAP_ACQUISITION_ATTEMPTS）；`tool_forbidden` 仍**没有
 *   事实来源**：工具政策拒绝在现状只拒单次调用、不封死该 gap 的其余取证途径，也就不终止
 *   研究环。它先定义出来，接通前任何映射函数都不会产出它，不伪造。
 * - `no_new_evidence` 是阶段 1 在 §3.5 六元基础上补的第七元：loopGuard 的 `no_progress` /
 *   `duplicate_query_loop` 两个维度在 §3.5 里没有对应项，而 §3.10 明令映射不得丢信息、
 *   不得压成统一失败——若强行并进 `source_exhausted`，两个现存维度会退化成同一个值，
 *   落库的 ClosureReason 也就无法往返。取舍见本文件头注释与实现报告。
 * - `budget_exhausted.dimension` 的四个值与 loopGuard budgetExceeded 的四条判据一一对应。
 */
export type ResearchStopReason =
  | { kind: 'source_exhausted'; gapId?: string }
  /** 阶段 4 接通（工具政策禁止导致整体终止）；现状 toolGate 只拒单次调用，不产出本值 */
  | { kind: 'tool_forbidden'; gapId?: string; tool: string }
  /**
   * 阶段 3 接通：逐 gap 尝试上限来自 canonical progress.attempts。
   * gapId 与 §3.5 草案的必填不同，改为可选——从 canonical 快照产出时恒带 gapId；而从持久化的
   * `forced_closure:<dimension>` 反解时，那一列只存维度、还原不出是哪个 gap，宁可缺省也不伪造。
   */
  | { kind: 'gap_attempt_limit'; gapId?: string }
  | { kind: 'budget_exhausted'; dimension: 'turns' | 'search_calls' | 'page_reads' | 'elapsed_time' }
  | { kind: 'protocol_repair_exhausted' }
  | { kind: 'no_usable_evidence' }
  | { kind: 'no_new_evidence'; streak: 'evidence_no_progress' | 'duplicate_query_loop' };

/**
 * 现状 forceClosure.dimension 的全部取值。前七个由 loopGuard.createLoopGuard 产出
 * （budgetExceeded 四维 + protocol_repair_exhausted / duplicate_query_loop / no_progress），
 * `sources_exhausted` 由 loopDriver.mainLoop 的动作空间坍缩检测产出（allSourcesExhausted），
 * `gap_attempt_limit` 由阶段 3 的 canonical 快照产出（剩余 required 缺口全部 blocked）。
 * 与 protocol/registry.ts closureReasonForGuardDimension 收录的字面量是同一份清单。
 */
export type GuardClosureDimension =
  | 'max_turns'
  | 'max_search_calls'
  | 'max_page_reads'
  | 'max_elapsed_ms'
  | 'no_progress'
  | 'duplicate_query_loop'
  | 'protocol_repair_exhausted'
  | 'sources_exhausted'
  | 'gap_attempt_limit';

/** 现状 blocked 出口的 reasonCode（loopGuard 一个、loopDriver 两个） */
export type BlockedReasonCode =
  | 'no_usable_evidence'
  | 'invalid_researcher_output'
  /** 只出现在 resume 的兜底路径（loopDriver.outcomeForTerminal 解不出 JSON 时），原因已丢失 */
  | 'research_failed';

const GUARD_CLOSURE_DIMENSIONS: ReadonlySet<string> = new Set<GuardClosureDimension>([
  'max_turns',
  'max_search_calls',
  'max_page_reads',
  'max_elapsed_ms',
  'no_progress',
  'duplicate_query_loop',
  'protocol_repair_exhausted',
  'sources_exhausted',
  'gap_attempt_limit',
]);

const BLOCKED_REASON_CODES: ReadonlySet<string> = new Set<BlockedReasonCode>([
  'no_usable_evidence',
  'invalid_researcher_output',
  'research_failed',
]);

/** 未收录值一律抛错——§3.10 不允许静默降级，宁可让接线处炸掉也不写错 termination_reason */
function unmapped(label: string, value: never): never {
  throw new Error(`researchStopReason: ${label} 未收录的取值 ${JSON.stringify(value)}`);
}

export function isGuardClosureDimension(raw: string): raw is GuardClosureDimension {
  return GUARD_CLOSURE_DIMENSIONS.has(raw);
}

export function isBlockedReasonCode(raw: string): raw is BlockedReasonCode {
  return BLOCKED_REASON_CODES.has(raw);
}

/** guard 触发维度 → 领域值。字符串边界先用 isGuardClosureDimension 收窄，本函数只吃收窄后的值。 */
export function stopReasonForGuardDimension(dimension: GuardClosureDimension): ResearchStopReason {
  switch (dimension) {
    case 'max_turns': return { kind: 'budget_exhausted', dimension: 'turns' };
    case 'max_search_calls': return { kind: 'budget_exhausted', dimension: 'search_calls' };
    case 'max_page_reads': return { kind: 'budget_exhausted', dimension: 'page_reads' };
    case 'max_elapsed_ms': return { kind: 'budget_exhausted', dimension: 'elapsed_time' };
    case 'no_progress': return { kind: 'no_new_evidence', streak: 'evidence_no_progress' };
    case 'duplicate_query_loop': return { kind: 'no_new_evidence', streak: 'duplicate_query_loop' };
    case 'protocol_repair_exhausted': return { kind: 'protocol_repair_exhausted' };
    case 'sources_exhausted': return { kind: 'source_exhausted' };
    // 反解不出是哪个 gap（termination_reason 只存维度），gapId 缺省，见该 union 成员注释。
    case 'gap_attempt_limit': return { kind: 'gap_attempt_limit' };
    default: return unmapped('GuardClosureDimension', dimension);
  }
}

/**
 * 反向映射：Policy 出口的 stop reason → 现状 dimension 字符串，供 WP-6 调用
 * registry.markForcedClosure（它内部再走 closureReasonForGuardDimension 落 ClosureReason 列）。
 *
 * 返回 null 的两个 kind 都不是 forced closure 语义：no_usable_evidence 走 blocked 出口，
 * tool_forbidden 要等阶段 4 才有事实来源与落库口径。调用方必须显式
 * 处理 null（不得当成某个具体维度），这与「未知值静默变 undefined」不是一回事——这里的
 * null 是穷尽分支后的确定结论。
 */
export function guardDimensionForStopReason(reason: ResearchStopReason): GuardClosureDimension | null {
  switch (reason.kind) {
    case 'budget_exhausted':
      switch (reason.dimension) {
        case 'turns': return 'max_turns';
        case 'search_calls': return 'max_search_calls';
        case 'page_reads': return 'max_page_reads';
        case 'elapsed_time': return 'max_elapsed_ms';
        default: return unmapped('ResearchStopReason.budget_exhausted.dimension', reason.dimension);
      }
    case 'no_new_evidence':
      switch (reason.streak) {
        case 'evidence_no_progress': return 'no_progress';
        case 'duplicate_query_loop': return 'duplicate_query_loop';
        default: return unmapped('ResearchStopReason.no_new_evidence.streak', reason.streak);
      }
    case 'protocol_repair_exhausted': return 'protocol_repair_exhausted';
    case 'source_exhausted': return 'sources_exhausted';
    case 'gap_attempt_limit': return 'gap_attempt_limit';
    case 'no_usable_evidence': return null;
    case 'tool_forbidden': return null;
    default: return unmapped('ResearchStopReason', reason);
  }
}

/**
 * blocked reasonCode → 领域值。`research_failed` 返回 null：那是旧数据里原因已经丢失的
 * 兜底码（loopDriver.decodeBlockedReason 解不出 JSON 时用），不得伪造成任何具体 reason，
 * 调用方按「原因未知」展示。真正未收录的字符串由 isBlockedReasonCode 在边界处拦掉。
 */
export function stopReasonForBlockedReasonCode(code: BlockedReasonCode): ResearchStopReason | null {
  switch (code) {
    case 'no_usable_evidence': return { kind: 'no_usable_evidence' };
    // 研究员输出协议校验失败且无证据可降级——与「协议修复预算耗尽」同一族终止事实
    case 'invalid_researcher_output': return { kind: 'protocol_repair_exhausted' };
    case 'research_failed': return null;
    default: return unmapped('BlockedReasonCode', code);
  }
}

/**
 * 反向映射：BLOCKED 出口 → 现状 reasonCode 字符串（loopDriver 落 encodeBlockedReason）。
 * 现状 BLOCKED 只在「一条 citable 证据都没有」和「协议失败且无证据」两种情形发生，
 * 其余 stop reason 走 forced closure/partial，落到这里说明接线处用错了出口，抛错。
 */
export function blockedReasonCodeForStopReason(reason: ResearchStopReason): BlockedReasonCode {
  switch (reason.kind) {
    case 'no_usable_evidence': return 'no_usable_evidence';
    case 'protocol_repair_exhausted': return 'invalid_researcher_output';
    case 'source_exhausted':
    case 'tool_forbidden':
    case 'gap_attempt_limit':
    case 'budget_exhausted':
    case 'no_new_evidence':
      throw new Error(`researchStopReason: ${reason.kind} 不是 BLOCKED 出口的终止原因`);
    default: return unmapped('ResearchStopReason', reason);
  }
}
