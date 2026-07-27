import type { AgentSchemaVersion } from './shared';
import type { Evidence } from './research';

export interface AnswerDraft {
  schemaVersion: AgentSchemaVersion;
  body: string;
}

export type AnswerValidationIssueCode =
  | 'missing_citation'
  | 'unsupported_claim'
  | 'misused_evidence'
  | 'missing_finding'
  | 'scope_expansion'
  | 'overstated_coverage'
  | 'requirement_violation';

export interface AnswerValidation {
  schemaVersion: AgentSchemaVersion;
  passed: boolean;
  issues: Array<{
    code: AnswerValidationIssueCode;
    claimText?: string;
    evidenceIds?: string[];
    message: string;
  }>;
}

export interface FinalAnswer {
  schemaVersion: AgentSchemaVersion;
  body: string;
  evidenceIds: string[];
  coverage: 'complete' | 'partial';
  /**
   * BEV-366：按正文角标顺序排列的已引用证据（与 evidenceIds 对齐）。
   * UI 据此渲染可点角标与引用列表（CFI 跳转 / 外链）；缺省（direct 路径、旧数据）无引用 UI。
   *
   * BEV-376：v2 链路（answer/renderAnswerV2.ts）复用同一个 Evidence 联合类型渲染，
   * questionId/relation 用空串/'supports' 占位——v2 登记簿本就没有问题 id / 支持-矛盾
   * 关系这两个概念，占位不进入正文、也不被 UI 渲染（buildV1Citations 只读 quote/locator/url 等）。
   */
  evidence?: Evidence[];
}

// ── v2 作答闸门 / 语义审查 / Repair（BEV-376）────────────────────────────────

/**
 * Repair v2 的输出：与 AnswerDraft 同源但多带 coverage/limitations——Repair 允许把
 * coverage 从 complete 降级为 partial（证据不足时唯一合法的收窄手段），不允许反向升级。
 */
export interface AnswerRepairOutput {
  schemaVersion: AgentSchemaVersion;
  answerDraft: string;
  coverage: 'complete' | 'partial';
  limitations?: string[];
}

/**
 * Reviewer v2 的六项终端审查码。与 v1 AnswerValidationIssueCode 是两套独立的封闭集合
 * （BEV-376：v2 Reviewer 只审"即将发布的答案"，不是 v1 那种"整篇研究忠实性"审查，
 * 集合有重叠但不同一——unresolved_conflict/misleading_completeness 是 v1 没有的两项，
 * v1 的 missing_finding/overstated_coverage/requirement_violation 在 v2 不适用，
 * 不混进同一个类型，避免两套语义在一个 union 里打架）。
 */
export type SemanticReviewCheckCode =
  | 'unsupported_claim'
  | 'missing_citation'
  | 'misused_evidence'
  | 'scope_expansion'
  | 'unresolved_conflict'
  | 'misleading_completeness';

export interface SemanticReviewCheck {
  code: SemanticReviewCheckCode;
  verdict: 'ok' | 'violation';
  analysis: string;
  claimExcerpt?: string;
  /** 涉及的引用别名（src_N），仅 violation 时可能有值 */
  materialAliases?: string[];
  /** 该问题是否可通过 Repair v2（删除/收窄/补引用/降级 partial）修复 */
  fixability?: 'fixable' | 'unfixable';
}

export interface SemanticReviewResult {
  schemaVersion: AgentSchemaVersion;
  checks: SemanticReviewCheck[];
}
