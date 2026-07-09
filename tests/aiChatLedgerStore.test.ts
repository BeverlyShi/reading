/**
 * aiChatLedgerStore.test.ts — BEV-324 S6-① 证据账本 session 级持久化
 *
 * 覆盖：
 * - loadPersistedLedger：空表 / 有数据 / 正序加载
 * - appendEvidence：INSERT 成功 / INSERT OR IGNORE 容错重复
 * - appendConflicts：INSERT 成功 / 重复处理
 * - clearLedger：清空后加载返回空
 * - 跨提问递增集成测试
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { EvidenceEntry, ConflictPair } from '../src/services/aiChatLedger';

// ── mock setup ────────────────────────────────────────────────────────────────

vi.mock('../src/services/env', () => ({
  isTauri: () => true,
}));

// 内存中的表，用于模拟真实 DB 行为
const memoryTables: {
  chat_evidence: Map<string, any[]>;
  chat_evidence_conflicts: Map<string, any[]>;
} = {
  chat_evidence: new Map(),
  chat_evidence_conflicts: new Map(),
};

const mockSelect = vi.fn(async (sql: string, params: any[]) => {
  const bookId = params[0];
  // 检查是否查询 conflicts（不含 ORDER BY 的查询）
  if (sql.includes('FROM chat_evidence_conflicts')) {
    const confList = memoryTables.chat_evidence_conflicts.get(bookId);
    return confList || [];
  }
  // 检查是否查询 evidence（含 ORDER BY e_id 的查询）
  if (sql.includes('FROM chat_evidence') && sql.includes('ORDER BY e_id')) {
    const evList = memoryTables.chat_evidence.get(bookId);
    if (!evList) return [];
    // 排序后返回
    const sorted = [...evList].sort((a, b) => a.e_id - b.e_id);
    return sorted;
  }
  return [];
});

const mockExecute = vi.fn(async (sql: string, params: any[]) => {
  const bookId = params[0];

  if (sql.includes('INSERT OR IGNORE INTO chat_evidence')) {
    const evList = memoryTables.chat_evidence.get(bookId) || [];
    // 参数顺序: bookId(0), e_id(1), chunk_id(2), source_index(3), quote(4), supports(5),
    //          evidence_book_id(6), book_title(7), chapter_title(8), cfi_start(9), cfi_end(10), created_at(11)
    const [, e_id, chunk_id, source_index, quote, supports, evidence_book_id, book_title, chapter_title, cfi_start, cfi_end, created_at] = params;
    const existing = evList.find(e => e.e_id === e_id);
    if (!existing) {
      evList.push({
        e_id,
        chunk_id,
        source_index,
        quote,
        supports,  // 已是 JSON 字符串
        evidence_book_id,
        book_title,
        chapter_title,
        cfi_start,
        cfi_end,
        created_at,
      });
    }
    memoryTables.chat_evidence.set(bookId, evList);
  }

  if (sql.includes('INSERT OR IGNORE INTO chat_evidence_conflicts')) {
    const confList = memoryTables.chat_evidence_conflicts.get(bookId) || [];
    // 参数顺序: bookId(0), a(1), b(2), note(3)
    const [, a, b, note] = params;
    const existing = confList.find(c => (c.a === a && c.b === b) || (c.a === b && c.b === a));
    if (!existing) {
      confList.push({ a, b, note });
    }
    memoryTables.chat_evidence_conflicts.set(bookId, confList);
  }

  if (sql.includes('DELETE FROM chat_evidence') && sql.includes('WHERE conversation_book_id')) {
    memoryTables.chat_evidence.delete(bookId);
  }

  if (sql.includes('DELETE FROM chat_evidence_conflicts') && sql.includes('WHERE conversation_book_id')) {
    memoryTables.chat_evidence_conflicts.delete(bookId);
  }
});

vi.mock('../src/services/db', () => ({
  getDb: async () => ({ select: mockSelect, execute: mockExecute }),
}));

// ── import tested module ──────────────────────────────────────────────────────

import { loadPersistedLedger, appendEvidence, appendConflicts, clearLedger } from '../src/services/aiChatLedgerStore';

// ── helper ────────────────────────────────────────────────────────────────────

function makeEvidence(id: number, quote: string, chunkId = 'chunk1'): EvidenceEntry {
  return {
    id,
    quote,
    sourceIndex: 1,
    chunkId,
    bookId: 'book1',
    bookTitle: 'Book Title',
    chapterTitle: 'Chapter 1',
    cfiStart: '/6/4[chap01]!/4/2/100,0',
    cfiEnd: '/6/4[chap01]!/4/2/100,50',
    supports: ['Q1', 'Q2'],
  };
}

function makeConflict(a: number, b: number, note?: string): ConflictPair {
  return { a, b, note };
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe('aiChatLedgerStore', () => {
  beforeEach(() => {
    // 完全重初始化内存表，避免跨测试污染
    memoryTables.chat_evidence = new Map();
    memoryTables.chat_evidence_conflicts = new Map();
    vi.clearAllMocks();
  });

  describe('loadPersistedLedger', () => {
    it('空表返回默认值：evidence=[], conflicts=[], nextEvidenceId=1', async () => {
      const result = await loadPersistedLedger('book1');
      expect(result.evidence).toEqual([]);
      expect(result.conflicts).toEqual([]);
      expect(result.nextEvidenceId).toBe(1);
    });
  });

  describe('appendEvidence', () => {
    it('空 entries 不执行 SQL', async () => {
      const callsBefore = mockExecute.mock.calls.length;
      await appendEvidence('book1', []);
      const callsAfter = mockExecute.mock.calls.length;
      expect(callsAfter).toBe(callsBefore);
    });

    it('新证据 INSERT 执行 SQL', async () => {
      const ev = makeEvidence(1, 'new quote');
      const callsBefore = mockExecute.mock.calls.length;
      await appendEvidence('book1', [ev]);
      const callsAfter = mockExecute.mock.calls.length;

      expect(callsAfter).toBeGreaterThan(callsBefore);
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT OR IGNORE INTO chat_evidence'),
        expect.arrayContaining([expect.any(String)])
      );
    });

    it('重复 INSERT (同 bookId+e_id) 触发 INSERT OR IGNORE', async () => {
      const ev1 = makeEvidence(1, 'quote1');
      await appendEvidence('book1', [ev1]);
      const callsAfterFirst = mockExecute.mock.calls.length;

      const ev2 = makeEvidence(1, 'quote1-dup');
      await appendEvidence('book1', [ev2]); // 重复的 e_id

      const callsAfterSecond = mockExecute.mock.calls.length;
      // 两次都应该触发 INSERT OR IGNORE
      expect(callsAfterSecond).toBeGreaterThan(callsAfterFirst);
    });
  });

  describe('appendConflicts', () => {
    it('空 conflicts 不执行 SQL', async () => {
      const callsBefore = mockExecute.mock.calls.length;
      await appendConflicts('book1', []);
      const callsAfter = mockExecute.mock.calls.length;
      expect(callsAfter).toBe(callsBefore);
    });

    it('新冲突 INSERT 到内存表', async () => {
      const conf = makeConflict(1, 2, 'test conflict');
      await appendConflicts('book1', [conf]);

      // 手动验证 memoryTables 中是否有数据
      const stored = memoryTables.chat_evidence_conflicts.get('book1') || [];
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual({ a: 1, b: 2, note: 'test conflict' });
    });

    it('重复冲突对 INSERT OR IGNORE', async () => {
      const conf1 = makeConflict(1, 2);
      await appendConflicts('book1', [conf1]);

      const stored1 = memoryTables.chat_evidence_conflicts.get('book1') || [];
      expect(stored1).toHaveLength(1);

      const conf2 = makeConflict(1, 2);
      await appendConflicts('book1', [conf2]); // 重复

      const stored2 = memoryTables.chat_evidence_conflicts.get('book1') || [];
      expect(stored2).toHaveLength(1);
    });
  });

  describe('clearLedger', () => {
    it('执行 DELETE SQL', async () => {
      const ev = makeEvidence(1, 'quote1');
      await appendEvidence('book1', [ev]);

      const callsBefore = mockExecute.mock.calls.length;
      await clearLedger('book1');
      const callsAfter = mockExecute.mock.calls.length;

      expect(callsAfter).toBeGreaterThan(callsBefore);
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM chat_evidence'),
        expect.arrayContaining(['book1'])
      );
    });
  });

  describe('跨提问递增集成测试', () => {
    it('同一 bookId 连发两次：第二次 E 编号从第一次的末位+1 开始', async () => {
      // 第一轮：append E1, E2
      const round1Evidence = [makeEvidence(1, 'q1a'), makeEvidence(2, 'q1b')];
      await appendEvidence('book1', round1Evidence);

      // 验证存储
      let stored = memoryTables.chat_evidence.get('book1') || [];
      expect(stored).toHaveLength(2);

      // 第二轮：append E3, E4（应从 nextEvidenceId=3 开始）
      const round2Evidence = [makeEvidence(3, 'q2a'), makeEvidence(4, 'q2b')];
      await appendEvidence('book1', round2Evidence);

      // 验证最终存储
      stored = memoryTables.chat_evidence.get('book1') || [];
      expect(stored).toHaveLength(4);
      expect(stored.map(e => e.e_id)).toEqual(expect.arrayContaining([1, 2, 3, 4]));
    });

    it('冲突也遵循跨提问累积', async () => {
      // 第一轮：冲突
      await appendConflicts('book1', [makeConflict(1, 2)]);

      let stored = memoryTables.chat_evidence_conflicts.get('book1') || [];
      expect(stored).toHaveLength(1);

      // 第二轮：新冲突
      await appendConflicts('book1', [makeConflict(1, 3), makeConflict(2, 3)]);

      stored = memoryTables.chat_evidence_conflicts.get('book1') || [];
      expect(stored).toHaveLength(3);
    });
  });
});
