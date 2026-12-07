/**
 * topicOrganize.test.ts — 主题组织 + AI 硬约束验收（BEV-159 / C）
 *
 * 用 node:sqlite（真实 SQLite + 真实迁移链）驱动生产代码，覆盖：
 *   - v22 迁移冻结保护（AC5）：存量主题全部标 'user'、已归类存量书全部钉住；
 *     新库默认 'ai'；迁移幂等。
 *   - 主题组织（AC4）：createTopic/renameTopic 置 source='user'（同名拒绝）；
 *     moveBookToTopic 置 topic_source='user'（钉住）。
 *   - AI 写路径硬约束（AC4）：钉住的书 AI 不挪（保留手动归类、不长新主题）；
 *     未归类书正常聚类且标 'ai'；命中已有主题只复用、绝不改名。
 */

import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

vi.mock('../env', () => ({ isDesktop: () => true }));
// bookService 顶层 import parsers/fileService（epubjs/pdfjs/插件），测试不触达，挡掉避免加载
vi.mock('../parsers', () => ({ getParser: () => { throw new Error('not used in test'); } }));
vi.mock('../fileService', () => ({ getFileName: (p: string) => p.split('/').pop() ?? p }));
vi.mock('../translationService', () => ({ getApiKey: async () => 'test-key' }));
// 模型网关（测试里跑进程内）经 apiKeyStore 读 Key
vi.mock('../apiKeyStore', () => ({ getKeychainKey: async () => 'test-key', saveKeychainKey: async () => {} }));

// DeepSeek mock：每次调用返回 nextAiTopic 指定的主题（BEV-189 新三字段格式；null = 无法识别）
let nextAiTopic: string | null = '新主题X';
vi.mock('../httpClient', () => ({
  appFetch: async () => ({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({
        summary: '测试摘要', topic: nextAiTopic, isNew: true,
      }) } }],
    }),
  }),
}));

// 平台层：数据库换成内存库；BEV-298 P1：moveBookToTopic 已搬入主进程单事务命令，invoke 路由到
// SQL 语义镜像（moveBookRustMock），继续驱动内存库的真实数据变化
vi.mock('@/platform', async importOriginal => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return {
    ...(await importOriginal<typeof import('@/platform')>()),
    openDatabase: () => FakeDb.load(),
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'move_book_to_topic') {
        const { simulateMoveBookToTopic } = await import('./moveBookRustMock');
        return simulateMoveBookToTopic((args as { input: import('./moveBookRustMock').MoveBookInput }).input);
      }
      return undefined;
    },
  };
});

import { getDb } from '../db';
import { getAllTopics, createTopic, renameTopic, moveBookToTopic } from '../bookService';
import { enqueueLightweightAi } from '../lightweightAiService';

type Db = Awaited<ReturnType<typeof getDb>>;

async function seedTopic(db: Db, id: string, name: string, source: 'ai' | 'user') {
  await db.execute(
    'INSERT INTO topics (id, name, source, created_at, updated_at) VALUES (?,?,?,?,?)',
    [id, name, source, 0, 0],
  );
}
async function seedBook(db: Db, id: string, topicId: string | null, topicSource: 'ai' | 'user' = 'ai') {
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at, topic_id, topic_source) VALUES (?,?,?,?,?,?)',
    [id, `/${id}.epub`, id, 0, topicId, topicSource],
  );
}
async function bookRow(db: Db, id: string) {
  const rows = await db.select<Array<{ topic_id: string | null; topic_source: string }>>(
    'SELECT topic_id, topic_source FROM books WHERE id = ?', [id],
  );
  return rows[0];
}
/** 跑一次轻量 AI 并等它完成（onComplete 即完成信号） */
function runAi(bookId: string) {
  return new Promise<{ topicId: string | null; topicSource: 'ai' | 'user' }>(resolve => {
    enqueueLightweightAi(bookId, '种子文本', (_id, r) => resolve({ topicId: r.topicId, topicSource: r.topicSource }));
  });
}

// ── v22 迁移冻结保护（独立裸库，与 getDb 的共享库无关）─────────────────────────

