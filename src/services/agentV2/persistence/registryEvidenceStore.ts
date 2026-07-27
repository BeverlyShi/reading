/**
 * persistence/registryEvidenceStore.ts — 引用即晋升的 Evidence 落点（BEV-373）
 *
 * v2 版 agent_evidence 写入：question_id/relation 留空（v53 已放宽可空），candidate_ref
 * 是幂等落点。evidenceId 本身是 candidateRef 的确定性哈希（`ev2_` + fnv1a），所以「同
 * candidateRef 重复晋升」与「同 id 重复插入」是同一件事——单纯 ON CONFLICT(id) DO NOTHING
 * 即可幂等，不需要再处理 candidate_ref 冲突（v53 的部分唯一索引 idx_agent_evidence_candidate
 * 只是兜底，防御万一 id 派生逻辑今后改动导致的不一致）。
 *
 * v1 研究环的 researchStore.ts（question_id/relation 必填的旧写入路径）已随 BEV-368
 * review 一并删除（无消费者）；agent_evidence 表本身保留，字段可空性差异沿用 v53 迁移。
 */

import type { EvidenceV2Payload, EvidenceV2Record } from '../protocol';
import { agentDb, requireAgentDb, safeParse } from './agentDb';

interface EvidenceRow {
  id: string;
  research_session_id: string | null;
  conversation_id: string | null;
  source_type: 'book' | 'web';
  candidate_ref: string | null;
  payload: string;
}

function rowToEvidence(row: EvidenceRow): EvidenceV2Record | null {
  if (!row.research_session_id || !row.conversation_id || !row.candidate_ref) return null;
  return {
    id: row.id,
    researchSessionId: row.research_session_id,
    conversationId: row.conversation_id,
    sourceType: row.source_type,
    candidateRef: row.candidate_ref,
    payload: safeParse<EvidenceV2Payload>(row.payload, { quote: '', sourceFacts: {}, aliasOrdinal: 0 }),
  };
}

export interface InsertEvidenceV2Input {
  id: string;
  researchSessionId: string;
  conversationId: string;
  sourceType: 'book' | 'web';
  candidateRef: string;
  payload: EvidenceV2Payload;
}

/** 幂等写入：id 撞车（= 同一 candidateRef 重复晋升）直接 no-op，返回是否为本次新插入 */
export async function insertEvidenceV2(input: InsertEvidenceV2Input): Promise<boolean> {
  const db = await requireAgentDb('insertEvidenceV2');
  const result = await db.execute(
    `INSERT INTO agent_evidence
       (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at, candidate_ref)
     VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [
      input.id,
      input.researchSessionId,
      input.conversationId,
      input.sourceType,
      JSON.stringify(input.payload),
      Date.now(),
      input.candidateRef,
    ],
  );
  return result.rowsAffected > 0;
}

export async function evidenceByCandidateRef(candidateRef: string): Promise<EvidenceV2Record | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<EvidenceRow[]>(
      `SELECT id, research_session_id, conversation_id, source_type, candidate_ref, payload
         FROM agent_evidence WHERE candidate_ref = ?`,
      [candidateRef],
    );
    return rows[0] ? rowToEvidence(rows[0]) : null;
  } catch (e) {
    console.warn('[agentV2] evidenceByCandidateRef 失败:', e);
    return null;
  }
}

/** 定点查询：一个研究会话内已晋升的全部 Evidence（BEV-376 的 Answer Gate 会用到） */
export async function evidenceForSession(researchSessionId: string): Promise<EvidenceV2Record[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<EvidenceRow[]>(
      `SELECT id, research_session_id, conversation_id, source_type, candidate_ref, payload
         FROM agent_evidence WHERE research_session_id = ? AND candidate_ref IS NOT NULL`,
      [researchSessionId],
    );
    return rows.map(rowToEvidence).filter((r): r is EvidenceV2Record => r !== null);
  } catch (e) {
    console.warn('[agentV2] evidenceForSession 失败:', e);
    return [];
  }
}
