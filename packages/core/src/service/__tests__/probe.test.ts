import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { validateArgs } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { interactiveCall, runBackground, runInCall } from '../node/callContext.js';
import { BACKGROUND_MAX_WAIT_MS, openRepository, type RepoTaskRecord } from '../node/repository.js';
import { ServiceProbe, percentile } from '../node/probe.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import type { DiagRecord } from '../node/diagLog.js';

const busyWait = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* 占着线程 */
  }
};

describe('仓储队列分两级', () => {
  it('交互请求插到排着的后台任务前面，同一级内先来先跑', async () => {
    const tasks: RepoTaskRecord[] = [];
    const repo = openRepository({ file: ':memory:', onTask: (r) => tasks.push(r) });
    const order: string[] = [];
    const run = (label: string) => async () => {
      order.push(label);
    };
    // 先占住队列，再排三个后台、两个交互
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holding = runBackground('hold', () => repo.exclusive(() => gate));
    const all = [
      runBackground('bg', () => repo.exclusive(run('bg1'))),
      runBackground('bg', () => repo.exclusive(run('bg2'))),
      runInCall(interactiveCall('pages.get'), () => repo.exclusive(run('ui1'))),
      runBackground('bg', () => repo.exclusive(run('bg3'))),
      runInCall(interactiveCall('progress.save'), () => repo.exclusive(run('ui2'))),
    ];
    await new Promise((r) => setTimeout(r, 5));
    release();
    await holding;
    await Promise.all(all);
    expect(order).toEqual(['ui1', 'ui2', 'bg1', 'bg2', 'bg3']);
    expect(tasks.find((t) => t.op === 'pages.get')?.lane).toBe('interactive');
    expect(tasks.find((t) => t.op === 'bg')?.lane).toBe('background');
    repo.close();
  });

  it('没有上下文的访问按后台算；排队与执行时间记到所属调用名下', async () => {
    const tasks: RepoTaskRecord[] = [];
    const repo = openRepository({ file: ':memory:', onTask: (r) => tasks.push(r) });
    await repo.db.select('SELECT 1');
    expect(tasks[0]).toMatchObject({ op: 'unscoped', lane: 'background' });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holding = repo.exclusive(() => gate);
    await new Promise((r) => setTimeout(r, 0)); // 让它先开跑（同一轮里排进来的交互会插到它前面）
    const stats = interactiveCall('pages.get');
    const q = runInCall(stats, () => repo.db.select('SELECT 1'));
    await new Promise((r) => setTimeout(r, 30));
    release();
    await Promise.all([holding, q]);
    expect(stats.queueMs).toBeGreaterThanOrEqual(25);
    expect(stats.dbMs).toBeGreaterThanOrEqual(0);
    repo.close();
  });

  it('后台任务等太久就不再让（防饿死）', async () => {
    const repo = openRepository({ file: ':memory:' });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holding = repo.exclusive(() => gate);
    await new Promise((r) => setTimeout(r, 0));
    const bg = runBackground('bg', () => repo.exclusive(async () => void order.push('bg')));
    // 后台已经等了超过上限之后才来的交互请求排在它后面
    await new Promise((r) => setTimeout(r, BACKGROUND_MAX_WAIT_MS + 20));
    const ui = runInCall(interactiveCall('pages.get'), () => repo.exclusive(async () => void order.push('ui')));
    release();
    await Promise.all([holding, bg, ui]);
    expect(order).toEqual(['bg', 'ui']);
    repo.close();
  });

  it('任务里抛错只拒绝它自己，队列照常往下走；关库后排着的任务报错', async () => {
    const repo = openRepository({ file: ':memory:' });
    await expect(repo.db.select('SELECT * FROM no_such_table')).rejects.toThrow();
    await expect(repo.db.select<Array<{ n: number }>>('SELECT 1 AS n')).resolves.toEqual([{ n: 1 }]);
    const p = repo.db.select('SELECT 1');
    repo.close();
    await expect(p).rejects.toThrow('数据库已关闭');
  });
});

