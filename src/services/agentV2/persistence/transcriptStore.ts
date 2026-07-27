/**
 * persistence/transcriptStore.ts — 自由工具循环逐轮 transcript 持久化（BEV-370）
 *
 * 每轮一条 assistant 记录（ordinal=0）+ 若干条 tool_result 记录（ordinal 1..n），
 * PK (research_session_id, turn_index, ordinal) 天然是重放的幂等锚点：崩溃后重放同一轮
 * 只会 upsert 覆盖同一行，不会产生重复行。只服务 v2 自由工具循环，不接入 v1 研究环。
 */

import type { TranscriptEntry } from '../protocol';
import { requireAgentDb, agentDb, safeParse } from './agentDb';

interface TranscriptRow {
  payload: string;
}

/**
 * upsert 单条 transcript 记录（重放幂等）：撞 (session, turn, ordinal) 以后写为准，
 * 不新增行。researchSessionId 单独传参——entry 本身只携带轮次内定位信息，不含会话身份。
 */
export async function upsertTranscriptEntry(
  researchSessionId: string,
  entry: TranscriptEntry,
): Promise<void> {
  const db = await requireAgentDb('upsertTranscriptEntry');
  await db.execute(
    `INSERT INTO agent_research_transcript
       (research_session_id, turn_index, ordinal, kind, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(research_session_id, turn_index, ordinal) DO UPDATE SET
       kind = excluded.kind,
       payload = excluded.payload`,
    [
      researchSessionId,
      entry.turnIndex,
      entry.ordinal,
      entry.kind,
      JSON.stringify(entry),
      Date.now(),
    ],
  );
}

/** 按 (turn_index, ordinal) 排序读回整段 transcript；DB 不可用或行损坏按空/跳过降级 */
export async function loadTranscript(researchSessionId: string): Promise<TranscriptEntry[]> {
  const db = await agentDb();
  if (!db) return [];
  try {
    const rows = await db.select<TranscriptRow[]>(
      `SELECT payload FROM agent_research_transcript
        WHERE research_session_id = ?
        ORDER BY turn_index ASC, ordinal ASC`,
      [researchSessionId],
    );
    return rows
      .map(r => safeParse<TranscriptEntry | null>(r.payload, null))
      .filter((e): e is TranscriptEntry => e !== null);
  } catch (e) {
    console.warn('[agentV2] loadTranscript 失败:', e);
    return [];
  }
}
