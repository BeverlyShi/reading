import type {
  AgentBlocked,
  AgentFailure,
  AgentPhase,
  AgentSchemaVersion,
  AgentTerminalKind,
} from './shared';
import type { ResearchRoundMetrics } from './researchProcess';
import type { AcquisitionOrigin, ResearchBudgetState } from './registry';

interface RuntimeEventBase {
  schemaVersion: AgentSchemaVersion;
  runId: string;
  taskId: string;
  timestamp: string;
}

/**
 * 对话内导入（import_to_bookshelf）落地的一本书，随 books_imported 事件外发给 UI 渲成书卡片。
 *
 * 这里出现 bookId 与本文件「事件禁止携带内部 ID」的约束不冲突：书 id 是**用户资源**的标识
 * （同 Citation.bookId 的口径），卡片要靠它打开阅读器；被禁的是 candidateRef / actionId /
 * toolUseId 那类研究环内部状态。
 */
export interface ImportedBookCard {
  bookId: string;
  title: string;
  format: string;
  status: 'imported' | 'duplicate' | 'transcribing';
  /** null = AI 没能归类（落未归类）；undefined = 这条本来就还轮不到归类（转写中） */
  topicName?: string | null;
  topicIsNew?: boolean;
  /** 重复导入时的「N 天前导入」 */
  importedAgo?: string;
}

/**
 * 方案 §3.10：Trace v2 呈现的 Research Agent 相位与失败边。
 *
 * 与 research/researchAgentPolicy.ts 的 RESEARCH_AGENT_STATES 故意不共用字面量——那边是
 * 状态机的目标状态（决策面），这里是观测口径（旁路）：Trace 想多呈现一条失败边
 * （no_revision）或改个名字，都不该牵动决策类型。
 */
export const RESEARCH_AGENT_TRACE_PHASES = [
  'precheck',
  'acquiring',
  'assessing',
  'no_revision',
  'packaging',
  'blocked',
] as const;

export type ResearchAgentTracePhase = (typeof RESEARCH_AGENT_TRACE_PHASES)[number];

/**
 * Trace 自身的 schema 版本，与 AGENT_V2_SCHEMA_VERSION（协议版本）互不相干：历史事件
 * （research_turn_started 等）没有这个字段即 v1，测评侧据此分版本归约（见
 * __evals__/agentV2TraceEvaluator.ts 的 metricVersion）。
 */
export const TRACE_SCHEMA_VERSION_V2 = 2;

export type AgentRuntimeEvent =
  | (RuntimeEventBase & { type: 'task_started' })
  | (RuntimeEventBase & { type: 'phase_started' | 'phase_completed'; phase: AgentPhase })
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
  /**
   * C.3：agent 自己定下的检索范围（第一轮工具调用暴露出来的那个）。
   *
   * 与上一条的分工：research_loop_started 的 scopeSummary 是接线层按「本次可检索的书」拼的
   * 事前范围，而这条是模型实际动手搜了哪几本——范围判断内化进 prompt 之后，前者只是候选池，
   * 后者才是本轮真正的范围。research_turn_started 的语义不变，这条不重新解释它。
   * scopeSummary 是书名拼成的展示串（书名是用户可见标签，不是内部 ID，符合本类型 :82-84 的约束）。
   */
  | (RuntimeEventBase & { type: 'research_scope_decided'; scopeSummary: string })
  | (RuntimeEventBase & { type: 'research_turn_started'; turnIndex: number })
  /**
   * Trace v2（方案 §3.10）：Research Agent 的相位事件。
   *
   * 与上一条的关系：`research_turn_started` 的语义**冻结不变**（一轮 Researcher 模型调用
   * 开始），历史数据与既有消费者原样可用；相位事件是并行的新增视角，不重新解释它。
   * transcript 的 turnIndex 继续只服务恢复与 action id，故意不出现在这里。
   *
   * 纯旁路观测：不参与任何研究决策，消费者按未知类型忽略即可。发射点与恢复/缓存判重策略
   * 见 research/loopDriver.ts 的「Trace v2」分节注释。
   */
  | (RuntimeEventBase & {
      type: 'research_agent_phase_started';
      traceSchemaVersion: typeof TRACE_SCHEMA_VERSION_V2;
      phase: ResearchAgentTracePhase;
      /** 本会话第几次取证（0 起，按取证轮计数）；只有 acquiring / no_revision 携带 */
      acquisitionIndex?: number;
      /** 阶段 2 起是 research/evidenceRevision.ts 派生的 EvidenceRevision.id。 */
      evidenceRevisionId?: string;
      /**
       * WP-10（§3.6）：本轮取证动作的结构化出身，只有 acquiring 且动作由 Runtime 合成时携带。
       * 缺省即「Researcher 自主取证」——判定读这个字段，不猜 toolUseId 前缀。
       */
      acquisitionOrigin?: AcquisitionOrigin;
    })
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
  /**
   * 对话内导入的落地结果（决策 5/15）：模型的文字汇总归它自己写，这条事件负责把
   * 「哪几本、id 是什么」交给 UI 渲成可点开的书卡片。失败/转后台的条目不在其中——
   * 卡片是「已经在书架里了」的凭据，点不开的东西不该长成卡片。
   */
  | (RuntimeEventBase & {
      type: 'books_imported';
      /** 本次处理过的条目总数（成功 / 重复 / 转后台 / 失败都算），过程卡报的就是它 */
      processed: number;
      books: ImportedBookCard[];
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
