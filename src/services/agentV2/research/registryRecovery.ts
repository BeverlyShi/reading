/**
 * research/registryRecovery.ts — v2 自由工具循环恢复定位（BEV-370）
 *
 * 纯函数，不查库：全部输入显式传参（session/transcript/attempts），供 BEV-372 的驱动器
 * 接线。recovery.ts / workflowMachine.ts（v1 恢复链路）本 issue 不动，这里只是给 v2
 * 驱动器准备好「崩溃后从哪续跑」的判定逻辑。
 */

import { actionIdFor } from './actionId';
import type { ResearchSessionV2, SearchAttemptRecord, TranscriptEntry, TranscriptToolCall } from '../protocol';

export type ResumeAction = 'retry' | 'finalize_only';

/**
 * 待补执行的工具调用 + 续跑策略：
 *  - 'retry'：对应 attempt 缺失（从未认领）或仍 running（只读检索，同 actionId 重新认领
 *    不重复扣费）→ 可安全重新发起。
 *  - 'finalize_only'：对应 attempt 已进入终态（completed/empty/failed/rejected）→ 执行本身
 *    已经跑完（含证据登记，若有），只差把结果写回 transcript，不必重新检索。
 */
export interface PendingToolCall extends TranscriptToolCall {
  resumeAction: ResumeAction;
}

export type ResumePoint =
  | { kind: 'next_model_call'; turnIndex: number }
  | { kind: 'pending_tool_executions'; turnIndex: number; pending: PendingToolCall[] }
  | { kind: 'terminal' }
  | { kind: 'answer_pending' };

const TERMINAL_STATUSES = new Set(['completed', 'partial', 'blocked', 'cancelled']);

type AssistantEntry = Extract<TranscriptEntry, { kind: 'assistant' }>;
type ToolResultEntry = Extract<TranscriptEntry, { kind: 'tool_result' }>;

/**
 * 单条待补工具调用的续跑策略。ordinal 约定：assistant 消息 toolCalls 数组内的 1-based
 * 位置（0 留给 assistant 自身，与 agent_research_transcript.ordinal 同一口径）——只有
 * 这样才能靠 actionIdFor 反推出与执行时同一个 actionId，对上 attempts 里的认领记录。
 */
function resumeActionFor(
  researchSessionId: string,
  turnIndex: number,
  call: TranscriptToolCall,
  ordinal: number,
  attemptsById: Map<string, SearchAttemptRecord>,
): ResumeAction {
  const actionId = actionIdFor(researchSessionId, turnIndex, call.tool, call.input, ordinal);
  const attempt = attemptsById.get(actionId);
  return !attempt || attempt.status === 'running' ? 'retry' : 'finalize_only';
}

/**
 * 定位崩溃/重启后应从哪里续跑：
 *  1. session 处于 answer_pending → { kind: 'answer_pending' }（等作答环收口，不是研究环的事）。
 *  2. session 已是终态（completed/partial/blocked/cancelled）→ { kind: 'terminal' }。
 *  3. transcript 为空 → { kind: 'next_model_call', turnIndex: 0 }（驱动器负责种子化首轮）。
 *  4. 最后一轮 assistant 的全部 toolCalls 都已有 tool_result → 该轮已完整，续到下一轮模型调用。
 *  5. 否则 → 该轮存在缺 tool_result 的工具调用，逐条给出续跑策略。
 */
export function locateResumePoint(
  session: Pick<ResearchSessionV2, 'researchSessionId' | 'status'>,
  transcript: TranscriptEntry[],
  attempts: SearchAttemptRecord[],
): ResumePoint {
  if (session.status === 'answer_pending') return { kind: 'answer_pending' };
  if (TERMINAL_STATUSES.has(session.status)) return { kind: 'terminal' };

  if (transcript.length === 0) return { kind: 'next_model_call', turnIndex: 0 };

  const latestTurnIndex = Math.max(...transcript.map(e => e.turnIndex));
  const turnEntries = transcript.filter(e => e.turnIndex === latestTurnIndex);
  const assistantEntry = turnEntries.find((e): e is AssistantEntry => e.kind === 'assistant');
  if (!assistantEntry) {
    throw new Error(`locateResumePoint: 轮次 ${latestTurnIndex} 缺 assistant 记录`);
  }

  const answeredToolUseIds = new Set(
    turnEntries
      .filter((e): e is ToolResultEntry => e.kind === 'tool_result')
      .map(e => e.toolUseId),
  );
  const attemptsById = new Map(attempts.map(a => [a.actionId, a]));

  const pending: PendingToolCall[] = assistantEntry.toolCalls
    .map((call, index) => ({ call, ordinal: index + 1 }))
    .filter(({ call }) => !answeredToolUseIds.has(call.toolUseId))
    .map(({ call, ordinal }) => ({
      ...call,
      resumeAction: resumeActionFor(
        session.researchSessionId,
        latestTurnIndex,
        call,
        ordinal,
        attemptsById,
      ),
    }));

  if (pending.length === 0) {
    return { kind: 'next_model_call', turnIndex: latestTurnIndex + 1 };
  }
  return { kind: 'pending_tool_executions', turnIndex: latestTurnIndex, pending };
}
