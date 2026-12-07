/**
 * 杀进程测试（架构方案 v2 任务 A3，不变量 4 的验收）：真起一个服务子进程，对四条最复杂的原子命令，
 * 在意图日志的每一次落盘之后（刚写完意图头、每做完一步、记下提交点、每做完一步收尾）SIGKILL 它，
 * 再在同一份数据上重启服务（启动时意图日志恢复），断言：
 *   1. 命令要么完整生效（= 不杀时跑完的样子），要么完全没发生（= 跑之前的样子）；杀得越晚，不会从「生效」退回「没发生」；
 *   2. 数据体检零不一致（含 git 工作区干净）；
 *   3. 没有残留的意图文件与临时文件。
 *
 * 比进程内的恢复测试（intentLog.test.ts）更接近真实崩溃：进程没机会跑 finally、关库、等 git。
 * 子进程见 fixtures/crashChild.ts；崩溃开关见 node/intentLog.ts 的 READING_TEST_INTENT_KILL_AT。
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { isWriteTempName } from '../node/doctor/index.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { seedLibrary, serviceOptions } from './fixtures/library.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(here, 'fixtures', 'crashChild.ts');
/** core 包目录：子进程从这里解析 tsx */
const PKG = path.resolve(here, '../../..');

interface Case {
  name: string;
  op: string;
  args: unknown;
  /** 发起方（默认 ui）；助手工具的用例用 agent */
  origin?: 'ui' | 'agent';
}

const CASES: Case[] = [
  {
    name: '主题改名（文件夹换名、全库 [[旧名]] 改链接、资料位置与分组表跟着改）',
    op: 'topics.rename',
    args: { topic: { rel: '认知科学/主题.md', topicId: 't1' }, newName: '认知心理学' },
  },
  {
    name: '文件挪动（一个子文件夹加一个有状态行的页面，挪到另一个主题）',
    op: 'files.move',
    args: { entries: [{ kind: 'folder', rel: '认知科学/笔记' }, { kind: 'page', rel: '认知科学/工作记忆.md' }], targetDir: '写作方法' },
  },
  {
    name: '删书（待整理里的资料真删：原文、库行、分块与全文检索、向量）',
    op: 'files.delete',
    args: { entries: [{ kind: 'book', rel: '待整理/第三本.pdf', bookId: 'b3' }], withContents: false },
  },
  {
    name: '资料归主题（原文从待整理挪进主题文件夹、库里位置跟着改）',
    op: 'files.move',
    args: { entries: [{ kind: 'book', rel: '待整理/另一本.pdf', bookId: 'b2' }], targetDir: '写作方法' },
  },
  // 任务 14b：助手工具在服务里执行，写入走同一套写入命令
  {
    name: '助手整页重写一页（tools.call edit_page，记成 AI 改的）',
    op: 'tools.call',
    args: { name: 'edit_page', args: { action: 'edit', title: '工作记忆', rewrite: true, new_text: '助手整页重写：容量约四块。' } },
    origin: 'agent',
  },
  {
    name: '助手删书（tools.call manage_files delete，待整理里的资料真删）',
    op: 'tools.call',
    args: { name: 'manage_files', args: { action: 'delete', items: ['待整理/第三本.pdf'] } },
    origin: 'agent',
  },
];

interface Dirs {
  base: string;
  dataDir: string;
  wikiRoot: string;
  pristineData: string;
  pristineWiki: string;
}

async function makeDirs(): Promise<Dirs> {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-crash-')));
  const dirs = {
    base,
    dataDir: path.join(base, 'data'),
    wikiRoot: path.join(base, 'wiki'),
    pristineData: path.join(base, 'pristine-data'),
    pristineWiki: path.join(base, 'pristine-wiki'),
  };
  await fs.mkdir(dirs.dataDir);
  await fs.mkdir(dirs.wikiRoot);
  await seedLibrary(dirs.dataDir, dirs.wikiRoot);
  await fs.cp(dirs.dataDir, dirs.pristineData, { recursive: true });
  await fs.cp(dirs.wikiRoot, dirs.pristineWiki, { recursive: true });
  return dirs;
}

/** 回到铺好时的样子（wiki 根的绝对路径记在库里，所以原地还原） */
async function reset(d: Dirs): Promise<void> {
  await fs.rm(d.dataDir, { recursive: true, force: true });
  await fs.rm(d.wikiRoot, { recursive: true, force: true });
  await fs.cp(d.pristineData, d.dataDir, { recursive: true });
  await fs.cp(d.pristineWiki, d.wikiRoot, { recursive: true });
}

interface ChildResult {
  completed: boolean;
  signal: NodeJS.Signals | null;
  code: number | null;
  stdout: string;
  stderr: string;
}