describe('ServiceProbe', () => {
  const probes: ServiceProbe[] = [];
  afterEach(() => {
    for (const p of probes.splice(0)) p.close();
  });
  const make = (notes: DiagRecord[]) => {
    const p = new ServiceProbe({ note: (r) => notes.push(r), timers: false });
    probes.push(p);
    return p;
  };

  it('percentile 按就近秩取', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5], 95)).toBe(5);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95)).toBe(95);
  });

  it('窗口汇总请求的排队等待与后台等待；没有活动的窗口不写日志', () => {
    const notes: DiagRecord[] = [];
    const p = make(notes);
    expect(p.flush().interactive.n).toBe(0);
    expect(notes).toHaveLength(0);

    for (let i = 0; i < 20; i++) p.end(p.begin('pages.get'), i, i + 1);
    p.task({ op: 'backup.daily', lane: 'background', waitMs: 7, execMs: 3 });
    const w = p.flush();
    expect(w.interactive).toMatchObject({ n: 20, waitP95: 18, waitMax: 19, msP95: 19 });
    expect(w.background).toMatchObject({ n: 1, waitP95: 7 });
    expect(notes.filter((n) => n.kind === 'service-health')).toHaveLength(1);
    // 清零了
    expect(p.flush().interactive.n).toBe(0);
  });

  it('占着队列的大活记 queue-hold；心跳迟到记 loop-stall，带在跑的请求和刚跑完的最长任务', () => {
    const notes: DiagRecord[] = [];
    const p = make(notes);
    const token = p.begin('pages.get');
    p.task({ op: 'system.backup', lane: 'interactive', waitMs: 0, execMs: 480 });
    p.task({ op: 'pages.get', lane: 'interactive', waitMs: 470, execMs: 1 });
    expect(notes).toContainEqual({ kind: 'queue-hold', name: 'system.backup', lane: 'interactive', waitMs: 0, ms: 480 });

    const now = performance.now();
    p.tick(now + 50); // 准点
    expect(notes.some((n) => n.kind === 'loop-stall')).toBe(false);
    p.task({ op: 'search.library', lane: 'interactive', waitMs: 0, execMs: 300 });
    p.tick(now + 50 + 50 + 300); // 迟到 300ms
    const stall = notes.find((n) => n.kind === 'loop-stall');
    expect(stall).toMatchObject({ ms: 300, ops: ['pages.get'], task: 'search.library', taskMs: 300 });
    p.end(token, 470, 471);
  });

  it('真占住线程时直方图量得到', async () => {
    const p = make([]);
    await new Promise((r) => setTimeout(r, 60));
    busyWait(150);
    await new Promise((r) => setTimeout(r, 60));
    expect(p.flush().loopMax).toBeGreaterThanOrEqual(100);
  });
});

describe('服务接上探针', () => {
  let dataDir: string;
  let svc: KnowledgeService;
  afterEach(async () => {
    svc?.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('请求按交互排队，后台占着队列时记 call-queued（带排队与执行拆分）', async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-probe-'));
    const notes: DiagRecord[] = [];
    const diag = { write: async (r: DiagRecord) => void notes.push(r), flush: async () => {} };
    svc = await startKnowledgeService({
      appVersion: '9.9.9',
      dataDir,
      dbFile: ':memory:',
      diag: diag as never,
      probe: { timers: false },
      contentMigrations: false,
      doctor: false,
      wikiIndex: { watch: false },
    });
    await svc.wiki.ready;
    const [a, b] = memoryEndpointPair();
    svc.server.connect(a, 'ui');
    const client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500, validate: validateArgs });
    client.attach(b);
    await client.call('settings.get', { key: 'ui_language' });

    // 后台占住仓储 150ms（像一次整库备份），期间来一个界面请求
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holding = runBackground('backup.daily', () => svc.repo.exclusive(() => gate));
    const call = client.call('settings.get', { key: 'ui_language' });
    await new Promise((r) => setTimeout(r, 150));
    release();
    await Promise.all([holding, call]);

    const queued = notes.find((n) => n.kind === 'call-queued');
    expect(queued).toMatchObject({ name: 'settings.get', origin: 'ui' });
    expect(queued!.queueMs as number).toBeGreaterThanOrEqual(100);
    expect(notes).toContainEqual(expect.objectContaining({ kind: 'queue-hold', name: 'backup.daily', lane: 'background' }));
    const w = svc.probe!.flush();
    expect(w.interactive.n).toBeGreaterThanOrEqual(2);
    expect(w.interactive.waitMax).toBeGreaterThanOrEqual(100);
    client.close?.();
  });
});
