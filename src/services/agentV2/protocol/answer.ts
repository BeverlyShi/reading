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
   */
  evidence?: Evidence[];
}
