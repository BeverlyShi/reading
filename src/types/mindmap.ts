export type NodeType    = 'core_claim' | 'argument' | 'evidence' | 'action';
export type NodeSource  = 'ai' | 'user';
export type BookType    = 'knowledge' | 'narrative';
export type BatchStatus = 'pending' | 'processing' | 'done' | 'failed';

export interface MindmapNode {
  id: string;
  bookId: string;
  parentId: string | null;
  label: string;
  detail: string | null;
  sourceQuote: string | null;
  cfiHint: string | null;
  nodeType: NodeType;
  nodeSource: NodeSource;
  chapterRef: string | null;
  isLocked: boolean;
  isDeleted: boolean;
  sortOrder: number;
  positionX: number | null;
  positionY: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MindmapMeta {
  bookId: string;
  bookType: BookType | null;
  rootLocked: boolean;
  lastGeneratedAt: number | null;
  generatedChapters: string[];
  updateIntervalPages: number;
}

export interface PendingBatch {
  id: string;
  bookId: string;
  chapterHref: string;
  textContent: string;
  cfiStart: string | null;
  cfiEnd: string | null;
  status: BatchStatus;
  retryCount: number;
  errorMsg: string | null;
  createdAt: number;
  updatedAt: number;
}

// ── AI response shapes ─────────────────────────────────────────────────────

export interface AiFirstGenResult {
  book_type: BookType;
  core_claim_suggestion: string;
  arguments: AiArgument[];
}

export interface AiIncrementalResult {
  update_root: string | null;
  append_evidence: AiAppendEvidence[];
  new_arguments: AiArgument[];
}

export interface AiArgument {
  label: string;
  detail: string;
  evidence: AiEvidence[];
  action?: string;
}

export interface AiEvidence {
  label: string;
  detail: string;
  source_quote: string | null;
}

export interface AiAppendEvidence {
  parent_node_id: string;
  label: string;
  detail: string;
  source_quote: string | null;
}
