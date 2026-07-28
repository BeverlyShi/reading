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
 * Reviewer v2 的审查码（BEV-368 R1 职权收窄）：从原六项"忠实性 + 质量"混合检查收窄为
 * 四类实质性错误 + 一项连锁 coverage 检查，把"合理转述/程度词差异/文风取舍"这类非
 * 实质性差异逐出审查职权（见 reviewSystemPromptV2.ts 的豁免条款）：
 *  - fabricated_fact：编造事实——论断在所有被引证据中都不存在；
 *  - citation_mismatch：引用错配——[[cite:src_N]] 所指片段不包含对应论断的内容；
 *  - reversed_conclusion：结论反向——答案结论与证据表述相反或实质矛盾；
 *  - number_unit_error：数字/单位错误——数字、单位、比例与证据不一致；
 *  - misleading_completeness：coverage 高估（沿用自旧六项），但只在存在其它 material
 *    violation 时才允许连锁判定，不得单独因转述风格判定（reviewParse.ts 兜底强制降级）。
 */
export type SemanticReviewCheckCode =
  | 'fabricated_fact'
  | 'citation_mismatch'
  | 'reversed_conclusion'
  | 'number_unit_error'
  | 'misleading_completeness';

export interface SemanticReviewCheck {
  code: SemanticReviewCheckCode;
  /** BEV-368 R1：只有 material 触发 repair；minor 仅记录进 trace，不阻断放行 */
  severity: 'material' | 'minor';
  analysis: string;
  claimExcerpt?: string;
  /** 涉及的引用别名（src_N） */
  materialAliases?: string[];
  /** 该问题是否可通过 Repair v2（删除/收窄/补引用/降级 partial）修复 */
  fixability?: 'fixable' | 'unfixable';
}

export interface SemanticReviewResult {
  schemaVersion: AgentSchemaVersion;
  /**
   * BEV-368 R2：只含 violation 条目（不再逐项输出 ok），没有问题时为空数组——
   * "空数组=通过"是本类型的核心约定，调用方（workflowMachine.ts）据此判定放行。
   */
  checks: SemanticReviewCheck[];
  /**
   * BEV-368 R4：审查（含复审）两次尝试后仍无法产出合法结果（截断/解析失败）时的降级标记；
   * true 时 checks 恒为空，调用方路由到既有 fallback 证据摘要编排，不再判 task_failed。
   */
  degraded?: boolean;
}
