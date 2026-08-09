/**
 * research/turnProgress.ts — 从持久化 transcript 归约研究轮进展。
 *
 * 协议修复轮与语义无进展是两件事：前者的工具尚未真正执行，不能据此判断检索方向没有
 * 新材料；但也不能无限重试，所以 loopGuard 为它保留独立的有限预算。
 */
import {
  isTerminalRejection,
  type RejectionCode,
  type TranscriptEntry,
} from '../protocol';

export type ResearchTurnProgress = 'progress' | 'semantic_no_progress' | 'protocol_repair' | 'neutral';

/**
 * 能靠下一轮改正调用形状/参数而恢复的协议拒绝。重复 query、来源耗尽、搜索失败等已经反映
 * 真实检索状态，不在这里；终结性分类仍以 protocol/registry.ts 的既有定义为准。
 */
const REPAIRABLE_PROTOCOL_REJECTION_CODES: ReadonlySet<RejectionCode> = new Set([
  'invalid_arguments',
  'scope_violation',
  'source_forbidden',
  'concurrency_limit',
  'research_not_started',
  'unknown_tool',
  'query_language_mismatch',
  'gap_not_open',
  'invalid_assessment_alias',
  'assessment_required',
  'invalid_initial_assessment',
  'assessment_mismatch',
  'assessment_structure_changed',
  'progress_search_required',
  'progress_submit_required',
  // 下一轮把 update_research_progress 收敛成一次、或改正 patch 形状即可恢复，与上面两个
  // progress_* 同性质：工具没真正执行，不构成「这个检索方向没有新材料」的证据。
  'multiple_progress_updates',
  'invalid_progress_update',
]);

export function isRepairableProtocolRejection(code: string | undefined): boolean {
  if (!code || isTerminalRejection(code as RejectionCode)) return false;
  return REPAIRABLE_PROTOCOL_REJECTION_CODES.has(code as RejectionCode);
}

/**
 * 只归约已经落完 tool_result 的轮次。缺失结果的崩溃缝不伪装成协议修复；恢复补齐后再判断。
 * Turn 0 只有 begin_research 时是交接轮，不算一次语义检索尝试。
 */
export function reduceResearchTurnProgress(
  transcript: TranscriptEntry[],
  newCandidateCounts: Map<number, number>,
): Map<number, ResearchTurnProgress> {
  const resultsByTurnAndUseId = new Map<string, Extract<TranscriptEntry, { kind: 'tool_result' }>>();
  for (const entry of transcript) {
    if (entry.kind === 'tool_result') {
      resultsByTurnAndUseId.set(`${entry.turnIndex}:${entry.toolUseId}`, entry);
    }
  }

  const progress = new Map<number, ResearchTurnProgress>();
  for (const entry of transcript) {
    if (entry.kind !== 'assistant') continue;
    if ((newCandidateCounts.get(entry.turnIndex) ?? 0) > 0) {
      progress.set(entry.turnIndex, 'progress');
      continue;
    }
    if (entry.toolCalls.length > 0 && entry.toolCalls.every(call => call.tool === 'begin_research')) {
      progress.set(entry.turnIndex, 'neutral');
      continue;
    }
    const results = entry.toolCalls.map(call => resultsByTurnAndUseId.get(`${entry.turnIndex}:${call.toolUseId}`));
    if (
      results.length > 0
      && results.every(result => result?.isError && isRepairableProtocolRejection(result.errorCode))
    ) {
      progress.set(entry.turnIndex, 'protocol_repair');
      continue;
    }
    progress.set(entry.turnIndex, 'semantic_no_progress');
  }
  // 候选登记是独立于 transcript 的更强进展事实；即使 transcript 暂时读不到，也不能把已有
  // 候选的轮次误判为零进展。
  for (const [turnIndex, count] of newCandidateCounts) {
    if (count > 0) progress.set(turnIndex, 'progress');
  }
  return progress;
}
