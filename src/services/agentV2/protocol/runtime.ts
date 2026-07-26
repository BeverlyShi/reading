import type {
  AgentBlocked,
  AgentFailure,
  AgentPhase,
  AgentSchemaVersion,
  AgentTerminalKind,
} from './shared';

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
  | (RuntimeEventBase & { type: 'research_progress'; message: string })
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
