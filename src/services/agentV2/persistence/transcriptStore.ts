/**
 * persistence/transcriptStore.ts — 自由工具循环逐轮 transcript 持久化（BEV-370）
 *
 * 每轮一条 assistant 记录（ordinal=0）+ 若干条 tool_result 记录（ordinal 1..n），
 * PK (research_session_id, turn_index, ordinal) 天然是重放的幂等锚点：崩溃后重放同一轮
 * 只会 upsert 覆盖同一行，不会产生重复行。只服务 v2 自由工具循环，不接入 v1 研究环。
 */

import { assertTranscriptEntry, type TranscriptEntry } from '../protocol';
import { requireAgentDb, agentDb, safeParse } from './agentDb';

interface TranscriptRow {
  payload: string;
  turn_index: number;
  ordinal: number;
}

/**
 * transcript 行损坏（JSON 解不开 / 能解开但形状不符协议）。独立错误类型是必须的：
 * loadTranscript 对「DB 不可用」降级返回 []，若行损坏也走同一条降级路径，就会把
 * 「少了几轮历史」伪装成「这个会话本来就没有历史」，恢复逻辑照着残缺前缀继续跑——
 * 重复扣预算、拼出畸形消息序列。行损坏一律 fail closed，让调用方看见真实故障。
 */
export class TranscriptCorruptionError extends Error {
  constructor(
    public readonly researchSessionId: string,
    public readonly turnIndex: number,
    public readonly ordinal: number,
    public readonly cause?: unknown,
  ) {
    super(`transcript 行损坏: session=${researchSessionId} turn=${turnIndex} ordinal=${ordinal}`);
    this.name = 'TranscriptCorruptionError';
  }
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

/**
 * 按 (turn_index, ordinal) 排序读回整段 transcript。两类失败严格分开处理：
 *  - DB 不可用 / SELECT 抛错：降级返回 []（「读不到」不等于「数据坏了」，与其余 store 一致）；
 *  - 行损坏（JSON 解不开或形状不符协议）：console.error 记 (session, turn, ordinal) 定位后
 *    抛 TranscriptCorruptionError，绝不静默丢行。
 * 所以逐行校验必须放在 SELECT 的 try 之外——放在里面会被降级 catch 吞成 []，恢复逻辑照着
 * 残缺前缀继续跑，正是这条 fail closed 要堵的洞。
 */
export async function loadTranscript(researchSessionId: string): Promise<TranscriptEntry[]> {
  const db = await agentDb();
  if (!db) return [];
  let rows: TranscriptRow[];
  try {
    rows = await db.select<TranscriptRow[]>(
      `SELECT payload, turn_index, ordinal FROM agent_research_transcript
        WHERE research_session_id = ?
        ORDER BY turn_index ASC, ordinal ASC`,
      [researchSessionId],
    );
  } catch (e) {
    console.warn('[agentV2] loadTranscript 失败:', e);
    return [];
  }
  return rows.map((row) => {
    const parsed: unknown = safeParse<unknown>(row.payload, null);
    try {
      // safeParse 的 null 兜底与「JSON 里真写了 null」在这里同义：都不是合法 entry。
      if (parsed === null) throw new Error('payload 不是合法 JSON');
      assertTranscriptEntry(parsed);
      return parsed;
    } catch (e) {
      console.error('[agentV2] transcript 行损坏', {
        researchSessionId,
        turnIndex: row.turn_index,
        ordinal: row.ordinal,
      });
      throw new TranscriptCorruptionError(researchSessionId, row.turn_index, row.ordinal, e);
    }
  });
}

/**
 * 一批会话各自的轮数（= assistant 条数，ordinal=0 的行）。给 Prompt 实验台的会话选择器用：
 * 它只要一个数字，走 loadTranscript 等于把几十份 transcript 的全文都拉进内存再丢掉。
 * 一条 GROUP BY 查完，读不到就返回空 Map，由调用方按 0 显示——列表页缺个数字不该整体失败。
 */
export async function countTranscriptTurns(researchSessionIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (researchSessionIds.length === 0) return counts;
  const db = await agentDb();
  if (!db) return counts;
  const placeholders = researchSessionIds.map(() => '?').join(',');
  try {
    const rows = await db.select<Array<{ research_session_id: string; turns: number }>>(
      `SELECT research_session_id, COUNT(*) AS turns FROM agent_research_transcript
        WHERE research_session_id IN (${placeholders}) AND ordinal = 0
        GROUP BY research_session_id`,
      researchSessionIds,
    );
    for (const row of rows) counts.set(row.research_session_id, row.turns);
  } catch (e) {
    console.warn('[agentV2] countTranscriptTurns 失败:', e);
  }
  return counts;
}
