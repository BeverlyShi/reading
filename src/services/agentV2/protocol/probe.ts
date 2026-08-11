import type {
  AgentSchemaVersion,
  AnswerRequirement,
  EvidenceGoal,
  QuestionComplexity,
  ResolvedScope,
  SourceConstraint,
} from './shared';
import type { EvidenceAssessment } from './researchAssessment';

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
       * Probe 建立的初始研究清单。新决策恒写入；可选仅用于兼容本变更前已落库的 operation。
       * Researcher 只能更新 status 与 supportingAliases，不得改写维度结构。
       */
      initialAssessment?: EvidenceAssessment;
      /**
       * BEV-369 旧入口曾允许 begin_research 同轮携带首批检索。新 Probe 不再产生本字段；
       * 保留只为恢复本变更前已落库的 operation。
       */
      initialSearchCalls?: {
        toolUseId: string;
        tool: 'search_books' | 'search_web';
        input: Record<string, unknown>;
      }[];
      /**
       * 方案 4c：首搜 query 与 resolvedQuestion 严格分离。resolvedQuestion 供内部推理与作答
       * 核对（允许带日期锚、口径澄清这类元指令文本），initialQuery 是**只供检索**的干净句子
       * ——Runtime 首搜（loopDriver.bootstrapSearchCalls）按原文直接使用它，不再回退到
       * resolvedQuestion 整句原文（实证：「当前日期为2026-08-11（周二），"最新"指…」这类句子
       * 当 query 用，改写质量极差，直接拉低首搜命中率）。
       *
       * 契约上 begin_research 恒必填（prompt + 工具 schema required 约束模型），类型与协议校验
       * 层仍保持可选：恢复重放会从 agent_operations.result 读回本变更前落库的 decision，
       * 那些数据没有本字段，校验层收紧会让恢复直接炸。运行时缺失按降级处理（首搜不合成，
       * turn 1 走 CLASSIFY_NO_REVISION 换向），不抛错。
       */
      initialQuery?: string;
      /**
       * initialQuery 使用的语言（ISO 639-1 两位小写代码），与唯一 resourceLanguage 一致时才合法。
       * 与 initialQuery 不同，它始终是可选的：目标资源语言不唯一或无法确定时要求模型给出语言
       * 只会诱发瞎猜，缺省时消费方回退到 resourceLanguageOf(session)。
       */
      queryLanguage?: string;
      /**
       * BEV-360：题面明确提出的结构化作答要求（比较维度/来源等级/时间口径等），由 probe
       * 从题面提取——只提取明确写出的要求，不发明。冻结进 TaskContract.answerRequirements，
       * 供研究环契约摘要与净室 compose 逐项核对（见 answer/composeServiceV2.ts）。
       */
      answerRequirements?: AnswerRequirement[];
      /** 仅可信代码在 exact TaskContract 命中后写入；模型输出会在 normalize 层被丢弃。 */
      reusedPriorAnswer?: {
        taskIdentityKey: string;
        sourceTaskId: string;
        messageRef: string;
        outputRef: string;
      };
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
