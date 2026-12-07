/**
 * 数据体检的 8 项检查（架构方案 v2「数据体检」表）。每项对应一条「两处存储必须一致」的规则。
 *
 * 修复的边界：只自动处理派生物（分块的全文检索行与向量、页面状态行）和明确的垃圾（过期的临时文件与意图文件、
 * 未提交的 git 改动、遗留的 git 锁），绝不删改真源（资料行、原文文件、页面正文、主题分组表）。真源的不一致只报告。
 *
 * 每项检查都可能和正在跑的写入命令交错（体检在后台跑，不进写入队列）。所以：
 *   - 自动修复都带宽限：刚写的页面状态行、刚出现的临时文件 / 意图文件不动；删之前在同一个独占段里再核对一次；
 *   - 只报告的项由调用方（index.ts）在隔一会儿后复查一遍再定论，挡掉「命令做到一半」的瞬时状态。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { SqlExecutor } from '../../../db/types.js';
import { backfillChunkFts } from '../../../fts/index.js';
import { gitEnv, topicNativeRel, wikiCommit } from '../../../wiki/index.js';

export type CheckId =
  | 'source-files'
  | 'page-state'
  | 'aliases'
  | 'chunks'
  | 'topics'
  | 'leftovers'
  | 'git'
  | 'integrity';

export interface CheckResult {
  id: CheckId;
  /** ok = 一致；fixed = 有不一致、已全部自动处理；issue = 还有没处理的；skipped = 没条件查（没设 wiki 根等）；error = 检查本身出错 */
  status: 'ok' | 'fixed' | 'issue' | 'skipped' | 'error';
  /** 发现几处不一致 */
  found: number;
  /** 其中自动处理了几处 */
  fixed: number;
  /** 前几处的样例（相对路径 / 资料 id / 表名），给诊断日志与设置页展开看；不含正文 */
  samples: string[];
  /** status 为 skipped / error 时的原因 */
  note?: string;
  ms: number;
}

export interface CheckContext {
  db: SqlExecutor;
  /** 仓储的独占段：删派生物、补全文检索走这里（和写入命令同一条库队列） */
  exclusive<T>(fn: (ex: SqlExecutor) => Promise<T>): Promise<T>;
  /** settings 里的 wiki_root 原样（页面状态行按它分根）；没设为 null */
  root: string | null;
  /** realpath 过的 wiki 根（盘上操作用）；没设或不在了为 null */
  rootAbs: string | null;
  /** 服务的意图文件目录（<数据目录>/service/intents） */
  intentsDir: string;
  /** 索引里的替身与主题（来自服务的 wiki 索引） */
  aliases(): Promise<Array<{ rel: string; bookId: string }>>;
  topics(): Promise<Array<{ rel: string; name: string; topicId: string | null }>>;
  now: number;
  fix: boolean;
  /** 刚写下的东西多久内不算不一致（页面状态行、临时文件、意图文件） */
  graceMs: number;
  /** 临时文件、意图文件多老才自动删 */
  staleMs: number;
  /** git 未提交改动多老才自动提交 */
  gitMaxAgeMs: number;
  /** 完整检查（integrity_check）还是快速检查（quick_check） */
  fullIntegrity: boolean;
  /** 删掉过期意图文件前把头一行（op、id、时间）记下来 */
  noteDroppedIntent(info: Record<string, unknown>): void;
}

export const MAX_SAMPLES = 5;

/** 写入用的临时文件：`.topic-write-…tmp`（主题原生文件）、`<id>.md.<pid>.<时间>.tmp`（给助手读的文字版）、`*.intent.tmp`。
 *  任务 A2 给普通页面加原子写时若换了命名，在这里补上 */
export function isWriteTempName(name: string): boolean {
  if (!name.endsWith('.tmp')) return false;
  return name.startsWith('.') || /\.\d+\.\d+\.tmp$/.test(name) || name.endsWith('.intent.tmp');
}