function runChild(d: Dirs, c: Case, killAt: number | null): Promise<ChildResult> {
  const env = { ...process.env };
  delete env.READING_TEST_INTENT_KILL_AT;
  if (killAt !== null) env.READING_TEST_INTENT_KILL_AT = String(killAt);
  return new Promise((resolve, reject) => {
    // 直接起 node（tsx 当加载器），不经 tsx 的包装进程：SIGKILL 落在服务进程本身
    const child = spawn(process.execPath, ['--import', 'tsx', CHILD, JSON.stringify({ dataDir: d.dataDir, op: c.op, args: c.args, origin: c.origin ?? 'ui' })], {
      cwd: PKG,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ completed: code === 0 && stdout.includes('COMPLETED'), signal, code, stdout, stderr }));
  });
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name === '.git') continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const inner = await listFiles(path.join(dir, e.name), rel);
      // 空文件夹也算现状（回滚要把建出来的文件夹撤掉）
      out.push(...(inner.length ? inner : [`${rel}/`]));
    } else out.push(rel);
  }
  return out.sort();
}

/** 数据的样子：wiki 文件与内容、几张相关表（去掉时间戳列）、git 工作区是否干净 */
async function snapshot(s: KnowledgeService, d: Dirs) {
  const files: Record<string, string> = {};
  for (const rel of await listFiles(d.wikiRoot)) {
    files[rel] = rel.endsWith('/') ? '' : await fs.readFile(path.join(d.wikiRoot, rel), 'utf8');
  }
  const db = s.repo.db;
  const countBy = (table: string) => db.select(`SELECT book_id, COUNT(*) AS n FROM ${table} GROUP BY book_id ORDER BY book_id`);
  return {
    files,
    books: await db.select('SELECT id, title, rel_path, file_path FROM books ORDER BY id'),
    topics: await db.select('SELECT id, name, source FROM topics ORDER BY id'),
    pageState: await db.select(
      // reviewed_at 是规划时的时刻，每次跑都不同：只比有没有
      'SELECT root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at IS NOT NULL AS reviewed FROM wiki_page_state ORDER BY root, rel',
    ),
    settings: await db.select("SELECT key, value FROM settings WHERE key LIKE 'wiki_%' ORDER BY key"),
    chunks: await countBy('paragraph_chunks'),
    fts: await countBy('chunk_fts'),
    vectors: await countBy('chunk_embeddings'),
    gitStatus: execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: d.wikiRoot, encoding: 'utf8' }).trim(),
  };
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;

async function leftovers(d: Dirs): Promise<string[]> {
  const intents = await fs.readdir(path.join(d.dataDir, 'service', 'intents')).catch(() => [] as string[]);
  const temps = (await listFiles(d.wikiRoot)).filter((rel) => isWriteTempName(rel.split('/').pop() ?? ''));
  return [...intents.map((n) => `intents/${n}`), ...temps];
}

/** 在当前数据上起服务（启动即恢复），拍照、体检，关掉 */
async function restartAndInspect(d: Dirs) {
  const s = await startKnowledgeService(serviceOptions(d.dataDir));
  try {
    await s.wiki.ready;
    const snap = await snapshot(s, d);
    const report = await s.doctor.run('test', { graceMs: 0, confirmDelayMs: 0, fullIntegrity: true, fix: false });
    return { snap, report };
  } finally {
    s.close();
  }
}

describe.concurrent('杀进程测试：原子命令在真实崩溃下成立', () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const d = await makeDirs();
      try {
        const { snap: before, report: clean } = await restartAndInspect(d);
        expect(clean.found).toBe(0);

        // 不杀，跑完的样子
        const full = await runChild(d, c, null);
        expect(full.completed, full.stderr).toBe(true);
        const { snap: after } = await restartAndInspect(d);
        expect(after).not.toEqual(before);
        expect(after.gitStatus).toBe('');

        // 第 k 次落盘后杀：k 从 0 起，直到命令在杀之前就跑完
        const outcomes: Array<'before' | 'after'> = [];
        for (let k = 0; k < 200; k++) {
          await reset(d);
          const r = await runChild(d, c, k);
          if (r.completed) break;
          expect(r.signal, `k=${k} 子进程没被杀掉而是：code ${r.code}\n${r.stderr}`).toBe('SIGKILL');
          const { snap, report } = await restartAndInspect(d);
          const which = JSON.stringify(snap) === JSON.stringify(before) ? 'before' : JSON.stringify(snap) === JSON.stringify(after) ? 'after' : null;
          if (which === null) {
            // 既不是没发生也不是全生效：打出和更近的那个的差别
            const near: Snapshot = snap.files[Object.keys(after.files)[0]] !== undefined ? after : before;
            expect(snap, `k=${k}：半生效`).toEqual(near);
          }
          outcomes.push(which!);
          expect(report.checks.filter((x) => x.found > 0 || x.status === 'error'), `k=${k} 体检`).toEqual([]);
          expect(await leftovers(d), `k=${k} 残留`).toEqual([]);
        }
        // 杀点覆盖到了提交点两边；越晚杀越不会退回「没发生」
        expect(outcomes.length).toBeGreaterThanOrEqual(3);
        expect(outcomes).toContain('before');
        expect(outcomes).toContain('after');
        expect(outcomes.indexOf('after')).toBe(outcomes.lastIndexOf('before') + 1);
      } finally {
        await fs.rm(d.base, { recursive: true, force: true });
      }
    }, 240_000);
  }
});
