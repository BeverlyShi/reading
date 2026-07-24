export const AGENT_V2_SCHEMA_VERSION = 1 as const;

export type AgentSchemaVersion = typeof AGENT_V2_SCHEMA_VERSION;
export type AgentPhase = 'probe' | 'research' | 'answer' | 'review';
export type SourceConstraint =
  | { mode: 'none' }
  | { mode: 'book_only' }
  | { mode: 'web_required' }
  | { mode: 'no_retrieval' };

export interface ScopeTarget {
  type: 'selected_text' | 'current_book' | 'prior_turn' | 'named_book' | 'current_topic';
  ref: string;
  label: string;
}

export type ResolvedScope =
  | { status: 'none' }
  | { status: 'resolved'; confidence: 'high' | 'low'; targets: ScopeTarget[] }
  | { status: 'ambiguous'; candidates: ScopeTarget[] };

export interface AnswerRequirement {
  type: 'language' | 'format' | 'length' | 'depth';
  value: string;
}

export interface AgentRequest {
  schemaVersion: AgentSchemaVersion;
  requestId: string;
  conversationId: string;
  userMessage: string;
  runId: string;
  createdAt: string;
}

export interface TaskContract {
  schemaVersion: AgentSchemaVersion;
  resolvedQuestion: string | null;
  resolvedScope: ResolvedScope;
  sourceConstraint: SourceConstraint;
  answerRequirements: AnswerRequirement[];
}

export interface FrozenTask {
  schemaVersion: AgentSchemaVersion;
  taskId: string;
  runId: string;
  request: AgentRequest;
  contract: TaskContract;
  createdAt: string;
}

export interface AgentFailure {
  schemaVersion: AgentSchemaVersion;
  code:
    | 'invalid_phase_output'
    | 'operation_in_progress'
    | 'phase_failed'
    | 'validation_failed'
    | 'persistence_failed';
  message: string;
  phase?: AgentPhase;
  retryable: boolean;
}

export interface AgentBlocked {
  reasonCode:
    | 'source_unavailable'
    | 'tool_unavailable'
    | 'budget_exhausted'
    | 'required_material_missing'
    | 'research_failed';
  message: string;
  retryable: boolean;
}

export type AgentTerminalKind =
  | 'completed'
  | 'partial'
  | 'blocked'
  | 'failed'
  | 'cancelled';

export interface AgentTerminalState {
  schemaVersion: AgentSchemaVersion;
  taskId: string;
  runId: string;
  kind: AgentTerminalKind;
  outputRef?: string;
  failure?: AgentFailure;
  blocked?: AgentBlocked;
  completedAt: string;
}