class Found {
  found = 0;
  fixed = 0;
  readonly samples: string[] = [];
  add(sample: string, fixed = false): void {
    this.found++;
    if (fixed) this.fixed++;
    if (this.samples.length < MAX_SAMPLES) this.samples.push(sample);
  }
  /** 一类 n 处，其中修了 fixed 处 */
  addMany(sample: string, n: number, fixed: number): void {
    if (n <= 0) return;
    this.found += n;
    this.fixed += Math.min(fixed, n);
    if (this.samples.length < MAX_SAMPLES) this.samples.push(n > 1 ? `${sample} ×${n}` : sample);
  }
  result(id: CheckId, ms: number): CheckResult {
    const status = this.found === 0 ? 'ok' : this.fixed >= this.found ? 'fixed' : 'issue';
    return { id, status, found: this.found, fixed: this.fixed, samples: this.samples, ms };
  }
}

async function present(abs: string): Promise<boolean> {
  try {
    await fs.lstat(abs);
    return true;
  } catch {
    return false;
  }
}

const absOf = (rootAbs: string, rel: string) => path.join(rootAbs, ...rel.split('/'));

/** 页面（含主题的原生 JSON）在盘上有没有：口径同 wikiTxn 的 relExists */
async function pageExists(rootAbs: string, rel: string): Promise<boolean> {
  if (await present(absOf(rootAbs, rel))) return true;
  const native = topicNativeRel(rel);
  return !!native && (await present(absOf(rootAbs, native)));
}

async function tableExists(db: SqlExecutor, name: string): Promise<boolean> {
  const rows = await db.select<Array<{ name: string }>>("SELECT name FROM sqlite_master WHERE name = ?", [name]);
  return rows.length > 0;
}

type Check = (ctx: CheckContext) => Promise<Omit<CheckResult, 'ms'>>;

const skipped = (id: CheckId, note: string): Omit<CheckResult, 'ms'> => ({ id, status: 'skipped', found: 0, fixed: 0, samples: [], note });
const NO_ROOT = '没有设置 wiki 根，或目录不在';

// ── 1. 每份资料的原文路径在盘上存在（只报告） ─────────────────────────────────

const sourceFiles: Check = async (ctx) => {
  if (!ctx.rootAbs) return skipped('source-files', NO_ROOT);
  const rows = await ctx.db.select<Array<{ id: string; rel_path: string }>>(
    "SELECT id, rel_path FROM books WHERE rel_path IS NOT NULL AND rel_path != ''",
  );
  const f = new Found();
  for (const row of rows) {
    if (!(await present(absOf(ctx.rootAbs, row.rel_path)))) f.add(row.rel_path);
  }
  return f.result('source-files', 0);
};

// ── 2. 每条页面状态记录对应的页面存在（孤儿行自动删） ─────────────────────────

const pageState: Check = async (ctx) => {
  if (!ctx.root || !ctx.rootAbs) return skipped('page-state', NO_ROOT);
  const { root, rootAbs } = ctx;
  const rows = await ctx.db.select<Array<{ rel: string; updated_at: number | null }>>(
    'SELECT rel, updated_at FROM wiki_page_state WHERE root = ?',
    [root],
  );
  const f = new Found();
  for (const row of rows) {
    // 写页面时先推状态再写盘：刚写下的行页面可能还没落盘
    if (ctx.now - Number(row.updated_at ?? 0) < ctx.graceMs) continue;
    if (await pageExists(rootAbs, row.rel)) continue;
    let fixed = false;
    if (ctx.fix) {
      fixed = await ctx.exclusive(async (ex) => {
        // 独占段里再看一眼：这期间页面被建回来了、或行被改过了就不动
        if (await pageExists(rootAbs, row.rel)) return false;
        const out = await ex.execute('DELETE FROM wiki_page_state WHERE root = ? AND rel = ? AND updated_at IS ?', [root, row.rel, row.updated_at]);
        return out.rowsAffected > 0;
      });
      if (!fixed && (await pageExists(rootAbs, row.rel))) continue;
    }
    f.add(row.rel, fixed);
  }
  return f.result('page-state', 0);
};

