// ── 约束类型 ─────────────────────────────────────────────────────────────────

export type BookKgNodeType     = 'entity' | 'concept' | 'event' | 'claim';
export type BookKgEdgeType     = '属于' | '支撑' | '论述' | '导致' | '对立';
export type BookKgStatus       = 'pending' | 'processing' | 'done' | 'error';
export type CrossParaPotential = 'high' | 'low';

// ── 数据接口 ──────────────────────────────────────────────────────────────────

export interface BookKgNode {
  id: string;
  bookId: string;
  name: string;
  type: BookKgNodeType;
  description: string | null;
  chapterRef: string | null;
  confidence: number;
  crossParaPotential: CrossParaPotential;
  occurrenceCount: number;
  argumentStrength: number;
  isDeleted: number;
  createdAt: number;
  updatedAt: number;
}

export interface BookKgEdge {
  id: string;
  bookId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relType: BookKgEdgeType;
  confidence: number;
  // evidence 字段：Phase 1 写入 segmentId/offset/excerpt，Phase 3 CFI 富化步骤补写 cfi
  segmentId: string | null;
  chapterHref: string | null;
  charOffsetStart: number | null;
  charOffsetEnd: number | null;
  textExcerpt: string | null;
  cfi: string | null;
  createdAt: number;
}

export interface BookKgMeta {
  bookId: string;
  status: BookKgStatus;
  phase1Done: boolean;
  phase2Done: boolean;
  totalSegments: number;
  processedSegments: number;
  layoutType: string | null;
  rootNodeId: string | null;
  layoutJson: string | null;
  errorMsg: string | null;
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}
