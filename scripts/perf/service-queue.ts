/**
 * 知识库服务的排队场景（架构 v2 任务 B1）：服务里有大活在跑时，界面的小请求要等多久。
 *
 *   - searchOpenPage「全库检索中打开一页」：界面发一次不限书的 search.library（向量 + 全文 + 精排），
 *     检索没回来之前界面每 20ms 开一页（pages.get + pages.read + progress.get 轮着发）。
 *   - backupSaveProgress「备份中存进度」：每日备份（后台，VACUUM INTO）跑着，界面每 20ms 存一次阅读进度（progress.save）。
 *     另量一次手动备份（system.backup，界面发起）中存进度。
 *
 * 界面那一侧跑在单独的 worker 线程里（service-queue-client.mjs）：服务线程被同步活占着时，请求「进不了门」的那段也量得到。
 * 每个请求从 worker 发出到收到回执算一次延迟；预算（方案「服务进程的并发模型」）：交互请求排队等待 p95 ≤ 50ms。
 * 这些请求本身都是毫秒级，所以延迟 ≈ 排队等待。同时记服务探针（node/probe.ts）的事件循环最长延迟、仓储排队 p95、loop-stall。
 *
 * 数据：
 *   - 默认合成一份「真实库大小」的书库：--books 20 --chunks 1200（每段一条 1024 维向量 + 全文索引行），库约 120MB，
 *     对齐用户的 reading-sby.db（约 114MB）；wiki 用 pnpm perf 的固定测试库。检索的取向量与精排用假的 fetch，不联网。
 *   - --data-dir <数据目录>：用真实库。先 VACUUM INTO 拷一份库、把 wiki 根整个拷一份，库里的 wiki_root 改指拷贝，
 *     只在拷贝上跑（不迁移内容、不监听、不碰原目录）。数据目录里的库被别的进程开着也能拷（VACUUM INTO 只读）。
 *
 * 跑法：pnpm perf --only searchOpenPage,backupSaveProgress（不触发构建）；
 * 或单独：pnpm --filter @reading/core exec tsx ../../scripts/perf/service-queue.ts --rounds 3 [--data-dir ~/Library/...]
 * 结果以一行 JSON 打在 stdout 最后一行。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { MessageChannel, Worker } from 'node:worker_threads';

import { API_VERSION } from '../../packages/core/src/api/index.js';
import { validateArgs } from '../../packages/core/src/api/client.js';
import { fromMessagePort, memoryEndpointPair } from '../../packages/core/src/service/endpoint.js';
import { createPortApiClient } from '../../packages/core/src/service/portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../../packages/core/src/service/node/runtime.js';
import { runBackground } from '../../packages/core/src/service/node/callContext.js';
import { percentile } from '../../packages/core/src/service/node/probe.js';
import { f32ToBlob } from '../../packages/core/src/vector/index.js';
import { ftsTokenize } from '../../packages/core/src/fts/index.js';
import { dbPath } from '../../packages/core/src/paths.js';
// @ts-expect-error 固定测试库是 .mjs
import { buildFixture } from './fixture.mjs';

const argv = process.argv.slice(2);
const opt = (n: string, d: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const ROUNDS = Number(opt('rounds', '3'));
const WORK = opt('work', path.join(os.tmpdir(), 'reading-perf-queue'));
const BOOKS = Number(opt('books', '20'));
const CHUNKS = Number(opt('chunks', '1200'));
const REAL = opt('data-dir', '');
/** 只跑这几段（idle,search,daily,manual），调试用 */
const ONLY = new Set(opt('only', 'idle,search,daily,manual').split(','));
const INTERVAL_MS = 20;
const DIM = 1024;
/** 假的取向量 / 精排各自的网络耗时（异步等待，不占线程） */
const FAKE_NET_MS = 80;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r1 = (n: number) => Math.round(n * 10) / 10;
const log = (...a: unknown[]) => console.error('[service-queue]', ...a);

// ── 假网络：检索要的 query 向量与精排 ──
function randomVec(seed: number): number[] {
  let x = seed || 1;
  const v = new Array<number>(DIM);
  for (let i = 0; i < DIM; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    v[i] = x / 0x7fffffff - 0.5;
  }
  return v;
}
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  await sleep(FAKE_NET_MS);
  const u = String(url);
  const body = JSON.parse(String(init?.body ?? '{}')) as { input?: string | string[]; documents?: string[] };
  if (u.endsWith('/embeddings')) {
    const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ''];
    return new Response(JSON.stringify({ data: inputs.map((_, i) => ({ index: i, embedding: randomVec(i + 7) })) }));
  }
  if (u.endsWith('/rerank')) {
    return new Response(JSON.stringify({ results: (body.documents ?? []).map((_, i) => ({ index: i, relevance_score: 1 / (i + 1) })) }));
  }
  return new Response('{}', { status: 404 });
}) as typeof fetch;

// ── 数据 ──
const SENTENCE = '这是一段模拟书里正文的文字，讲的是认知、记忆与学习的关系，夹着 English terms like retrieval practice。';