// ── 3. 替身指向的资料存在（只报告） ───────────────────────────────────────────

const aliases: Check = async (ctx) => {
  if (!ctx.rootAbs) return skipped('aliases', NO_ROOT);
  const list = await ctx.aliases();
  if (list.length === 0) return new Found().result('aliases', 0);
  const ids = new Set((await ctx.db.select<Array<{ id: string }>>('SELECT id FROM books')).map((r) => r.id));
  const f = new Found();
  for (const a of list) if (!ids.has(a.bookId)) f.add(a.rel);
  return f.result('aliases', 0);
};

// ── 4. 分块、向量、全文检索相符，且都指向存在的资料（派生物，自动删 / 重建） ──────

const chunks: Check = async (ctx) => {
  const f = new Found();
  const hasFts = await tableExists(ctx.db, 'chunk_fts');
  const hasVec = await tableExists(ctx.db, 'chunk_embeddings');

  /** 一类孤儿行：先数，要修就在独占段里删 */
  const orphans = async (label: string, countSql: string, deleteSql: string) => {
    const [row] = await ctx.db.select<Array<{ n: number }>>(countSql);
    const n = Number(row?.n ?? 0);
    if (n === 0) return;
    let removed = 0;
    if (ctx.fix) removed = (await ctx.exclusive((ex) => ex.execute(deleteSql))).rowsAffected;
    f.addMany(label, n, removed);
  };

  await orphans(
    'chapter_chunks',
    'SELECT COUNT(*) AS n FROM chapter_chunks WHERE book_id NOT IN (SELECT id FROM books)',
    'DELETE FROM chapter_chunks WHERE book_id NOT IN (SELECT id FROM books)',
  );
  await orphans(
    'paragraph_chunks',
    'SELECT COUNT(*) AS n FROM paragraph_chunks WHERE book_id NOT IN (SELECT id FROM books)',
    'DELETE FROM paragraph_chunks WHERE book_id NOT IN (SELECT id FROM books)',
  );
  if (hasVec) {
    await orphans(
      'chunk_embeddings',
      'SELECT COUNT(*) AS n FROM chunk_embeddings WHERE chunk_id NOT IN (SELECT id FROM paragraph_chunks)',
      'DELETE FROM chunk_embeddings WHERE chunk_id NOT IN (SELECT id FROM paragraph_chunks)',
    );
  }
  if (hasFts) {
    await orphans(
      'chunk_fts',
      'SELECT COUNT(*) AS n FROM chunk_fts WHERE chunk_id NOT IN (SELECT id FROM paragraph_chunks)',
      'DELETE FROM chunk_fts WHERE chunk_id NOT IN (SELECT id FROM paragraph_chunks)',
    );
    // 同一块进了两遍全文检索：留 rowid 最小的那行
    await orphans(
      'chunk_fts（重复）',
      'SELECT COUNT(*) AS n FROM chunk_fts WHERE rowid NOT IN (SELECT MIN(rowid) FROM chunk_fts GROUP BY chunk_id)',
      'DELETE FROM chunk_fts WHERE rowid NOT IN (SELECT MIN(rowid) FROM chunk_fts GROUP BY chunk_id)',
    );
    // 有分块没全文检索行：按书比行数（chunk_fts 的 chunk_id 列没有索引，逐块 EXISTS 会是平方级），
    // 孤儿与重复上面已经删掉，少了就是缺。按书补（一本一个独占段，中间让别的请求过）
    const chunkCounts = await ctx.db.select<Array<{ book_id: string; n: number }>>(
      'SELECT book_id, COUNT(*) AS n FROM paragraph_chunks GROUP BY book_id',
    );
    const ftsCounts = new Map(
      (await ctx.db.select<Array<{ book_id: string; n: number }>>('SELECT book_id, COUNT(*) AS n FROM chunk_fts GROUP BY book_id')).map(
        (r) => [r.book_id, Number(r.n)],
      ),
    );
    for (const c of chunkCounts) {
      const missing = Number(c.n) - (ftsCounts.get(c.book_id) ?? 0);
      if (missing <= 0) continue;
      let added = 0;
      if (ctx.fix) added = await ctx.exclusive((ex) => backfillChunkFts(ex, c.book_id));
      f.addMany(`chunk_fts 缺 ${c.book_id}`, missing, added);
    }
  }
  return f.result('chunks', 0);
};

