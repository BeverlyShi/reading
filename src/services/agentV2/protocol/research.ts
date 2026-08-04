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

// P2-9：v1 研究环冻结产出的包装 union ResearchPhaseResult（completed/needs_clarification/
// blocked 三形状）已随遗留恢复链删除——BEV-375 起 research operation 落库结果恒为
// ResearcherLoopOutcome（research/loopTypes.ts）。ResearchOutput 本身仍是活协议
// （renderAnswer/citations 等按「任务 + findings + evidenceLedger」消费它）。
