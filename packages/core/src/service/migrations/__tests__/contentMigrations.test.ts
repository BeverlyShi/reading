/**
 * 内容迁移器：老库样本（新布局 + 老布局各一份）在服务里迁移。
 * 起服务时不连任何客户端（= 无头），迁移照样跑；版本号到顶后再起服务不扫盘；撞写不覆盖；意图日志能回滚。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ChangeMessage } from '../../../api/index.js';
import { gitEnv } from '../../../wiki/index.js';
import { startKnowledgeService, type KnowledgeService } from '../../node/runtime.js';
import { IntentLog } from '../../node/intentLog.js';
import { hashContent, registerRewritePage, rewritePage } from '../pageRewrite.js';
import { claudeMdUserArea, managedBlock } from '../../../wiki/claudeMd.js';
import { CONTENT_VERSION_KEY_PREFIX, latestContentVersion, readContentVersion } from '../runner.js';

let dataDir: string;
let root: string;
const services: KnowledgeService[] = [];

const CONCEPT_RULE =
  '"original → source summary → question → concept"'; // seed.ts 里 KNOWLEDGE_RULE_REWRITES 的一句老规范

const topicDoc = (head: string, content: unknown[] = [{ type: 'paragraph' }]) =>
  JSON.stringify({ format: 'reading-topic', version: 1, head, doc: { type: 'doc', content } }, null, 2) + '\n';

/** 新布局老库：主题即文件夹，但页头还是老写法 */
const V2_FILES: Record<string, string> = {
  'CLAUDE.md': `# 规范\n\nflow: ${CONCEPT_RULE}\n`,
  '机器学习/主题.tiptap.json': topicDoc('---\nstatus: 未解答\nrelations:\n  related:\n    - "[[深度学习]]"\n---\n', [
    { type: 'paragraph', content: [{ type: 'text', text: '研究笔记' }] },
  ]),
  '深度学习/主题.tiptap.json': topicDoc('---\nstatus: 已回答\n---\n'),
  // 退役的概念页：type 删掉、book_ids 变成正文开头的书引用（b1 正文已引，只补 b2）
  '机器学习/梯度下降.md': '---\ntype: concept\ncreated_at: 2026-01-01\nbook_ids:\n  - b1\n  - b2\n---\n\n# 梯度下降\n见 [[book:b1]]。\n',
  // 老 relations：parent 指向主题 → topic；另外的关系搬进正文末尾
  '机器学习/反向传播.md':
    '---\ncreated_at: 2026-01-02\nrelations:\n  parent:\n    - "[[机器学习]]"\n  related:\n    - "[[梯度下降]]"\n  depends_on: []\n---\n\n正文。\n',
  // CRLF + 注释：只动该动的行
  '机器学习/实体.md': '---\r\ntype: entity # 老写法\r\ntitle_note: 保留\r\n---\r\n\r\n实体正文\r\n',
  // 原文快照不是页面，不动
  '机器学习/原文.md': '---\ntype: source\nbook_id: b9\nrelations:\n  parent: [机器学习]\n---\n原文\n',
  '待整理/笔记.md': '---\ncreated_at: 2026-01-03\n---\n\n普通笔记，不用迁。\n',
};

/** 老布局老库：questions/ 与 concepts/ 目录 */
const LEGACY_FILES: Record<string, string> = {
  'questions/什么是注意力.md': '---\nstatus: 未解答\nrelations:\n  children:\n    - "[[自注意力]]"\n---\n\n问题正文\n',
  'concepts/自注意力.md': '---\ntype: concept\nrelations:\n  parent:\n    - "[[什么是注意力]]"\n---\n\n概念正文\n',
  '输出/综述.md': '---\nrelations:\n  parent:\n    - "[[不存在的主题]]"\n    - "[[什么是注意力]]"\n---\n\n综述正文\n',
};

async function writeTree(files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, ...rel.split('/'));
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, content);
  }
}

const read = (rel: string) => fs.readFile(path.join(root, ...rel.split('/')), 'utf8');

async function start(opts: { contentMigrations?: boolean } = {}): Promise<KnowledgeService> {
  const s = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: path.join(dataDir, 'app.db'), ...opts });
  services.push(s);
  return s;
}