// ── 5. 主题文件夹与旧分组表一一对应（只报告） ─────────────────────────────────

const topics: Check = async (ctx) => {
  if (!ctx.rootAbs) return skipped('topics', NO_ROOT);
  const pages = await ctx.topics();
  const rows = await ctx.db.select<Array<{ id: string; name: string }>>('SELECT id, name FROM topics');
  const names = new Set(pages.map((p) => p.name));
  const f = new Found();
  for (const p of pages) if (!p.topicId) f.add(`没有分组行：${p.rel}`);
  for (const r of rows) if (!names.has(r.name)) f.add(`没有主题文件夹：${r.name}`);
  return f.result('topics', 0);
};

// ── 6. 没有遗留的意图文件和临时文件（超过一天的自动删） ─────────────────────────

async function* walk(dir: string, skip: (name: string) => boolean): AsyncGenerator<{ abs: string; name: string }> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (skip(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(abs, skip);
    else if (e.isFile()) yield { abs, name: e.name };
  }
}

async function ageOf(abs: string, now: number): Promise<number | null> {
  try {
    return now - (await fs.lstat(abs)).mtimeMs;
  } catch {
    return null;
  }
}

async function headerOf(abs: string): Promise<Record<string, unknown>> {
  try {
    const first = (await fs.readFile(abs, 'utf8')).split('\n')[0];
    const h = JSON.parse(first) as { id?: unknown; op?: unknown; at?: unknown };
    return { id: h.id, op: h.op, at: h.at };
  } catch {
    return { file: path.basename(abs) };
  }
}

const leftovers: Check = async (ctx) => {
  const f = new Found();
  const consider = async (abs: string, sample: string, isIntent: boolean) => {
    const age = await ageOf(abs, ctx.now);
    if (age === null || age < ctx.graceMs) return; // 正在写的
    let fixed = false;
    if (ctx.fix && age >= ctx.staleMs) {
      if (isIntent) ctx.noteDroppedIntent(await headerOf(abs));
      await fs.rm(abs, { force: true });
      fixed = true;
    }
    f.add(sample, fixed);
  };
  // 意图日志：启动时恢复过还留着的（恢复失败 / 不认识的命令），以及写到一半的头
  try {
    for (const name of (await fs.readdir(ctx.intentsDir)).sort()) {
      if (name.endsWith('.intent')) await consider(path.join(ctx.intentsDir, name), `intents/${name}`, true);
      else if (isWriteTempName(name)) await consider(path.join(ctx.intentsDir, name), `intents/${name}`, false);
    }
  } catch {
    // 目录还没建过：没有遗留
  }
  // wiki 里写到一半的临时文件（.git 不进）
  if (ctx.rootAbs) {
    const rootAbs = ctx.rootAbs;
    for await (const file of walk(rootAbs, (name) => name === '.git' || name === 'node_modules')) {
      if (!isWriteTempName(file.name)) continue;
      await consider(file.abs, path.relative(rootAbs, file.abs).split(path.sep).join('/'), false);
    }
  }
  return f.result('leftovers', 0);
};

// ── 7. wiki 目录的 git 工作区没有超过一小时未提交的改动（自动提交） ────────────────

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: gitEnv(), maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || `git ${args[0]} failed`));
      else resolve(stdout);
    });
  });
}

/** git 锁多老算崩溃遗留（git 自己的操作几秒内就完） */
const STALE_GIT_LOCK_MS = 10 * 60 * 1000;

