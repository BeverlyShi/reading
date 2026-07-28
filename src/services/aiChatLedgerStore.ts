/**
 * aiChatLedgerStore.ts — BEV-324 S6-① 证据账本 session 级持久化
 *
 * 书架内的所有对话作为一个「会话」，证据账本（evidence、conflicts、nextEvidenceId）
 * session 级跨提问累积持久化。子问题清单 questions per-query 重建，不入库。
 *
 * session 边界：ai_conversations 以会话键 conversationKey 为 key（= conversation_id）。
 * BEV-368：键从 book_id 换成 conversationKeyFor() 派生的会话键（book:xxx / project:xxx）。
 * App 重启后从 DB 恢复账本，旧 E 编号可继续引用与复用。clearConversation(conversationKey)
 * 会同时清空对话历史与账本。
 *
 * 容错哲学：持久化失败时 console.warn 降级，不阻断当轮研究逻辑。
 */

import { getDb } from './db';
import { isTauri } from './env';
import type { EvidenceEntry, ConflictPair } from './aiChatLedger';

/**
 * 加载某会话的持久账本（evidence 按 e_id 升序、conflicts、nextEvidenceId = max(e_id)+1）
 * 表不存在 / DB 错 / 空表均降级返回默认值（不 throw）。
 */
export async function loadPersistedLedger(
  conversationKey: string,
): Promise<{ evidence: EvidenceEntry[]; conflicts: ConflictPair[]; nextEvidenceId: number }> {
  if (!isTauri()) {
    return { evidence: [], conflicts: [], nextEvidenceId: 1 };
  }

  try {
    const db = await getDb();

    // 加载证据列表（按 e_id 升序）
    const evidenceRows = await db.select<
      Array<{
        e_id: number;
        chunk_id: string;
        source_index: number;
        quote: string;
        supports: string;
        evidence_book_id: string | null;
        book_title: string | null;
        chapter_title: string | null;
        cfi_start: string;
        cfi_end: string;
      }>
    >(
      `SELECT e_id, chunk_id, source_index, quote, supports, evidence_book_id,
              book_title, chapter_title, cfi_start, cfi_end
         FROM chat_evidence
        WHERE conversation_id = ?
        ORDER BY e_id ASC`,
      [conversationKey],
    );

    const evidence: EvidenceEntry[] = evidenceRows.map((r: any) => ({
      id: r.e_id,
      quote: r.quote,
      // BEV-329：chat_evidence 表无 source 列（W 证据不持久化，见 appendEvidence），
      // 库里恢复的必为书内证据。切勿在 SQL 里引用 source 列——SQLite 会整条查询报错、账本清空。
      source: 'book' as const,
      sourceIndex: r.source_index,
      chunkId: r.chunk_id,
      bookId: r.evidence_book_id || undefined,
      bookTitle: r.book_title || undefined,
      chapterTitle: r.chapter_title || undefined,
      cfiStart: r.cfi_start,
      cfiEnd: r.cfi_end,
      supports: JSON.parse(r.supports),
    }));

    // 加载冲突关系
    const conflictRows = await db.select<Array<{ a: number; b: number; note: string | null }>>(
      `SELECT a, b, note FROM chat_evidence_conflicts WHERE conversation_id = ?`,
      [conversationKey],
    );

    const conflicts: ConflictPair[] = conflictRows.map(r => ({
      a: r.a,
      b: r.b,
      note: r.note || undefined,
    }));

    // nextEvidenceId = max(e_id)+1，空表则 1
    const nextEvidenceId = evidence.length > 0 ? Math.max(...evidence.map(e => e.id)) + 1 : 1;

    return { evidence, conflicts, nextEvidenceId };
  } catch (e) {
    console.warn('[aiChatLedger] 加载持久账本失败:', e);
    return { evidence: [], conflicts: [], nextEvidenceId: 1 };
  }
}

/**
 * 追加持久化本轮新接受的证据（INSERT OR IGNORE 容错重复）
 */
export async function appendEvidence(conversationKey: string, entries: EvidenceEntry[]): Promise<void> {
  if (!isTauri()) return;

  // BEV-329：W 证据不落库——「账本即缓存」当轮有效即可；且 W 与 E 编号独立，
  // 落进 (conversation_id, e_id) 主键会与同号 E 撞键被 OR IGNORE 静默吞掉。
  // 将来若需跨会话恢复 W，须新增迁移（独立表或复合主键）而不是往本表塞。
  entries = entries.filter(e => e.source !== 'web');
  if (entries.length === 0) return;

  try {
    const db = await getDb();

    for (const entry of entries) {
      await db.execute(
        `INSERT OR IGNORE INTO chat_evidence
           (conversation_id, e_id, chunk_id, source_index, quote, supports,
            evidence_book_id, book_title, chapter_title, cfi_start, cfi_end, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          conversationKey,
          entry.id,
          entry.chunkId,
          entry.sourceIndex,
          entry.quote,
          JSON.stringify(entry.supports),
          entry.bookId || null,
          entry.bookTitle || null,
          entry.chapterTitle || null,
          entry.cfiStart,
          entry.cfiEnd,
          Date.now(),
        ],
      );
    }
  } catch (e) {
    console.warn('[aiChatLedger] 追加证据失败:', e);
  }
}

/**
 * 追加持久化新的冲突关系（INSERT OR IGNORE 容错重复）
 */
export async function appendConflicts(conversationKey: string, conflicts: ConflictPair[]): Promise<void> {
  if (!isTauri()) return;

  if (conflicts.length === 0) return;

  try {
    const db = await getDb();

    for (const conflict of conflicts) {
      await db.execute(
        `INSERT OR IGNORE INTO chat_evidence_conflicts
           (conversation_id, a, b, note)
         VALUES (?, ?, ?, ?)`,
        [conversationKey, conflict.a, conflict.b, conflict.note || null],
      );
    }
  } catch (e) {
    console.warn('[aiChatLedger] 追加冲突关系失败:', e);
  }
}

/**
 * 清空该会话账本（与 clearConversation 同生命周期）
 */
export async function clearLedger(conversationKey: string): Promise<void> {
  if (!isTauri()) return;

  try {
    const db = await getDb();
    await db.execute('DELETE FROM chat_evidence WHERE conversation_id = ?', [conversationKey]);
    await db.execute('DELETE FROM chat_evidence_conflicts WHERE conversation_id = ?', [conversationKey]);
  } catch (e) {
    console.warn('[aiChatLedger] 清空账本失败:', e);
  }
}
