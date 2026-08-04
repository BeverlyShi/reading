import type {
  AgentSchemaVersion,
  AnswerRequirement,
  EvidenceGoal,
  QuestionComplexity,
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
      /**
       * BEV-369：首轮改路由工具后，answer_direct 工具调用自带完整答案草稿。
       * 可选字段（旧落库数据没有，恢复重放仍需通过 assertProbeDecision）；
       * 在 BEV-376 把作答链路接上之前，不作为作答依据使用，仅落库保留。
       */
      answerDraft?: string;
    }
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'investigate';
      resolvedQuestion: string;
      resolvedScope: UnambiguousScope;
      sourceConstraint: SourceConstraint;
      /** 缺省仅兼容旧 operation result；新 Probe 决策恒写入。 */
      evidenceGoal?: EvidenceGoal;
      /**
       * 延迟优化：单点题复杂度分级（可选，缺省 multi_part）。coverage 任务忽略此参数——
       * evidenceGoal==='coverage' 的既有覆盖优先（见 research/loopGuard.ts effectiveLimits）。
       */
      complexity?: QuestionComplexity;
      /**
       * BEV-369：begin_research 同轮可携带的首批检索调用（经 §2.2 裁决后最多 3 个）。
       * 本 issue 只登记进 operation result，真正执行归 BEV-371/372。
       */
      initialSearchCalls?: {
        toolUseId: string;
        tool: 'search_books' | 'search_web';
        input: Record<string, unknown>;
      }[];
      /**
       * BEV-360：题面明确提出的结构化作答要求（比较维度/来源等级/时间口径等），由 probe
       * 从题面提取——只提取明确写出的要求，不发明。冻结进 TaskContract.answerRequirements，
       * 供研究环契约摘要与净室 compose 逐项核对（见 answer/composeServiceV2.ts）。
       */
      answerRequirements?: AnswerRequirement[];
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