const gitCheck: Check = async (ctx) => {
  if (!ctx.rootAbs) return skipped('git', NO_ROOT);
  const rootAbs = ctx.rootAbs;
  if (!(await present(path.join(rootAbs, '.git')))) return skipped('git', 'wiki 目录还没有 git 历史');
  const f = new Found();
  // 进程在 git add / commit 中途被杀会留下 index.lock，之后的提交全部失败
  const lock = path.join(rootAbs, '.git', 'index.lock');
  const lockAge = await ageOf(lock, ctx.now);
  if (lockAge !== null && lockAge >= STALE_GIT_LOCK_MS) {
    if (ctx.fix) await fs.rm(lock, { force: true });
    f.add('.git/index.lock', ctx.fix);
  }
  const entries = await dirtyEntries(rootAbs);
  if (entries.length === 0) return f.result('git', 0);
  // 有写到一半的临时文件：git add -A 会把它收进历史，这次不提交，等下次
  if (entries.some((e) => isWriteTempName(path.basename(e.rel)))) {
    return { ...f.result('git', 0), note: '有正在写的临时文件，这次不提交' };
  }
  // 未提交改动有多久：在盘上的取最早的修改时间，只剩删除的取上次提交时间
  let oldest = Infinity;
  let deletions = false;
  for (const e of entries) {
    const age = await ageOf(path.join(rootAbs, e.rel), ctx.now);
    if (age === null) deletions = true;
    else oldest = Math.min(oldest, ctx.now - age);
  }
  if (oldest === Infinity && deletions) {
    const ct = Number((await git(rootAbs, ['log', '-1', '--format=%ct']).catch(() => '')).trim());
    if (Number.isFinite(ct) && ct > 0) oldest = ct * 1000;
  }
  if (oldest === Infinity || ctx.now - oldest < ctx.gitMaxAgeMs) return f.result('git', 0);
  let fixed = false;
  if (ctx.fix) {
    // i18n-exception: git 提交信息是数据
    await wikiCommit(rootAbs, null, 'wiki: 体检补提交');
    fixed = (await dirtyEntries(rootAbs)).length === 0;
  }
  f.add(`${entries.length} 个文件未提交`, fixed);
  return f.result('git', 0);
};

/** git 工作区里没提交的路径（含未跟踪的，不含 .gitignore 排除的） */
async function dirtyEntries(rootAbs: string): Promise<Array<{ code: string; rel: string }>> {
  const parts = (await git(rootAbs, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0').filter(Boolean);
  const out: Array<{ code: string; rel: string }> = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2);
    out.push({ code, rel: parts[i].slice(3) });
    if (code[0] === 'R' || code[0] === 'C') i++; // 改名项后面跟着原路径
  }
  return out;
}

// ── 8. 数据库自身的完整性检查通过（只报告，提示从备份恢复） ────────────────────

const integrity: Check = async (ctx) => {
  const pragma = ctx.fullIntegrity ? 'integrity_check' : 'quick_check';
  const rows = await ctx.exclusive((ex) => ex.select<Array<Record<string, unknown>>>(`PRAGMA ${pragma}`));
  const lines = rows.map((r) => String(Object.values(r)[0] ?? ''));
  const f = new Found();
  if (!(lines.length === 1 && lines[0] === 'ok')) for (const line of lines) f.add(line.slice(0, 200));
  return f.result('integrity', 0);
};

export const CHECKS: ReadonlyArray<{ id: CheckId; run: Check; /** 只报告不修的：发现了隔一会儿复查一遍再定论 */ reportOnly: boolean }> = [
  { id: 'source-files', run: sourceFiles, reportOnly: true },
  { id: 'page-state', run: pageState, reportOnly: false },
  { id: 'aliases', run: aliases, reportOnly: true },
  { id: 'chunks', run: chunks, reportOnly: false },
  { id: 'topics', run: topics, reportOnly: true },
  { id: 'leftovers', run: leftovers, reportOnly: false },
  { id: 'git', run: gitCheck, reportOnly: false },
  { id: 'integrity', run: integrity, reportOnly: true },
];
