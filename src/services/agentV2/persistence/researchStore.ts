/**
 * persistence/researchStore.ts — 研究会话 / 研究状态 / Evidence Ledger 持久化（BEV-362）
 *
 * 每次研究独立 researchSessionId，Q ID 不跨研究复用。ResearchState 是研究过程唯一事实来源；
 * Evidence 是研究已接受并登记的证据（权威，代码验真）。这些表的写入方是研究环（BEV-363），
 * 本 store 只提供持久化能力，不含研究推理逻辑。删会话时经 FK CASCADE 随之清空。
 */

import type {
  Evidence,
  ResearchAttempt,
  ResearchQuestionState,
  ResearchQuestionStatus,
  ResearchState,
} from '../protocol';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';
import { agentDb, requireAgentDb, safeParse } from './agentDb';

// ── 研究会话 ──

export interface ResearchSessionInit {
  researchSessionId: string;
  taskId: string;
  conversationId: string;
}

export async function createResearchSession(init: ResearchSessionInit): Promise<void> {
  const db = await requireAgentDb('createResearchSession');
  const now = Date.now();
  await db.execute(
    `INSERT INTO agent_research_sessions
       (research_session_id, task_id, conversation_id, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, ?)
     ON CONFLICT(research_session_id) DO NOTHING`,
    [init.researchSessionId, init.taskId, init.conversationId, now, now],
  );
}

export async function setResearchSessionStatus(
  researchSessionId: string,
  status: ResearchState['status'],
): Promise<void> {
  const db = await requireAgentDb('setResearchSessionStatus');
  await db.execute(
    'UPDATE agent_research_sessions SET status = ?, updated_at = ? WHERE research_session_id = ?',
    [status, Date.now(), researchSessionId],
  );
}

// ── 研究状态（per-question）──

interface ResearchStateRow {
  question_id: string;
  status: ResearchQuestionStatus;
  attempt_history: string;
  normalized_result: string | null;
  evidence_ids: string;
}

/** upsert 单个问题的研究状态 */
export async function upsertQuestionState(
  researchSessionId: string,
  q: ResearchQuestionState,
  normalizedResult?: unknown,
): Promise<void> {
  const db = await requireAgentDb('upsertQuestionState');
  await db.execute(
    `INSERT INTO agent_research_state
       (research_session_id, question_id, status, attempt_history, normalized_result, evidence_ids, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(research_session_id, question_id) DO UPDATE SET
       status = excluded.status,
       attempt_history = excluded.attempt_history,
       normalized_result = excluded.normalized_result,
       evidence_ids = excluded.evidence_ids,
       updated_at = excluded.updated_at`,
    [
      researchSessionId,
      q.questionId,
      q.status,
      JSON.stringify(q.attemptHistory),
      normalizedResult === undefined ? null : JSON.stringify(normalizedResult),
      JSON.stringify(q.evidenceIds),
      Date.now(),
    ],
  );
}

/** 读回整个研究会话的过程态 */
export async function loadResearchState(
  researchSessionId: string,
): Promise<ResearchState | null> {
  const db = await agentDb();
  if (!db) return null;
  try {
    const sessionRows = await db.select<Array<{ status: ResearchState['status'] }>>(
      'SELECT status FROM agent_research_sessions WHERE research_session_id = ?',
      [researchSessionId],
    );
    if (!sessionRows[0]) return null;
    const rows = await db.select<ResearchStateRow[]>(
      `SELECT question_id, status, attempt_history, normalized_result, evidence_ids
         FROM agent_research_state WHERE research_session_id = ?`,
      [researchSessionId],
    );
    const questions: ResearchQuestionState[] = rows.map(r => ({
      questionId: r.question_id,
      status: r.status,
      attemptHistory: safeParse<ResearchAttempt[]>(r.attempt_history, []),
      evidenceIds: safeParse<string[]>(r.evidence_ids, []),
    }));
    return {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      researchSessionId,
      status: sessionRows[0].status,
      questions,
    };
  } catch (e) {
    console.warn('[agentV2] loadResearchState 失败:', e);
    return null;
  }
}

/**
 * 读回每个问题的 normalized_result（BEV-363）。loadResearchState 只还原「进展」，
 * 而重启续跑还需要「问题本身长什么样、上一轮搜回了什么」——那些都存在这一列里。
 */
export async function loadNormalizedResults(
  researchSessionId: string,
): Promise<Map<string, unknown>> {
  const db = await agentDb();
  const payloads = new Map<string, unknown>();
  if (!db) return payloads;
  try {
    const rows = await db.select<Array<{ question_id: string; normalized_result: string | null }>>(
      'SELECT question_id, normalized_result FROM agent_research_state WHERE research_session_id = ?',
      [researchSessionId],
    );
    for (const row of rows) {
      if (row.normalized_result === null) continue;
      const parsed = safeParse<unknown>(row.normalized_result, null);
      if (parsed !== null) payloads.set(row.question_id, parsed);
    }
  } catch (e) {
    console.warn('[agentV2] loadNormalizedResults 失败:', e);
  }
  return payloads;
}

// ── Evidence Ledger ──

export async function registerEvidence(
  researchSessionId: string,
  conversationId: string,
  evidence: Evidence,
): Promise<void> {
  const db = await requireAgentDb('registerEvidence');
  await db.execute(
    `INSERT INTO agent_evidence
       (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [
      evidence.id,
      researchSessionId,
      conversationId,
      evidence.questionId,
      evidence.sourceType,
      evidence.relation,
      JSON.stringify(evidence),
      Date.now(),
    ],
  );
}

/** 取本次研究已登记的证据；可选按 questionId 过滤（Supervisor 每轮只加载相关证据） */
export async function loadEvidence(
  researchSessionId: string,
  questionId?: string,
): Promise<Evidence[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = questionId
      ? await db.select<Array<{ payload: string }>>(
          'SELECT payload FROM agent_evidence WHERE research_session_id = ? AND question_id = ?',
          [researchSessionId, questionId],
        )
      : await db.select<Array<{ payload: string }>>(
          'SELECT payload FROM agent_evidence WHERE research_session_id = ?',
          [researchSessionId],
        );
    return rows
      .map(r => safeParse<Evidence | null>(r.payload, null))
      .filter((e): e is Evidence => e !== null);
  } catch (e) {
    console.warn('[agentV2] loadEvidence 失败:', e);
    return [];
  }
}