function makeRawDb() {
  const sqlite = new DatabaseSync(':memory:');
  return {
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
}
type RawDb = ReturnType<typeof makeRawDb>;
const mig = (db: RawDb) => migrate(db as unknown as Parameters<typeof migrate>[0]);

async function applyUpTo(db: RawDb, target: number) {
  await db.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)');
  await db.execute('INSERT INTO schema_version VALUES (0)');
  for (const m of MIGRATIONS) {
    if (m.version <= target) {
      await db.execute(m.sql);
      await db.execute('UPDATE schema_version SET version = ?', [m.version]);
    }
  }
}

describe('v22 迁移 = 冻结保护（AC3/AC5）', () => {
  it('存量主题全部标 user、已归类存量书钉住、未归类书保持 ai', async () => {
    const db = makeRawDb();
    await applyUpTo(db, 21);
    // v21 状态 seed：两个主题（当年 AI 聚出来的）+ 三本书（两本已归类、一本未归类）
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t1', '注意力']);
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t2', '睡眠']);
    await db.execute("INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES ('b1','/b1','b1',0,'t1')");
    await db.execute("INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES ('b2','/b2','b2',0,'t2')");
    await db.execute("INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES ('b3','/b3','b3',0,NULL)");

    await mig(db);

    const topics = await db.select<Array<{ id: string; source: string }>>('SELECT id, source FROM topics ORDER BY id');
    expect(topics).toEqual([{ id: 't1', source: 'user' }, { id: 't2', source: 'user' }]);
    const books = await db.select<Array<{ id: string; topic_source: string }>>('SELECT id, topic_source FROM books ORDER BY id');
    expect(books).toEqual([
      { id: 'b1', topic_source: 'user' },
      { id: 'b2', topic_source: 'user' },
      { id: 'b3', topic_source: 'ai' },
    ]);
  });

  it('迁移幂等：连跑两次不报错、冻结结果不变', async () => {
    const db = makeRawDb();
    await applyUpTo(db, 21);
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t1', '注意力']);
    await mig(db);
    await mig(db);
    const rows = await db.select<Array<{ source: string }>>('SELECT source FROM topics');
    expect(rows).toEqual([{ source: 'user' }]);
  });

  it('全新库：source/topic_source 列默认 ai', async () => {
    const db = makeRawDb();
    await mig(db);
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t-new', '新主题']);
    const rows = await db.select<Array<{ source: string }>>("SELECT source FROM topics WHERE id = 't-new'");
    expect(rows[0].source).toBe('ai');
  });
});

// ── 主题组织 CRUD（共享 getDb 内存库）────────────────────────────────────────

describe('主题组织：新建 / 改名 / 移动（AC4）', () => {
  it('createTopic：source=user；同名（含大小写不同）拒绝', async () => {
    const t = await createTopic('我的研究');
    const all = await getAllTopics();
    expect(all.find(x => x.id === t.id)?.source).toBe('user');
    await expect(createTopic('我的研究')).rejects.toThrow('已存在');
  });

  it('renameTopic：AI 主题改名后转为 user（手动管理）；撞名拒绝', async () => {
    const db = await getDb();
    await seedTopic(db, 't-ai', 'AI聚的主题', 'ai');
    await renameTopic('t-ai', '改过名的主题');
    const all = await getAllTopics();
    const renamed = all.find(x => x.id === 't-ai');
    expect(renamed?.name).toBe('改过名的主题');
    expect(renamed?.source).toBe('user');
    await seedTopic(db, 't-other', '占位主题', 'ai');
    await expect(renameTopic('t-other', '改过名的主题')).rejects.toThrow('已存在');
  });

  it('moveBookToTopic：移动即钉住（topic_source=user）；移回未归类同样钉住', async () => {
    const db = await getDb();
    await seedTopic(db, 't-move', '目标主题', 'ai');
    await seedBook(db, 'b-move', null, 'ai');
    await moveBookToTopic('b-move', 't-move');
    expect(await bookRow(db, 'b-move')).toEqual({ topic_id: 't-move', topic_source: 'user' });
    await moveBookToTopic('b-move', null);
    expect(await bookRow(db, 'b-move')).toEqual({ topic_id: null, topic_source: 'user' });
  });
});

