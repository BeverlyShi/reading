/**
 * outlineChangePersistence.test.ts — 大纲变更结果卡随消息落库（v79）
 *
 * 同 importedBooksPersistence 的做法：node:sqlite 驱动**生产迁移 + 生产 SQL**，不在测试里
 * 重抄 INSERT。这里钉的是卡片的存活——它挂着「撤销本次 / 全部应用 / 保留原状」三个入口，
 * 丢一次就意味着一份待确认方案在对话里再也找不回来。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

import { MIGRATIONS, migrate } from '../db';
import type { OutlineChangeCard } from '../agentV2/protocol';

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
vi.mock('@/services/aiChatLedgerStore', () => ({ clearLedger: async () => {} }));

const CONV = 'global:main';
const CARD: OutlineChangeCard = {
  planId: 'plan_x',
  topicId: 't1',
  status: 'awaiting_confirm',
  groups: [{ label: '移动节点', count: 1 }],
  items: [{
    seq: 0, label: '移动节点', risk: 'high', target: '一条观点', reason: '归到策略章',
    fromPosition: '02 · 损伤', toPosition: '03 · 策略',
  }],
};

beforeEach(async () => {
  await migrate(fakeDb as unknown as Parameters<typeof migrate>[0]);
  sqlite.exec(`DELETE FROM ai_conversations WHERE conversation_id = '${CONV}'`);
});

describe('大纲变更结果卡的持久化', () => {
  it('迁移到最新版后 ai_conversations 有 outline_change 列', async () => {
    const cols = sqlite.prepare('PRAGMA table_info(ai_conversations)').all() as { name: string }[];
    expect(cols.map(c => c.name)).toContain('outline_change');
    expect(MIGRATIONS[MIGRATIONS.length - 1].version).toBeGreaterThanOrEqual(79);
  });

  it('卡片存得下也读得回——刷新一次仍找得到确认入口', async () => {
    const { saveMessage, loadHistory } = await import('../aiChatStore');
    await saveMessage(CONV, 'assistant', '已提交变更', 'a1', undefined, undefined, undefined, CARD);
    const history = await loadHistory(CONV);
    expect(history[0].outlineChange).toEqual(CARD);
  });

  it('重答覆盖答案，但不抹掉已经发生的大纲变更', async () => {
    const { saveMessage, loadHistory } = await import('../aiChatStore');
    await saveMessage(CONV, 'assistant', '第一次回答', 'a1', undefined, undefined, undefined, CARD);
    await saveMessage(CONV, 'assistant', '重新生成的回答', 'a1');
    const history = await loadHistory(CONV);
    expect(history[0].content).toBe('重新生成的回答');
    expect(history[0].outlineChange).toEqual(CARD);
  });

  it('没有变更的消息读回来是 undefined', async () => {
    const { saveMessage, loadHistory } = await import('../aiChatStore');
    await saveMessage(CONV, 'user', '普通问题', 'u1');
    const history = await loadHistory(CONV);
    expect(history[0].outlineChange).toBeUndefined();
  });

  it('坏 JSON 不影响历史加载（同 citations / imported_books 的宽松口径）', async () => {
    const { loadHistory } = await import('../aiChatStore');
    sqlite.prepare(
      `INSERT INTO ai_conversations (id, conversation_id, role, content, outline_change, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('bad1', CONV, 'assistant', '回答', '{不是 JSON', Date.now());
    const history = await loadHistory(CONV);
    expect(history[0].outlineChange).toBeUndefined();
  });
});
