/**
 * 要挪文件的两个内容迁移（版本 3 内容总结、版本 4 学习计划）：老库样本在服务里无头迁移。
 * 走任务 14a 的写入事务：挪文件、改反链、状态改键一条事务；迁完之后外部又按老结构写的，盯着再迁；计划文件夹改名对回登记。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ChangeMessage } from '../../../api/index.js';
import { startKnowledgeService, type KnowledgeService } from '../../node/runtime.js';
import { hashContent } from '../pageRewrite.js';
import { latestContentVersion, readContentVersion } from '../runner.js';

let dataDir: string;
let root: string;
const services: KnowledgeService[] = [];

const topicDoc = (head: string) =>
  JSON.stringify({ format: 'reading-topic', version: 1, head, doc: { type: 'doc', content: [{ type: 'paragraph' }] } }, null, 2) + '\n';

const fence = (title: string, component: string) => [
  `\`\`\`reading-module {"version":1,"title":"${title}","format":"react","layout":"block","width":100,"id":"${title}","permissions":["data"]}`,
  `import { ${component} } from "@/components/plan"`,
  '',
  'export default function M() {',
  `  return <${component} />`,
  '}',
  '```',
].join('\n');

async function writeTree(files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, ...rel.split('/'));
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, content);
  }
}

const read = (rel: string) => fs.readFile(path.join(root, ...rel.split('/')), 'utf8');
const exists = (rel: string) => fs.stat(path.join(root, ...rel.split('/'))).then(() => true, () => false);
const readJson = async (rel: string) => JSON.parse(await read(rel)) as unknown;

async function start(opts: { contentMigrations?: boolean } = {}): Promise<KnowledgeService> {
  const s = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: path.join(dataDir, 'app.db'),
    // 迁移后自动体检在后台跑 git，不在 migrator.idle() 里；关掉，免得清理临时目录时撞上（ENOTEMPTY）
    doctor: false,
    wikiIndex: { watch: false },
    ...opts,
  });
  services.push(s);
  return s;
}

type Sql = Array<[string, unknown[]]>;

/** 起一次服务只为建表、写设置与行，然后关掉（模拟老库升级后第一次启动之前） */
async function prepare(settings: Record<string, string>, sql: Sql = []): Promise<void> {
  const s = await start({ contentMigrations: false });
  for (const [key, value] of Object.entries(settings)) {
    await s.repo.db.execute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  }
  for (const [statement, params] of sql) await s.repo.db.execute(statement, params);
  await s.wiki.ready;
  s.close();
  services.length = 0;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'content-mig-struct-'));
  root = path.join(dataDir, 'wiki');
  await fs.mkdir(root);
});
afterEach(async () => {
  for (const s of services.splice(0)) {
    await s.migrator.idle();
    s.close();
  }
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
});

// ── 版本 3：内容总结 ─────────────────────────────────────────────────────────

const SOURCE = '---\ncreated_at: 2026-01-01\nbook_id: b1\n---\n\n总结正文，提到 [[反向传播]]。\n';

