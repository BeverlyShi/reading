import type {
  AgentBlocked,
  AgentSchemaVersion,
  AnswerRequirement,
  ScopeTarget,
  SourceConstraint,
} from './shared';

export interface BookEvidence {
  id: string;
  questionId: string;
  sourceType: 'book';
  claim: string;
  relation: 'supports' | 'contradicts';
  bookRef: string;
  bookTitle: string;
  chapterTitle?: string;
  quote: string;
  locator: { cfiStart: string; cfiEnd?: string };
}

export interface WebEvidence {
  id: string;
  questionId: string;
  sourceType: 'web';
  claim: string;
  relation: 'supports' | 'contradicts';
  url: string;
  title: string;
  publisher?: string;
  publishedAt?: string;
  accessedAt: string;
  excerpt?: string;
}

export type Evidence = BookEvidence | WebEvidence;

export interface ResearchOutput {
  schemaVersion: AgentSchemaVersion;
  task: {
    resolvedQuestion: string;
    resolvedScope: ScopeTarget[];
    sourceConstraint: SourceConstraint;
    answerRequirements: AnswerRequirement[];
  };
  findings: Array<{
    questionId: string;
    researchQuestion: string;
    status: 'supported' | 'contradicted' | 'inconclusive';
    conclusion: string;
    evidenceIds: string[];
  }>;
  evidenceLedger: Evidence[];
  coverage: {
    status: 'complete' | 'partial';
    unresolvedQuestionIds: string[];
    gaps: string[];
    conflicts: Array<{ description: string; evidenceIds: string[] }>;
    limitations: string[];
  };
}

export type ResearchBlockedReason = AgentBlocked['reasonCode'];

export type ResearchPhaseResult =
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'completed';
      output: ResearchOutput;
    }
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'needs_clarification';
      clarificationQuestion: string;
      stateRef: string;
    }
  | {
      schemaVersion: AgentSchemaVersion;
      kind: 'blocked';
      reasonCode: ResearchBlockedReason;
      message: string;
      retryable: boolean;
    };
