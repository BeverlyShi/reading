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
      /**
       * evidence_boundary（BEV-361 新增）：用户在 restricted 卡片上选「保持不检索」后的形态。
       * 作答层见到它必须只说明「已确定的部分 + 缺失的证据」，不得凭模型记忆强答——
       * 那正是 restricted 分支存在的意义。其余 basis 沿用需求 §2 原定义。
       */
      basis:
        | 'conversation'
        | 'transformation'
        | 'provided_text'
        | 'creative'
        | 'system_context'
        | 'evidence_boundary';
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