/** 起一次服务只为建表、写设置，然后关掉（模拟「老库升级后第一次启动」之前的状态） */
async function prepare(settings: Record<string, string>, pageState: Array<{ rel: string; content: string; snapshot: string | null }> = []) {
  const s = await start({ contentMigrations: false });
  for (const [key, value] of Object.entries(settings)) {
    await s.repo.db.execute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  }
  for (const row of pageState) {
    await s.repo.db.execute(
      'INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, updated_at) VALUES (?, ?, ?, 1, 0, ?, 0)',
      [root, row.rel, hashContent(row.content), row.snapshot],
    );
  }
  s.close();
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'content-mig-'));
  root = path.join(dataDir, 'wiki');
  await fs.mkdir(root);
});
afterEach(async () => {
  // 迁移、体检、git 提交都在后台：先等它们停下再删目录，否则撞上还在写 .git 的提交（ENOTEMPTY）
  for (const s of services.splice(0)) {
    await s.settle();
    s.close();
  }
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('新布局老库', () => {
  beforeEach(async () => {
    await writeTree(V2_FILES);
    await prepare(
      { wiki_root: root, [`wiki_layout_v2_done:${root}`]: '1765000000000', ui_language: 'zh' },
      [
        // 用户确认过的版本：指纹是盘上那版，快照也要跟着改写
        { rel: '机器学习/反向传播.md', content: V2_FILES['机器学习/反向传播.md'], snapshot: V2_FILES['机器学习/反向传播.md'] },
        // 指纹不是盘上那版（AI 改过还没对账）：指纹不动，只改快照
        { rel: '机器学习/梯度下降.md', content: 'stale', snapshot: null },
      ],
    );
  });

  it('CLAUDE.md 分区（版本 5）：先备份再拆；维护区被改过，下次服务起来挪进用户区再换新', async () => {
    const svc = await start();
    await svc.migrator.idle();
    const text = await read('CLAUDE.md');
    expect(text.startsWith(managedBlock('zh'))).toBe(true);
    expect(claudeMdUserArea(text)).toContain('# 规范');
    const backups = await fs.readdir(path.join(root, '.reading', 'backup'));
    expect(backups).toHaveLength(1);
    expect(await read(`.reading/backup/${backups[0]}`)).toContain('# 规范');
    await svc.settle();
    svc.close();

    // 有人改了维护区：下次服务起来（onStart 重跑）挪进用户区，维护区换回原样
    await fs.writeFile(path.join(root, 'CLAUDE.md'), text.replace('## 写入的分寸', '## 写入的分寸\n- 我加的'));
    const again = await start();
    await again.migrator.idle();
    const fixed = await read('CLAUDE.md');
    expect(fixed.startsWith(managedBlock('zh'))).toBe(true);
    expect(claudeMdUserArea(fixed)).toContain('- 我加的');
    expect(await fs.readdir(path.join(root, '.reading', 'backup'))).toHaveLength(2);
  });

  it('无头启动就迁移：两个迁移都跑完，版本到顶', async () => {
    const svc = await start();
    await svc.migrator.idle();

    expect(await read('机器学习/梯度下降.md')).toBe('---\ncreated_at: 2026-01-01\n---\n\n[[book:b2]]\n\n# 梯度下降\n见 [[book:b1]]。\n');
    expect(await read('机器学习/反向传播.md')).toBe(
      '---\ncreated_at: 2026-01-02\ntopic: 机器学习\n---\n\n正文。\n\n相关：[[梯度下降]]\n',
    );
    expect(await read('机器学习/实体.md')).toBe('---\r\ntitle_note: 保留\r\n---\r\n\r\n实体正文\r\n');
    const topic = JSON.parse(await read('机器学习/主题.tiptap.json'));
    expect(topic.head).toBe('---\nstatus: 未解答\n---\n');
    expect(topic.doc.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: '研究笔记' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '相关：' },
          { type: 'wikiLink', attrs: { raw: '[[深度学习]]', target: '深度学习', alias: null, blockId: null } },
        ],
      },
    ]);
    // 不是页面 / 不用迁的不动
    expect(await read('机器学习/原文.md')).toBe(V2_FILES['机器学习/原文.md']);
    expect(await read('待整理/笔记.md')).toBe(V2_FILES['待整理/笔记.md']);
    // CLAUDE.md 去掉概念规则
    expect(await read('CLAUDE.md')).not.toContain(CONCEPT_RULE);

    expect(await readContentVersion(svc.repo.db, root)).toBe(latestContentVersion());
    expect(svc.migrator.lastResult?.failures).toEqual([]);

    // 指纹：盘上那版的推到改写后；不是盘上那版的不动。快照同一改写
    const rows = await svc.repo.db.select<Array<{ rel: string; last_seen_hash: string; review_snapshot: string | null }>>(
      'SELECT rel, last_seen_hash, review_snapshot FROM wiki_page_state ORDER BY rel',
    );
    const byRel = new Map(rows.map((r) => [r.rel, r]));
    expect(byRel.get('机器学习/反向传播.md')?.last_seen_hash).toBe(hashContent(await read('机器学习/反向传播.md')));
    expect(byRel.get('机器学习/反向传播.md')?.review_snapshot).toBe(await read('机器学习/反向传播.md'));
    // 梯度下降的指纹本来就不是盘上那版（盘外改过）：迁移器不推它；索引对账（任务 9b 起在服务里）把这次变化记成助手改的，
    // 指纹跟到盘上现在这版。和以前界面 pageAttribution.reconcile 的口径一样
    await svc.wiki.refresh(); // 等索引把迁移后的盘对完（它和迁移器同时起）
    const grad = await read('机器学习/梯度下降.md');
    const [gradRow] = await svc.repo.db.select<Array<{ last_seen_hash: string }>>("SELECT last_seen_hash FROM wiki_page_state WHERE rel = '机器学习/梯度下降.md'");
    expect(gradRow?.last_seen_hash).not.toBe(hashContent('stale'));
    expect(gradRow?.last_seen_hash).toBe(hashContent(grad));
  });

  it('版本到顶后再启动：不扫盘、什么都不改；迁过的内容再跑一遍也不变（幂等）', async () => {
    const first = await start();
    await first.migrator.idle();
    first.close();
    services.length = 0;
    const snapshot = await Promise.all(Object.keys(V2_FILES).map((rel) => read(rel).catch(() => null)));

    const second = await start();
    await second.migrator.idle();
    // 版本已是最新：只读了一行设置就返回（没有待跑的迁移，也就不列树、不读页面）
    expect(second.migrator.lastResult).toMatchObject({ from: latestContentVersion(), to: latestContentVersion(), changed: [] });
    // 强制从头再跑一遍：内容不变
    await second.repo.db.execute('DELETE FROM settings WHERE key = ?', [CONTENT_VERSION_KEY_PREFIX + root]);
    const again = await second.migrator.runFor(root);
    expect(again.changed).toEqual([]);
    expect(again.to).toBe(latestContentVersion());
    expect(await Promise.all(Object.keys(V2_FILES).map((rel) => read(rel).catch(() => null)))).toEqual(snapshot);
  });

  it('改过的页进服务索引、发 service 名下的批次（不推 resync），并提交一次 git', async () => {
    const svc = await start({ contentMigrations: false });
    const seen: ChangeMessage[] = [];
    svc.bus.subscribe((m) => seen.push(m));
    const result = await svc.migrator.runFor(root);
    expect(result.changed.length).toBeGreaterThan(0);
    expect(seen.some((m) => m.type === 'resync')).toBe(false);
    const keys = seen.flatMap((m) => (m.type === 'changes' && m.origin === 'service' ? m.changes.map((c) => c.key) : []));
    expect(keys).toContain('机器学习/反向传播.md');
    expect((await svc.wiki.read('机器学习/反向传播.md'))?.content).toBe(await read('机器学习/反向传播.md'));
    await expect(fs.stat(path.join(root, '.git'))).resolves.toBeTruthy();
  });

  it('迁移前打 git 回滚点：标签 pre-content-migration-v1 指着迁移前的内容', async () => {
    const svc = await start({ contentMigrations: false });
    const result = await svc.migrator.runFor(root);
    expect(result.snapshotTag).toBe('pre-content-migration-v1');
    const show = (ref: string) => execFileSync('git', ['show', ref], { cwd: root, env: gitEnv(), encoding: 'utf8' });
    expect(show('pre-content-migration-v1:机器学习/梯度下降.md')).toBe(V2_FILES['机器学习/梯度下降.md']);
    expect(show('HEAD:机器学习/梯度下降.md')).not.toBe(V2_FILES['机器学习/梯度下降.md']);
  });

  it('回滚点打不上：整轮不跑，文件与版本号都不动', async () => {
    // .git 是个坏文件：git add 失败
    await fs.writeFile(path.join(root, '.git'), 'gitdir: /不存在的地方\n');
    const svc = await start({ contentMigrations: false });
    const result = await svc.migrator.runFor(root);
    expect(result.snapshotTag).toBeNull();
    expect(result.failures[0]?.error).toMatch(/回滚点/);
    expect(result.changed).toEqual([]);
    expect(await readContentVersion(svc.repo.db, root)).toBe(0);
    expect(await read('机器学习/梯度下降.md')).toBe(V2_FILES['机器学习/梯度下降.md']);
  });
});