async function syntheticLibrary(svc: KnowledgeService): Promise<void> {
  const now = Date.now();
  await svc.repo.exclusive(async (ex) => {
    await ex.execute('BEGIN');
    for (let b = 0; b < BOOKS; b++) {
      const bookId = `perf-book-${b}`;
      await ex.execute('INSERT INTO books (id, file_path, title, language, format, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
        bookId, `/perf/book-${b}.epub`, `性能测试书 ${b}`, 'zh', 'epub', now,
      ]);
      await ex.execute(
        "INSERT INTO mm_book_status (book_id, phase1_done, embedding_status, created_at, updated_at) VALUES (?, 1, 'done', ?, ?)",
        [bookId, now, now],
      );
      const chapters = 20;
      for (let c = 0; c < chapters; c++) {
        await ex.execute('INSERT INTO chapter_chunks (id, book_id, chapter_href, chapter_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
          `${bookId}-c${c}`, bookId, `ch${c}.xhtml`, `第 ${c + 1} 章`, now, now,
        ]);
      }
      for (let k = 0; k < CHUNKS; k++) {
        const id = `${bookId}-p${k}`;
        const text = `${SENTENCE.repeat(3)} 段 ${k}`;
        await ex.execute('INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, char_count, seq) VALUES (?, ?, ?, ?, ?, ?)', [
          id, bookId, `${bookId}-c${k % chapters}`, text, text.length, k,
        ]);
        await ex.execute('INSERT INTO chunk_embeddings (chunk_id, book_id, embedding, dim, model, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
          id, bookId, f32ToBlob(randomVec(b * 100_000 + k + 1)), DIM, 'BAAI/bge-m3', now,
        ]);
        await ex.execute('INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?, ?, ?)', [ftsTokenize(text), id, bookId]);
      }
    }
    await ex.execute('COMMIT');
  });
}

interface Prepared {
  dataDir: string;
  dbFile: string;
  pageRels: string[];
  bookIds: string[];
  dbMB: number;
}

