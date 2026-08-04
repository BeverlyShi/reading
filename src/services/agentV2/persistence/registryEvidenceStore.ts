/**
 * persistence/registryEvidenceStore.ts — 引用即晋升的 Evidence 落点（BEV-373）
 *
 * v2 版 agent_evidence 写入：question_id/relation 留空（v53 已放宽可空），candidate_ref
 * 是幂等落点。evidenceId 本身是 candidateRef 的确定性哈希（`ev2_` + fnv1a），所以「同
 * candidateRef 重复晋升」与「同 id 重复插入」是同一件事——单一 ON CONFLICT(id) 分支
 * （BEV-378 后是 DO UPDATE，见 insertEvidenceV2 注释）即可幂等，不需要再处理 candidate_ref
 * 冲突（v53 的部分唯一索引 idx_agent_evidence_candidate 只是兜底，防御万一 id 派生逻辑
 * 今后改动导致的不一致）。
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

/**
 * 幂等写入：id 撞车（= 同一 candidateRef 重复晋升）时**覆盖 payload**。
 *
 * 无返回值：ON CONFLICT DO UPDATE 之下 rowsAffected 恒 > 0，「是否新插入」这个语义从
 * DO NOTHING 时代起就已经失真（且从来没有调用方读它）。与其留一个恒 true 的布尔骗人，
 * 不如把签名收成 void——需要区分新旧的调用方应当查 evidenceByCandidateRef。
 *
 * BEV-378 P0 把 DO NOTHING 改为 DO UPDATE：payload.quote 从此是「模型声明并经验真的逐字引文」
 * 而不再恒等于 candidate.snippet，同一候选在 repair 前后可能对应不同的引文与句级定位。
 * 沿用 DO NOTHING 会把首轮的旧引文永久钉死，最终答案按新引文重写、用户点开却跳到旧那几句
 * ——正是引用验真要消灭的「答案说的和引用给的不是同一段」。
 *
 * 覆盖是安全的：payload 全部字段都由代码从 candidate 真值 + 已验真引文现算，不含任何跨轮
 * 累积状态，重算结果只会更贴近当前这份终稿。created_at 不动，保留首次晋升时间。
 */
export async function insertEvidenceV2(input: InsertEvidenceV2Input): Promise<void> {
  const db = await requireAgentDb('insertEvidenceV2');
  await db.execute(
    `INSERT INTO agent_evidence
       (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at, candidate_ref)
     VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`,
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
}

/**
 * B2-a：candidate_ref 由 32 位 FNV 哈希派生，跨会话碰撞概率非零——加 research_session_id
 * 谓词，防止本会话读到他会话晋升出的 Evidence（会让引用指向完全无关的出处）。
 */
export async function evidenceByCandidateRef(
  researchSessionId: string,
  candidateRef: string,
): Promise<EvidenceV2Record | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const rows = await db.select<EvidenceRow[]>(
      `SELECT id, research_session_id, conversation_id, source_type, candidate_ref, payload
         FROM agent_evidence WHERE candidate_ref = ? AND research_session_id = ?`,
      [candidateRef, researchSessionId],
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