describe('老布局老库', () => {
  beforeEach(async () => {
    await writeTree({ ...LEGACY_FILES, 'CLAUDE.md': `flow: ${CONCEPT_RULE}\n` });
    await prepare({ wiki_root: root, ui_language: 'en' });
  });

  it('页面关系照迁（英文界面写 Related）；概念页退役等布局整理完，版本停在 1', async () => {
    const svc = await start();
    await svc.migrator.idle();
    expect(await read('questions/什么是注意力.md')).toBe('---\nstatus: 未解答\n---\n\n问题正文\n\nRelated: [[自注意力]]\n');
    // concepts/ 下是总结：parent 里第一个是主题的才当归属，不是的进相关行
    expect(await read('concepts/自注意力.md')).toBe('---\ntype: concept\ntopic: 什么是注意力\n---\n\n概念正文\n');
    expect(await read('输出/综述.md')).toBe('---\ntopic: 什么是注意力\n---\n\n综述正文\n\nRelated: [[不存在的主题]]\n');
    // 老布局的根：CLAUDE.md 不动（迁新布局时要逐字比对老规范）
    expect(await read('CLAUDE.md')).toContain(CONCEPT_RULE);
    expect(await readContentVersion(svc.repo.db, root)).toBe(1);
    expect(svc.migrator.lastResult?.deferred).toEqual(['retire-knowledge-pages', 'claude-md-sections']);

    // 用户整理完布局（界面写完成标记）→ 下次启动接着迁
    await svc.repo.db.execute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [`wiki_layout_v2_done:${root}`, '1']);
    const next = await svc.migrator.runFor(root);
    expect(next.from).toBe(1);
    expect(next.to).toBe(latestContentVersion());
  });
});

