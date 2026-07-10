/**
 * aiChatLedger.ts — BEV-322 S5-② 证据账本核心模块
 *
 * 研究环双调用节奏：
 * 1. 研究调用（search_books）—— 模型决策是否需检索
 * 2. 登记调用（update_research_state）—— 模型提交内容（支撑证据的段号/逐字 quote/支撑 Q id），
 *    代码负责 E 编号分配、逐字校验、去重、状态一致性。
 *
 * 核心责任：
 * - 维护账本：问题清单、证据列表（E 编号递增）、冲突关系
 * - 校验工具提交：逐字 quote、段落编号、状态一致性
 * - 派生充分性判定（软/硬终止）和各环节渲染块
 */

import type { CitationCandidate } from './aiChatService';

// 重导出 CitationCandidate 和处理函数
export type { CitationCandidate };
export { applyRegisterSubmission, deriveSufficiency } from './aiChatLedgerOps';

// ── 类型定义 ────────────────────────────────────────────────────────────────

export interface SubQuestion {
  id: string;                    // 'Q1'..'Q4'
  text: string;
  status: 'open' | 'supported' | 'partial' | 'no_coverage';
  missing?: string;              // partial 时缺什么（模型自报）
}

export interface EvidenceEntry {
  id: number;                    // E 编号，代码分配全局递增（1 起）
  quote: string;                 // 逐字原文片段（已通过 includes 校验）
  sourceIndex: number;           // 出处段落编号（对应 ToolRunState.sources 的 index）
  chunkId: string;
  bookId?: string;
  bookTitle?: string;
  chapterTitle?: string;
  cfiStart: string;
  cfiEnd: string;
  supports: string[];            // 支撑哪些 Q id
}

export interface ConflictPair {
  a: number;                     // E id
  b: number;                     // E id
  note?: string;
}

export interface LedgerState {
  questions: SubQuestion[];
  evidence: EvidenceEntry[];
  conflicts: ConflictPair[];
  nextEvidenceId: number;        // 下一个待分配 E 编号（从 1 起）
  rejectedCount: number;         // quote 校验不过被丢弃的累计条数
}

export function newLedger(): LedgerState {
  return {
    questions: [],
    evidence: [],
    conflicts: [],
    nextEvidenceId: 1,
    rejectedCount: 0,
  };
}

// 工具定义已搬至 aiChatLedgerOps.ts，此处保留 re-export 供 import 方便
export { defineRegisterTool } from './aiChatLedgerOps';

// ── 提交解析 ────────────────────────────────────────────────────────────────

export interface RegisterSubmission {
  newEvidence: Array<{ source_para: number; quote: string; supports: string[] }>;
  questions: SubQuestion[];
  conflicts: ConflictPair[];
}

/**
 * 容错解析 tool call arguments JSON；解析失败返回 null
 */
export function parseRegisterSubmission(argsJson: string): RegisterSubmission | null {
  try {
    const raw = JSON.parse(argsJson);
    if (!raw || typeof raw !== 'object') return null;

    const newEvidence = Array.isArray(raw.new_evidence) ? raw.new_evidence : [];
    const questions = Array.isArray(raw.questions) ? raw.questions : [];
    const conflicts = Array.isArray(raw.conflicts) ? raw.conflicts : [];

    return {
      newEvidence,
      questions,
      conflicts,
    };
  } catch {
    return null;
  }
}

// ── 提交落账 ────────────────────────────────────────────────────────────────

export interface ApplyResult {
  accepted: EvidenceEntry[];
  duplicates: EvidenceEntry[];
  rejected: Array<{ quote: string; reason: string }>;
  demoted: string[];              // 降级的 Q id 列表
}

// 充分性类型定义
export type Sufficiency = { level: 'sufficient' | 'partial' | 'none'; gaps: string[] };
