/**
 * importedBooksPersistence.test.ts — 导入书卡片随消息落库（v73）
 *
 * 用 node:sqlite 驱动**生产迁移 + 生产 SQL**（saveMessage / loadHistory 原样调用），而不是
 * 在测试里重抄一遍 INSERT：这里要钉的恰恰是那条 upsert 的语义，抄一份就等于测试自己写了
 * 一套规则，生产改了也照样绿。
 *
 * 钉三件事：
 *  1. 卡片存得下、读得回（刷新不再丢）；
 *  2. 重答（同 id 覆盖）**不抹掉**已经发生的导入——书此刻真的在书架里；
 *  3. 存量行（v73 之前写的）读回来一切照常。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

import { MIGRATIONS, migrate } from '../db';

const sqlite = new DatabaseSync(':memory:');
const fakeDb = {
  async execute(sql: string, params?: unknown[]) {
    if (params && params.length) {
      const r = sqlite.prepare(sql).run(...(params as never[]));
      return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
    }
    sqlite.exec(sql);
    return { rowsAffected: 0, lastInsertId: 0 };
  },
  async select<T>(sql: string, params: unknown[] = []): Promise<T> {
    return sqlite.prepare(sql).all(...(params as never[])) as T;
  },
};

vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/db', async importOriginal => {
  const actual = await importOriginal<typeof import('../db')>();
  return { ...actual, getDb: async () => fakeDb };
});
// 清账本是删对话才走的路，这里不关心
vi.mock('@/services/aiChatLedgerStore', () => ({ clearLedger: async () => {} }));

const CONV = 'global:main';
const CARD = { bookId: 'b9', title: '深度工作', format: 'book' as const, status: 'imported' as const };

beforeEach(async () => {
  await migrate(fakeDb as unknown as Parameters<typeof migrate>[0]);
  sqlite.exec(`DELETE FROM ai_conversations WHERE conversation_id = '${CONV}'`);
});

describe('导入书卡片的持久化', () => {
  it('迁移到最新版后 ai_conversations 有 imported_books 列', async () => {
    const cols = sqlite.prepare('PRAGMA table_info(ai_conversations)').all() as { name: string }[];
    expect(cols.map(c => c.name)).toContain('imported_books');
    expect(MIGRATIONS[MIGRATIONS.length - 1].version).toBeGreaterThanOrEqual(73);
  });

  it('卡片存得下也读得回——刷新一次不再变成无头账', async () => {
    const { saveMessage, loadHistory } = await import('../aiChatStore');
    await saveMessage(CONV, 'assistant', '已导入', 'a1', undefined, undefined, [CARD]);
    const history = await loadHistory(CONV);
    expect(history[0].importedBooks).toEqual([CARD]);
  });

  it('重答覆盖答案，但不抹掉已经发生的导入', async () => {
    const { saveMessage, loadHistory } = await import('../aiChatStore');
    await saveMessage(CONV, 'assistant', '第一次回答', 'a1', undefined, undefined, [CARD]);
    // 重答那一路不带卡片（它重跑的是答案，不是写操作）
    await saveMessage(CONV, 'assistant', '重新生成的回答', 'a1');
    const history = await loadHistory(CONV);
    expect(history[0].content).toBe('重新生成的回答');
    expect(history[0].importedBooks).toEqual([CARD]);
  });

  it('没有导入的消息读回来是 undefined，不是空数组', async () => {
    const { saveMessage, loadHistory } = await import('../aiChatStore');
    await saveMessage(CONV, 'user', '普通问题', 'u1');
    const history = await loadHistory(CONV);
    expect(history[0].importedBooks).toBeUndefined();
  });

  it('坏 JSON 不影响历史加载（同 citations 的宽松口径）', async () => {
    const { loadHistory } = await import('../aiChatStore');
    sqlite.prepare(
      `INSERT INTO ai_conversations (id, conversation_id, role, content, imported_books, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('bad1', CONV, 'assistant', '回答', '{不是 JSON', Date.now());
    const history = await loadHistory(CONV);
    expect(history[0].importedBooks).toBeUndefined();
  });
});