// ── AI 写路径硬约束（AC4）──────────────────────────────────────────────────────

describe('AI 重聚类硬约束（AC4）', () => {
  it('钉住的书（topic_source=user 且有主题）AI 不挪、不长新主题', async () => {
    const db = await getDb();
    await seedTopic(db, 't-pin', '手动主题', 'user');
    await seedBook(db, 'b-pin', 't-pin', 'user');
    nextAiTopic = '不该出现的主题';

    const r = await runAi('b-pin');

    expect(r).toEqual({ topicId: 't-pin', topicSource: 'user' });
    expect(await bookRow(db, 'b-pin')).toEqual({ topic_id: 't-pin', topic_source: 'user' });
    const ghost = await db.select<Array<{ id: string }>>(
      "SELECT id FROM topics WHERE name = '不该出现的主题'");
    expect(ghost).toHaveLength(0);
  });

  it('未归类书正常聚类：AI 长出的新主题标 ai、归类标 ai', async () => {
    const db = await getDb();
    await seedBook(db, 'b-free', null, 'ai');
    nextAiTopic = 'AI长出的主题';

    const r = await runAi('b-free');

    expect(r.topicSource).toBe('ai');
    expect(r.topicId).not.toBeNull();
    const row = await bookRow(db, 'b-free');
    expect(row.topic_id).toBe(r.topicId);
    expect(row.topic_source).toBe('ai');
    const created = await db.select<Array<{ source: string }>>(
      'SELECT source FROM topics WHERE id = ?', [r.topicId]);
    expect(created[0].source).toBe('ai');
  });

  it('命中已有主题（大小写不敏感）只复用 id、绝不改名', async () => {
    const db = await getDb();
    await seedTopic(db, 't-sleep', 'Sleep', 'user');
    await seedBook(db, 'b-reuse', null, 'ai');
    nextAiTopic = 'sleep';

    const r = await runAi('b-reuse');

    expect(r.topicId).toBe('t-sleep');
    const rows = await db.select<Array<{ name: string; source: string }>>(
      "SELECT name, source FROM topics WHERE id = 't-sleep'");
    expect(rows[0]).toEqual({ name: 'Sleep', source: 'user' });
  });

  it('BEV-189 规则4：topic=null 时不建主题、书留未归类，但摘要照写', async () => {
    const db = await getDb();
    await seedBook(db, 'b-null', null, 'ai');
    nextAiTopic = null;

    const r = await runAi('b-null');

    expect(r.topicId).toBeNull();
    expect(await bookRow(db, 'b-null')).toEqual({ topic_id: null, topic_source: 'ai' });
    const summary = await db.select<Array<{ ai_summary: string | null }>>(
      "SELECT ai_summary FROM books WHERE id = 'b-null'");
    expect(summary[0].ai_summary).toBe('测试摘要');
  });
});

// ── BEV-189：扫描版 PDF 低信息量书名判断 ────────────────────────────────────

describe('isLowInfoTitle（BEV-189 扫描版兜底分支）', () => {
  it('低信息量：纯数字/日期、过短、通用词开头', async () => {
    const { isLowInfoTitle } = await import('../bookService');
    expect(isLowInfoTitle('扫描件_2024')).toBe(true);
    expect(isLowInfoTitle('2024-01-15')).toBe(true);
    expect(isLowInfoTitle('abc')).toBe(true);
    expect(isLowInfoTitle('未命名文档')).toBe(true);
    expect(isLowInfoTitle('Untitled 3')).toBe(true);
    expect(isLowInfoTitle('document_final')).toBe(true);
  });

  it('有意义书名不误判', async () => {
    const { isLowInfoTitle } = await import('../bookService');
    expect(isLowInfoTitle('万历十五年')).toBe(false);
    expect(isLowInfoTitle('认知觉醒')).toBe(false);
    expect(isLowInfoTitle('Thinking, Fast and Slow')).toBe(false);
  });
});
