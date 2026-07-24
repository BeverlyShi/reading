import type { AgentSchemaVersion } from './shared';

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
}