async function prepare(dir: string): Promise<Prepared> {
  await fs.rm(dir, { recursive: true, force: true });
  let dataDir: string;
  let dbFile: string;
  if (REAL) {
    // 真实库：只读拷一份库，wiki 根整个拷一份，改指拷贝
    dataDir = path.join(dir, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    dbFile = dbPath(dataDir);
    const src = new DatabaseSync(dbPath(REAL), { readOnly: true });
    src.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`);
    src.close();
    const db = new DatabaseSync(dbFile);
    const row = db.prepare("SELECT value FROM settings WHERE key = 'wiki_root'").get() as { value?: string } | undefined;
    let root = row?.value ?? null;
    try {
      root = root ? (JSON.parse(root) as string) : null;
    } catch {
      /* 老库里是原文 */
    }
    if (root) {
      const copy = path.join(dir, 'wiki');
      await fs.cp(root, copy, { recursive: true, filter: (s) => !s.includes(`${path.sep}.git${path.sep}`) && !s.endsWith(`${path.sep}.git`) });
      db.prepare("UPDATE settings SET value = ? WHERE key = 'wiki_root'").run(row!.value!.startsWith('"') ? JSON.stringify(copy) : copy);
    }
    db.close();
  } else {
    const fx = await buildFixture(path.join(dir, 'fx'));
    dataDir = fx.dataDir;
    dbFile = dbPath(dataDir);
    const first = await startKnowledgeService({ appVersion: 'perf', dataDir, dbFile, wikiIndex: { watch: false }, probe: false, doctor: false, lock: false });
    await first.repo.db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [fx.wikiRoot]);
    await first.repo.db.execute("INSERT INTO settings (key, value) VALUES ('siliconflow_proxy_token', 'perf')");
    await first.wiki.ready;
    log(`合成书库：${BOOKS} 本 × ${CHUNKS} 段…`);
    await syntheticLibrary(first);
    await first.migrator.idle?.();
    first.close();
  }
  const dbMB = r1((await fs.stat(dbFile)).size / 2 ** 20);
  return { dataDir, dbFile, pageRels: [], bookIds: [], dbMB };
}

// ── 一轮 ──
interface Window {
  latencies: Array<{ op: string; ms: number; ok: boolean }>;
}

function summarizeLat(lat: Window['latencies']) {
  const ms = lat.map((l) => l.ms);
  const byOp: Record<string, number> = {};
  for (const op of new Set(lat.map((l) => l.op))) byOp[op] = r1(percentile(lat.filter((l) => l.op === op).map((l) => l.ms), 95));
  return { n: ms.length, p50: r1(percentile(ms, 50)), p95: r1(percentile(ms, 95)), max: r1(Math.max(0, ...ms)), failed: lat.filter((l) => !l.ok).length, p95ByOp: byOp };
}

async function round(dir: string) {
  const prep = await prepare(dir);
  const notes: Array<Record<string, unknown>> = [];
  const diag = { write: async (r: Record<string, unknown>) => void notes.push(r), writeSync: () => {}, flush: async () => {} };
  const svc = await startKnowledgeService({
    appVersion: 'perf',
    dataDir: prep.dataDir,
    dbFile: prep.dbFile,
    diag: diag as never,
    wikiIndex: { watch: false },
    contentMigrations: !REAL,
    doctor: false,
    backups: { daily: false },
    lock: false,
  });
  await svc.wiki.ready;
  await svc.migrator.idle?.();

  // 主线程的界面客户端（发大活用）
  const [a, b] = memoryEndpointPair();
  svc.server.connect(a, 'ui');
  const ui = createPortApiClient({ origin: 'ui', connectTimeoutMs: 2000, validate: validateArgs });
  ui.attach(b);

  // worker 里的界面客户端（发小请求、量延迟）
  const { port1, port2 } = new MessageChannel();
  svc.server.connect(fromMessagePort(port1 as never), 'ui');
  const worker = new Worker(new URL('./service-queue-client.mjs', import.meta.url), {
    workerData: { port: port2, apiVersion: API_VERSION },
    transferList: [port2],
  });
  worker.on('error', (e) => {
    console.error('[service-queue] worker 出错', e);
    process.exit(1);
  });
  const fromWorker = () => new Promise<any>((r) => worker.once('message', r));
  await fromWorker(); // started

  const snapshot = (await ui.call('pages.snapshot', {})) as { pages: Array<{ rel: string }> };
  const rels = snapshot.pages.map((p) => p.rel).filter((r) => r.endsWith('.md'));
  const books = (await ui.call('books.list', {})) as Array<{ id: string }>;
  const bookId = books[0]?.id;
  if (!bookId || rels.length === 0) throw new Error(`库里没有书或页（书 ${books.length}，页 ${rels.length}）`);
  const openPageOps = rels.slice(0, 30).flatMap((rel) => [
    { op: 'pages.get', args: { rel } },
    { op: 'pages.read', args: { rel } },
    { op: 'progress.get', args: { bookId } },
  ]);
  let pct = 0;
  const saveOps = Array.from({ length: 50 }, () => ({
    op: 'progress.save',
    args: { bookId, progressPercent: (pct = (pct + 1) % 100), currentChapter: null, lastReadAt: Date.now(), position: null },
  }));

  async function underLoad(ops: unknown[], work: () => Promise<unknown>) {
    notes.length = 0;
    svc.probe!.flush();
    worker.postMessage({ cmd: 'load', ops, intervalMs: INTERVAL_MS });
    await sleep(INTERVAL_MS * 2);
    const t0 = performance.now();
    await work();
    const workMs = performance.now() - t0;
    worker.postMessage({ cmd: 'stop' });
    const { latencies } = (await fromWorker()) as Window;
    const probe = svc.probe!.flush();
    const stalls = notes.filter((n) => n.kind === 'loop-stall');
    const holds = notes.filter((n) => n.kind === 'queue-hold');
    return {
      workMs: r1(workMs),
      lat: summarizeLat(latencies),
      loopMax: probe.loopMax,
      loopP99: probe.loopP99,
      repoWaitP95: probe.interactive.waitP95,
      taskMax: probe.taskMax,
      taskMaxOp: probe.taskMaxOp,
      stalls: stalls.length,
      stallMax: Math.max(0, ...stalls.map((s) => s.ms as number)),
      holdsTop: holds
        .sort((x, y) => (y.ms as number) - (x.ms as number))
        .slice(0, 3)
        .map((h) => `${h.name}:${h.ms}`),
    };
  }

  // 空闲基线
  const skip = { skipped: true };
  const idle = ONLY.has('idle') ? await underLoad(openPageOps, () => sleep(1000)) : skip;
  // 全库检索中开页：连搜 3 次
  const search = !ONLY.has('search') ? skip : await underLoad(openPageOps, async () => {
    for (const q of ['记忆与学习的关系', 'retrieval practice', '认知']) await ui.call('search.library', { query: q });
  });
  // 每日备份（后台）中存进度
  const daily = !ONLY.has('daily') ? skip : await underLoad(saveOps, () => runBackground('backup.daily', () => svc.dailyBackup.runOnce()));
  // 手动备份（界面发起）中存进度
  const manual = !ONLY.has('manual') ? skip : await underLoad(saveOps, () => ui.call('system.backup', {}));

  await worker.terminate();
  ui.close?.();
  svc.close();
  return { dbMB: prep.dbMB, pages: rels.length, books: books.length, idle, search, daily, manual };
}

async function main() {
  const rounds = [];
  for (let r = 0; r < ROUNDS; r++) {
    log(`第 ${r + 1}/${ROUNDS} 轮…`);
    rounds.push(await round(path.join(WORK, `r${r}`)));
  }
  await fs.rm(WORK, { recursive: true, force: true });
  console.log(JSON.stringify({ real: Boolean(REAL), intervalMs: INTERVAL_MS, rounds }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