describe('内容总结迁成总结（新布局）', () => {
  beforeEach(async () => {
    await writeTree({
      '机器学习/主题.tiptap.json': topicDoc('---\nstatus: 未解答\nbook_ids:\n  - b1\n---\n'),
      '机器学习/反向传播.md': '---\ncreated_at: 2026-01-02\n---\n\n见 [[论文]] 与 [原文总结](../sources/论文.md)。\n',
      'sources/论文.md': SOURCE,
      '待办.md': '- [ ] 读完 [[论文]]\n',
    });
    await prepare(
      { wiki_root: root, [`wiki_layout_v2_done:${root}`]: '1', ui_language: 'zh', [`wiki_content_version:${root}`]: '2' },
      [
        ['INSERT INTO books (id, file_path, title, format, rel_path, created_at) VALUES (?, ?, ?, ?, ?, ?)', ['b1', '/x/论文.pdf', '论文', 'pdf', '机器学习/论文.pdf', 1]],
        [
          'INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, updated_at) VALUES (?, ?, ?, 1, 0, ?, 0)',
          [root, 'sources/论文.md', hashContent(SOURCE), SOURCE],
        ],
      ],
    );
  });

  it('无头启动就迁：落进书所在的主题文件夹，反链与待办跟着改，状态行搬家，版本到顶', async () => {
    const svc = await start({ contentMigrations: false });
    const seen: ChangeMessage[] = [];
    svc.bus.subscribe((m) => seen.push(m));
    await svc.migrator.schedule();

    expect(await exists('sources/论文.md')).toBe(false);
    const newRel = '机器学习/论文.md';
    const migrated = await read(newRel);
    expect(migrated).toBe('---\ncreated_at: 2026-01-01\n---\n\n[[book:b1]]\n\n总结正文，提到 [[反向传播]]。\n');
    // 按名字的链接照样解析到新页（标题没变）；写死路径的换到新位置
    expect(await read('机器学习/反向传播.md')).toBe('---\ncreated_at: 2026-01-02\n---\n\n见 [[论文]] 与 [原文总结](../机器学习/论文.md)。\n');
    expect(await read('待办.md')).toBe('- [ ] 读完 [[论文]]\n');

    const rows = await svc.repo.db.select<Array<{ rel: string; last_seen_hash: string; edited_by_user: number; review_snapshot: string | null }>>(
      'SELECT rel, last_seen_hash, edited_by_user, review_snapshot FROM wiki_page_state WHERE root = ?',
      [root],
    );
    const row = rows.find((r) => r.rel === newRel);
    expect(row).toMatchObject({ edited_by_user: 1, last_seen_hash: hashContent(migrated), review_snapshot: migrated });
    expect(rows.some((r) => r.rel === 'sources/论文.md')).toBe(false);

    expect(await readContentVersion(svc.repo.db, root)).toBe(latestContentVersion());
    expect(svc.migrator.lastResult?.failures).toEqual([]);
    // 服务索引收到新页，批次记在 service 名下（不推 resync）
    expect(await svc.wiki.page(newRel)).not.toBeNull();
    const batches = seen.filter((m): m is Extract<ChangeMessage, { type: 'changes' }> => m.type === 'changes' && m.origin === 'service');
    expect(batches.some((m) => m.changes.some((c) => c.entity === 'page' && c.key === newRel))).toBe(true);
    expect(seen.some((m) => m.type === 'resync')).toBe(false);
  });

  it('迁完之后外部又在 sources/ 下写了一篇：盯着再迁（书不在库里就进待整理），版本号不动', async () => {
    const svc = await start();
    await svc.migrator.idle();
    await writeTree({ 'sources/新总结.md': '---\nbook_id: nope\n---\n\n新的\n' });
    svc.migrator.notePaths(['sources/新总结.md'], 0);
    await svc.migrator.idle();
    expect(await exists('sources/新总结.md')).toBe(false);
    expect(await read('待整理/新总结.md')).toBe('---\n---\n\n[[book:nope]]\n\n新的\n');
    expect(svc.migrator.lastResult).toMatchObject({ sweep: true, failures: [], snapshotTag: 'pre-content-sweep-legacy-source-pages' });
    expect(await readContentVersion(svc.repo.db, root)).toBe(latestContentVersion());
  });
});

describe('内容总结迁成总结（老布局）', () => {
  it('落 输出/，页头 topic 写书所在的主题，parent 里别的名字进相关行', async () => {
    await writeTree({
      'questions/注意力.md': '---\nstatus: 未解答\nbook_ids:\n  - b1\n---\n\n问题\n',
      'sources/论文.md': '---\nbook_id: b1\nrelations:\n  parent:\n    - "[[别的页]]"\n---\n\n总结，见 [[book:b1]]。\n',
    });
    await prepare({ wiki_root: root, ui_language: 'zh', [`wiki_content_version:${root}`]: '2' });
    const svc = await start();
    await svc.migrator.idle();
    expect(await read('输出/论文.md')).toBe('---\ntopic: 注意力\n---\n\n总结，见 [[book:b1]]。\n\n相关：[[别的页]]\n');
    expect(await exists('sources/论文.md')).toBe(false);
    expect(await readContentVersion(svc.repo.db, root)).toBe(latestContentVersion());
  });

  it('标题已被别的页占了就叫「X 2」，按路径链着旧页的（含待办）改到新位置', async () => {
    await writeTree({
      '输出/论文.md': '---\n---\n\n别人的同名页\n',
      'sources/论文.md': '---\nbook_id: b1\n---\n\n总结\n',
      'questions/注意力.md': '---\nstatus: 未解答\n---\n\n见 [[sources/论文]]\n',
      '待办.md': '- [ ] [[sources/论文|那篇总结]]\n',
    });
    await prepare({ wiki_root: root, ui_language: 'zh', [`wiki_content_version:${root}`]: '2' });
    const svc = await start();
    await svc.migrator.idle();
    expect(await read('输出/论文.md')).toBe('---\n---\n\n别人的同名页\n');
    expect(await read('输出/论文 2.md')).toBe('---\n---\n\n[[book:b1]]\n\n总结\n');
    expect(await read('questions/注意力.md')).toBe('---\nstatus: 未解答\n---\n\n见 [[输出/论文 2]]\n');
    expect(await read('待办.md')).toBe('- [ ] [[输出/论文 2|那篇总结]]\n');
  });
});

