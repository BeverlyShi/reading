import type {
  AgentBlocked,
  AgentFailure,
  AgentPhase,
  AgentSchemaVersion,
  AgentTerminalKind,
} from './shared';
import type { ResearchRoundMetrics } from './researchProcess';
import type { ResearchBudgetState } from './registry';

interface RuntimeEventBase {
  schemaVersion: AgentSchemaVersion;
  runId: string;
  taskId: string;
  timestamp: string;
}

export type AgentRuntimeEvent =
  | (RuntimeEventBase & { type: 'task_started' })
  | (RuntimeEventBase & { type: 'phase_started' | 'phase_completed'; phase: AgentPhase })
  | (RuntimeEventBase & {
      type: 'decision_required';
      decisionId: string;
      decisionKind: 'clarify' | 'restricted';
    })
  | (RuntimeEventBase & { type: 'decision_resolved'; decisionId: string })
  /**
   * BEV-361：探测模型给出的 ref 未通过真值校验，已被剔除。
   * 必须外发而不是静静吃掉——「模型编造资源 ID」是最需要被计量的模型行为，
   * 不发事件它就永远不会进任何看板。
   */
  | (RuntimeEventBase & {
      type: 'probe_ref_rejected';
      ref: string;
      reason: 'unknown_ref' | 'type_mismatch';
    })
  /**
   * BEV-369：首轮工具调用违反 §2.2 裁决规则时外发——同 probe_ref_rejected 的理由，
   * 「路由工具附带检索被丢弃」「检索调用超额被截断」都是需要被计量的模型行为。
   */
  | (RuntimeEventBase & {
      type: 'first_turn_violation';
      violation: 'routing_with_search_dropped' | 'search_calls_truncated';
      dropped: number;
    })
  | (RuntimeEventBase & { type: 'research_progress'; message: string })
  /**
   * BEV-363：每轮督导的计量。经 sinkAgentRuntimeEvent 落盘时自带 runId/taskId/phase，
   * 与 BEV-365 的口径天然对齐，不必再起一套 V2 专用的埋点通道。
   *
   * BEV-368：v1 固定阶段链遗留事件类型，随 BEV-372 起的自由 function-calling loop 已无
   * 发射点（研究轮进度改由下方 research_turn_started/research_tool_started 等承载）。
   * 类型本身保留不删——NDJSON 落盘/评测采集器仍可能读到历史数据里的 kind='research_round'。
   */
  | (RuntimeEventBase & { type: 'research_round' } & ResearchRoundMetrics)
  /**
   * BEV-372：Researcher Loop 驱动器（research/loopDriver.ts）的进度事件。全部只含展示级信息，
   * candidateRef/actionId/toolUseId 等内部 ID 禁止出现在这里——事件面向计量/UI，不是调试内部状态。
   */
  | (RuntimeEventBase & { type: 'research_loop_started'; scopeSummary: string })
  | (RuntimeEventBase & { type: 'research_turn_started'; turnIndex: number })
  | (RuntimeEventBase & { type: 'research_tool_started'; tool: string; summary: string })
  | (RuntimeEventBase & {
      type: 'research_tool_finished';
      tool: string;
      status: string;
      summary: string;
      /** BEV-P0-1：本次调用新增的候选数，展示级信息（同上一条注释的口径），可选——
       * 仅 search_books/search_web/read_page 的成功结果携带，failed/rejected 不带。 */
      hits?: number;
    })
  | (RuntimeEventBase & {
      type: 'research_forced_closure';
      /** Guard / session 持久化的机械收口维度；历史事件缺省。 */
      reason?: string;
      /** 触发收口后即将执行的研究轮（0-based）；历史事件缺省。 */
      turnIndex?: number;
      /** 最近一版持久化 assessment 中仍为 required+missing 的缺口。 */
      openGapIds?: string[];
      /** guard.check 使用的同一份权威预算快照。 */
      budgetSnapshot?: ResearchBudgetState;
    })
  | (RuntimeEventBase & { type: 'research_answer_pending'; coverage: string })
  | (RuntimeEventBase & {
      type: 'research_turn_violation';
      violation: string;
      dropped: number;
    })
  | (RuntimeEventBase & { type: 'answer_stream'; chunk: string })
  | (RuntimeEventBase & {
      type: 'task_completed' | 'task_partial' | 'task_cancelled';
      terminalKind: AgentTerminalKind;
    })
  | (RuntimeEventBase & {
      type: 'task_blocked';
      terminalKind: 'blocked';
      blocked: AgentBlocked;
    })
  | (RuntimeEventBase & { type: 'task_failed'; failure: AgentFailure });

export interface PersistedOperation {
  schemaVersion: AgentSchemaVersion;
  operationId: string;
  idempotencyKey: string;
  taskId: string;
  runId: string;
  phase: AgentPhase;
  status: 'running' | 'completed';
  attempt: number;
  result?: unknown;
  updatedAt: string;
}
