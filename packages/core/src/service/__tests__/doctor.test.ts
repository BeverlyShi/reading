/**
 * 数据体检（任务 A3）：固定测试库零报告；派生物与垃圾自动处理、第二遍归零；真源的不一致只报告、一个字节不动；
 * 启动时恢复过意图会自动跑一次并落盘报告；内部查询口 x.doctor.report。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DataDoctor, isWriteTempName, type CheckId, type DoctorReport } from '../node/doctor/index.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { connect, seedLibrary, serviceOptions } from './fixtures/library.js';

let dataDir: string;
let wikiRoot: string;
let svc: KnowledgeService | null = null;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const strict = { graceMs: 0, confirmDelayMs: 0, fullIntegrity: true } as const;

async function start(extra: Partial<Parameters<typeof startKnowledgeService>[0]> = {}): Promise<KnowledgeService> {
  svc = await startKnowledgeService({ ...serviceOptions(dataDir), ...extra });
  await svc.wiki.ready;
  return svc;
}

const check = (r: DoctorReport, id: CheckId) => r.checks.find((c) => c.id === id)!;
const summary = (r: DoctorReport) => Object.fromEntries(r.checks.map((c) => [c.id, `${c.status} ${c.found}/${c.fixed}`]));
const gitStatus = () => execFileSync('git', ['status', '--porcelain'], { cwd: wikiRoot, encoding: 'utf8' }).trim();

async function setMtime(abs: string, agoMs: number) {
  const t = new Date(Date.now() - agoMs);
  await fs.utimes(abs, t, t);
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-doctor-'));
  wikiRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-doctor-root-')));
  await seedLibrary(dataDir, wikiRoot);
});

afterEach(async () => {
  svc?.close();
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(wikiRoot, { recursive: true, force: true });
});

describe('数据体检', () => {
  it('固定测试库：8 项全部一致，零报告', async () => {
    const s = await start();
    const report = await s.doctor.run('test', strict);
    expect(summary(report)).toEqual({
      'source-files': 'ok 0/0',
      'page-state': 'ok 0/0',
      aliases: 'ok 0/0',
      chunks: 'ok 0/0',
      topics: 'ok 0/0',
      leftovers: 'ok 0/0',
      git: 'ok 0/0',
      integrity: 'ok 0/0',
    });
    expect(report).toMatchObject({ found: 0, fixed: 0, issues: 0 });
  });

  it('派生物与垃圾自动处理，第二遍归零', async () => {
    const s = await start();
    const db = s.repo.db;
    // 页面在盘上没了，状态行还在（比如在 Finder 里删的）
    await fs.rm(path.join(wikiRoot, '写作方法/草稿.md'));
    await db.execute("UPDATE wiki_page_state SET updated_at = ? WHERE rel = '写作方法/草稿.md'", [Date.now() - 2 * HOUR]);
    // 全文检索：一本书的行丢了、另有一行指向不存在的分块；向量也有一行孤儿
    await db.execute("DELETE FROM chunk_fts WHERE book_id = 'b2'");
    await db.execute("INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES ('x', 'ghost', 'b1')");
    // 外键开着时库自己挡得住；老库、外键关着时写进去的孤儿行
    await db.execute('PRAGMA foreign_keys = OFF');
    await db.execute("INSERT INTO chunk_embeddings (chunk_id, book_id, embedding, dim, model, created_at) VALUES ('ghost', 'b1', x'00000000', 1, 't', 0)");
    await db.execute('PRAGMA foreign_keys = ON');
    // 崩溃留下的临时文件与意图文件：两天前的删，刚出现的不动（可能正在写）
    const intents = path.join(dataDir, 'service', 'intents');
    await fs.mkdir(intents, { recursive: true });
    const oldTmp = path.join(wikiRoot, '认知科学/.topic-write-1-abc.tmp');
    const freshTmp = path.join(intents, '000000000000002-y.intent.tmp');
    await fs.writeFile(oldTmp, 'half');
    await fs.writeFile(freshTmp, 'half');
    await setMtime(oldTmp, 2 * DAY);
    const oldIntent = path.join(intents, '000000000000001-x.intent');
    await fs.writeFile(oldIntent, JSON.stringify({ id: 'x', op: 'wiki.txn', args: {}, at: 1 }) + '\n');
    await setMtime(oldIntent, 2 * DAY);
    // 两小时前改了一页没提交
    const edited = path.join(wikiRoot, '认知科学/注意力瓶颈.md');
    await fs.appendFile(edited, '两小时前补的。\n');
    await setMtime(edited, 2 * HOUR);

    const notes: Array<Record<string, unknown>> = [];
    const doctor = new DataDoctor({ db, exclusive: s.repo.exclusive, dataDir, wiki: s.wiki, note: (r) => notes.push(r) });
    const first = await doctor.run('test', { confirmDelayMs: 0, graceMs: 60_000 });
    expect(check(first, 'page-state')).toMatchObject({ status: 'fixed', found: 1, fixed: 1, samples: ['写作方法/草稿.md'] });
    expect(check(first, 'chunks')).toMatchObject({ status: 'fixed', found: 5, fixed: 5 });
    // 新的那个临时文件在宽限期内：不算
    expect(check(first, 'leftovers')).toMatchObject({ status: 'fixed', found: 2, fixed: 2 });
    expect(check(first, 'git')).toMatchObject({ status: 'fixed', found: 1, fixed: 1 });
    expect(first.issues).toBe(0);

    expect(await db.select("SELECT rel FROM wiki_page_state WHERE rel = '写作方法/草稿.md'")).toEqual([]);
    const [{ n }] = await db.select<Array<{ n: number }>>("SELECT COUNT(*) AS n FROM chunk_fts WHERE book_id = 'b2'");
    expect(n).toBe(3);
    await expect(fs.access(oldTmp)).rejects.toThrow();
    await expect(fs.access(oldIntent)).rejects.toThrow();
    await expect(fs.access(freshTmp)).resolves.toBeUndefined();
    expect(gitStatus()).toBe('');
    // 诊断日志：一条总的、有发现的项各一条（带样例），删掉的意图把头一行记下来
    expect(notes.find((r) => r.kind === 'doctor')).toMatchObject({ reason: 'test', found: 9, fixed: 9, issues: 0 });
    expect(notes.filter((r) => r.kind === 'doctor-finding').map((r) => r.check).sort()).toEqual(['chunks', 'git', 'leftovers', 'page-state']);
    expect(notes.find((r) => r.kind === 'doctor-dropped-intent')).toMatchObject({ id: 'x', op: 'wiki.txn' });

    await fs.rm(freshTmp);
    await doctor.run('test', strict);
    const second = await doctor.run('test', strict);
    expect(second).toMatchObject({ found: 0, issues: 0 });
  });

  it('真源的不一致只报告、不动：原文丢了、替身指向没有的资料、分组表与主题文件夹对不上', async () => {
    const s = await start();
    const db = s.repo.db;
    await fs.rm(path.join(wikiRoot, '待整理/另一本.pdf'));
    const ghostAlias = '写作方法/幽灵 引用.md';
    await fs.writeFile(path.join(wikiRoot, ghostAlias), '---\ntype: source-ref\nbook_id: ghost\n---\n\n"幽灵"\n');
    await s.wiki.applyPaths([ghostAlias]);
    await db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t9', '没有文件夹的主题', 0, 0)");
    await fs.mkdir(path.join(wikiRoot, '新主题'));
    await fs.writeFile(path.join(wikiRoot, '新主题/主题.md'), '---\nstatus: 未解答\n---\n外面建的。\n');
    await s.wiki.applyPaths(['新主题/主题.md']);

    const report = await s.doctor.run('test', strict);
    expect(check(report, 'source-files')).toMatchObject({ status: 'issue', found: 1, fixed: 0, samples: ['待整理/另一本.pdf'] });
    expect(check(report, 'aliases')).toMatchObject({ status: 'issue', found: 1, samples: [ghostAlias] });
    expect(check(report, 'topics')).toMatchObject({ status: 'issue', found: 2 });
    expect(check(report, 'topics').samples.sort()).toEqual(['没有主题文件夹：没有文件夹的主题', '没有分组行：新主题/主题.md']);
    expect(report.issues).toBe(4);
    // 一个都没动
    expect(await db.select("SELECT id FROM books WHERE id = 'b2'")).toHaveLength(1);
    expect(await db.select("SELECT id FROM topics WHERE id = 't9'")).toHaveLength(1);
    await expect(fs.access(path.join(wikiRoot, ghostAlias))).resolves.toBeUndefined();
  });

  it('启动时恢复过意图：后台自动体检一次并落盘报告；x.doctor.report 读得到、也能现跑', async () => {
    // 上次崩在半路：建了一个文件夹、没到提交点
    const intents = path.join(dataDir, 'service', 'intents');
    await fs.mkdir(intents, { recursive: true });
    const txn = { root: wikiRoot, ops: [{ op: 'mkdir', rel: '半路' }, { op: 'mkdir', rel: '半路/更深' }], finish: [], moves: [], removed: [] };
    await fs.writeFile(
      path.join(intents, '000000000000001-crash.intent'),
      `${JSON.stringify({ id: 'crash', op: 'wiki.txn', args: txn, at: 1 })}\n${JSON.stringify({ done: '0:mkdir' })}\n`,
    );
    await fs.mkdir(path.join(wikiRoot, '半路'));

    const s = await start({ doctor: true });
    await vi.waitFor(async () => expect(await s.doctor.lastReport()).toMatchObject({ reason: 'recovery' }), { timeout: 10_000 });
    await expect(fs.access(path.join(wikiRoot, '半路'))).rejects.toThrow();
    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'service', 'doctor-last.json'), 'utf8')) as DoctorReport;
    expect(onDisk).toMatchObject({ reason: 'recovery', issues: 0 });

    const ui = connect(s);
    expect(await ui.request('x.doctor.report', {})).toMatchObject({ reason: 'recovery' });
    expect(await ui.request('x.doctor.report', { run: true })).toMatchObject({ reason: 'manual' });
  });

  it('临时文件命名', () => {
    expect(isWriteTempName('.topic-write-123-uuid.tmp')).toBe(true);
    expect(isWriteTempName('b1.md.4567.1700000000000.tmp')).toBe(true);
    expect(isWriteTempName('000-x.intent.tmp')).toBe(true);
    expect(isWriteTempName('会议.tmp')).toBe(false);
    expect(isWriteTempName('notes.md')).toBe(false);
  });
});