// ── 版本 4：学习计划 ─────────────────────────────────────────────────────────

describe('学习计划装进计划文件夹', () => {
  const PLAN = { title: 'Agent', units: [{ title: '基础', page: '01 基础/01 基础.md' }, { title: '收尾', page: '02 收尾.md' }] };
  const PROGRESS = { done: ['01 基础/01 基础.md'] };

  beforeEach(async () => {
    await writeTree({
      '学习/主题.tiptap.json': topicDoc('---\nstatus: 未解答\n---\n'),
      '学习/Agent 学习指南.md': `目标。\n\n${fence('overview', 'PlanOverview')}\n\n- [[学习/01 基础/01 基础]]\n`,
      '学习/01 基础/01 基础.md': '第一单元\n',
      '学习/02 收尾.md': '收尾单元\n',
      '学习/别的笔记.md': '不相干\n',
      '学习/.data/plan.json': `${JSON.stringify(PLAN, null, 2)}\n`,
      '学习/.data/progress.json': `${JSON.stringify(PROGRESS, null, 2)}\n`,
    });
    await prepare({ wiki_root: root, [`wiki_layout_v2_done:${root}`]: '1', ui_language: 'zh', [`wiki_content_version:${root}`]: '3' });
  });

  it('无头启动就迁：指南与单元挪进计划文件夹，写新数据与登记表，老数据改名 .bak', async () => {
    const svc = await start();
    await svc.migrator.idle();
    expect(svc.migrator.lastResult?.failures).toEqual([]);
    expect(await readContentVersion(svc.repo.db, root)).toBe(latestContentVersion());
    // 迁移前打了回滚点（这一轮第一个跑的是版本 4）；之后挪动触发的对回登记表不再打
    expect(execFileSync('git', ['tag', '-l'], { cwd: root, encoding: 'utf8' }).trim().split('\n')).toEqual(['pre-content-migration-v4']);

    expect(await exists('学习/Agent 学习/Agent 学习指南.md')).toBe(true);
    expect(await read('学习/Agent 学习/01 基础/01 基础.md')).toBe('第一单元\n');
    expect(await read('学习/Agent 学习/02 收尾.md')).toBe('收尾单元\n');
    expect(await read('学习/别的笔记.md')).toBe('不相干\n');
    // 写死路径的链接跟着挪
    expect(await read('学习/Agent 学习/Agent 学习指南.md')).toContain('[[学习/Agent 学习/01 基础/01 基础]]');

    expect(await readJson('学习/.data/plans.json')).toEqual({ plans: [{ id: 'agent', folder: 'Agent 学习' }] });
    expect(await readJson('学习/.data/plan-agent.json')).toEqual(PLAN);
    expect(await readJson('学习/.data/progress-agent.json')).toEqual(PROGRESS);
    expect(await exists('学习/.data/plan.json')).toBe(false);
    expect(await exists('学习/.data/progress.json')).toBe(false);
    expect(await readJson('学习/.data/plan.json.bak')).toEqual(PLAN);
    expect(await readJson('学习/.data/progress.json.bak')).toEqual(PROGRESS);
  });

  it('计划文件夹在外面改了名：盯着挪动，对回登记表', async () => {
    const svc = await start();
    await svc.migrator.idle();
    await fs.rename(path.join(root, '学习', 'Agent 学习'), path.join(root, '学习', 'Agent 计划'));
    svc.migrator.noteMoves(0);
    await svc.migrator.idle();
    expect(await readJson('学习/.data/plans.json')).toEqual({ plans: [{ id: 'agent', folder: 'Agent 计划' }] });
    // 只改登记表：不打回滚点
    expect(svc.migrator.lastResult?.snapshotTag).toBeNull();
  });

  it('老数据坏了：这个主题记失败、什么都不动，版本停在 3', async () => {
    await writeTree({ '学习/.data/plan.json': '{ 坏的' });
    const svc = await start();
    await svc.migrator.idle();
    expect(svc.migrator.lastResult?.failures.map((f) => f.rel)).toEqual(['学习']);
    expect(await readContentVersion(svc.repo.db, root)).toBe(3);
    expect(await exists('学习/Agent 学习指南.md')).toBe(true);
    expect(await exists('学习/Agent 学习')).toBe(false);
  });
});