describe('换 wiki 根', () => {
  it('settings.set(wiki_root) 之后按新根的版本号跑', async () => {
    await writeTree({ 'X/主题.md': '---\nstatus: 未解答\nrelations:\n  related: [Y]\n---\n\n正文\n' });
    await prepare({ ui_language: 'zh' });
    const svc = await start();
    await svc.migrator.idle();
    expect(svc.migrator.lastResult).toBeNull(); // 没选过根：什么都不做
    // 走契约的设置写入（界面换根就是这条路）
    const { createInProcessApi } = await import('../../../api/client.js');
    const { createSettingsHandlers } = await import('../../settings.js');
    const api = createInProcessApi(createSettingsHandlers(svc.repo.db, svc.bus), svc.bus, 'ui');
    await api.call('settings.set', { key: 'wiki_root', value: root });
    await svc.migrator.idle();
    expect(await read('X/主题.md')).toBe('---\nstatus: 未解答\n---\n\n正文\n\n相关：[[Y]]\n');
  });
});

describe('改写一页（意图日志）', () => {
  it('撞写：盘上已不是迁移读到的那版就不写，指纹回滚', async () => {
    await prepare({});
    const svc = await start({ contentMigrations: false });
    await writeTree({ 'A/a.md': 'theirs' });
    await svc.repo.db.execute(
      'INSERT INTO wiki_page_state (root, rel, last_seen_hash, review_snapshot, updated_at) VALUES (?, ?, ?, NULL, 0)',
      [root, 'A/a.md', hashContent('mine')],
    );
    await expect(rewritePage({ db: svc.repo.db, intents: svc.intents }, root, 'A/a.md', 'mine', 'migrated', (t) => t)).rejects.toThrow(
      /changed on disk/,
    );
    expect(await read('A/a.md')).toBe('theirs');
    const rows = await svc.repo.db.select<Array<{ last_seen_hash: string }>>('SELECT last_seen_hash FROM wiki_page_state');
    expect(rows[0].last_seen_hash).toBe(hashContent('mine'));
    expect(await svc.intents.pendingCount()).toBe(0);
  });

  it('崩在写盘之前：下次启动回滚指纹', async () => {
    await prepare({});
    const svc = await start({ contentMigrations: false });
    await writeTree({ 'A/a.md': 'before' });
    await svc.repo.db.execute(
      'INSERT INTO wiki_page_state (root, rel, last_seen_hash, review_snapshot, updated_at) VALUES (?, ?, ?, NULL, 0)',
      [root, 'A/a.md', hashContent('before')],
    );
    // 模拟崩溃：手写一份只做完 state 那步的意图文件
    const dir = path.join(dataDir, 'service', 'intents');
    await fs.mkdir(dir, { recursive: true });
    const header = {
      id: 'crash',
      op: 'content-migration.rewrite-page',
      at: 1,
      args: {
        root,
        rel: 'A/a.md',
        before: 'before',
        after: 'after',
        state: { hash: hashContent('before'), snapshot: null, nextHash: hashContent('after'), nextSnapshot: null },
      },
    };
    await fs.writeFile(path.join(dir, '000000000000001-crash.intent'), `${JSON.stringify(header)}\n${JSON.stringify({ done: 'state' })}\n`);
    await svc.repo.db.execute('UPDATE wiki_page_state SET last_seen_hash = ?', [hashContent('after')]);

    const intents = new IntentLog({ dir, log: () => {} });
    registerRewritePage(intents, svc.repo.db);
    const outcomes = await intents.recover();
    expect(outcomes.map((o) => o.result)).toEqual(['rolledBack']);
    expect(await read('A/a.md')).toBe('before');
    const rows = await svc.repo.db.select<Array<{ last_seen_hash: string }>>('SELECT last_seen_hash FROM wiki_page_state');
    expect(rows[0].last_seen_hash).toBe(hashContent('before'));
  });
});
