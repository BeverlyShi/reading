import type {
  AgentSchemaVersion,
  ResolvedScope,
  SourceConstraint,
} from './shared';

type UnambiguousScope = Exclude<ResolvedScope, { status: 'ambiguous' }>;
type AmbiguousScope = Extract<ResolvedScope, { status: 'ambiguous' }>;

export type ProbeDecision =
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'direct';
      resolvedQuestion: string;
      resolvedScope: UnambiguousScope;
      sourceConstraint: SourceConstraint;
      basis: 'conversation' | 'transformation' | 'provided_text' | 'creative' | 'system_context';
    }
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'investigate';
      resolvedQuestion: string;
      resolvedScope: UnambiguousScope;
      sourceConstraint: SourceConstraint;
    }
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'restricted';
      resolvedQuestion: string;
      resolvedScope: UnambiguousScope;
      sourceConstraint: { mode: 'no_retrieval' };
      reason: 'evidence_required_but_retrieval_forbidden';
    }
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'clarify';
      resolvedQuestion: null;
      resolvedScope: AmbiguousScope;
      sourceConstraint: SourceConstraint;
      clarificationQuestion: string;
    };

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
  targetRefs?: string[];
}

export interface DecisionResolution {
  optionId?: string;
  freeText?: string;
}

export interface PendingDecision {
  schemaVersion: AgentSchemaVersion;
  id: string;
  taskId: string;
  taskRef: string;
  kind: 'clarify' | 'restricted';
  question: string;
  options: DecisionOption[];
  sourceOperationId: string;
  nextProbeAttempt: number;
  createdAt: string;
  resolvedAt?: string;
  resolution?: DecisionResolution;
  resolutionIdempotencyKey?: string;
}
