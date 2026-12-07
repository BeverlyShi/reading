// @vitest-environment node
/**
 * 后台任务登记（任务 B3）：进度与结局发 job 变更、jobs.list 的顺序与裁剪、取消、重启后没跑完的记失败。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChangeBus, type ChangeMessage } from '../../api/index.js';
import type { JobState } from '../../api/schema.js';
import { FINISHED_KEEP, INTERRUPTED_ERROR, JobRegistry } from '../node/jobs.js';
import { validateArgs } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

function connect(s: KnowledgeService) {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, 'ui');
  const client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-jobs-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function busWithLog(): { bus: ChangeBus; jobs: () => JobState[] } {
  const bus = new ChangeBus('t');
  const seen: ChangeMessage[] = [];
  bus.subscribe((m) => seen.push(m));
  return {
    bus,
    jobs: () =>
      seen
        .flatMap((m) => (m.type === 'changes' ? m.changes : []))
        .filter((c): c is Extract<typeof c, { entity: 'job' }> => c.entity === 'job')
        .map((c) => c.data),
  };
}

describe('JobRegistry', () => {
  it('开始、进度、完成都发 job 变更；同样的进度不重复发；结束后再报进度不理', () => {
    const { bus, jobs } = busWithLog();
    const reg = new JobRegistry({ bus, file: null });
    const h = reg.start('backup', null, { label: '备份中', progress: 0 });
    h.update({ progress: 0.5 });
    h.update({ progress: 0.5 });
    h.update({ progress: 7 });
    h.done('备份完成');
    h.update({ progress: 0.2 });
    expect(jobs().map((j) => [j.phase, j.progress, j.label])).toEqual([
      ['running', 0, '备份中'],
      ['running', 0.5, '备份中'],
      ['running', 1, '备份中'],
      ['done', 1, '备份完成'],
    ]);
    expect(reg.get(h.jobId)).toMatchObject({ phase: 'done' });
  });

  it('run：正常返回记 done，抛错记 failed（错误照抛），中止后抛错记 cancelled', async () => {
    const reg = new JobRegistry({ bus: new ChangeBus('t'), file: null });
    expect(await reg.run('backup', null, async () => 42, { doneLabel: (n) => `得 ${n}` })).toBe(42);
    await expect(reg.run('indexing', 'b1', async () => { throw new Error('坏了'); })).rejects.toThrow('坏了');
    let id = '';
    const cancelled = reg.run('indexing', 'b2', (signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    id = reg.list().find((j) => j.subject === 'b2')!.jobId;
    reg.cancel(id);
    await expect(cancelled).rejects.toThrow('aborted');
    const byKind = Object.fromEntries(reg.list().map((j) => [j.subject ?? j.kind, j]));
    expect(byKind.backup).toMatchObject({ phase: 'done', label: '得 42' });
    expect(byKind.b1).toMatchObject({ phase: 'failed', error: '坏了' });
    expect(byKind.b2).toMatchObject({ phase: 'cancelled' });
  });

  it('不可取消的回 precondition_failed；不存在的 not_found', () => {
    const reg = new JobRegistry({ bus: new ChangeBus('t'), file: null });
    const h = reg.start('backup', null, { cancellable: false });
    expect(() => reg.cancel(h.jobId)).toThrow(expect.objectContaining({ code: 'precondition_failed' }));
    expect(h.signal.aborted).toBe(false);
    expect(() => reg.cancel('nope')).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('list：进行中的在前；结束的超过条数、超过一天就裁掉', () => {
    let t = 1_000_000;
    const reg = new JobRegistry({ bus: new ChangeBus('t'), file: null, now: () => t });
    const old = reg.start('backup', 'old');
    old.done();
    t += 25 * 60 * 60_000;
    for (let i = 0; i < FINISHED_KEEP + 5; i++) {
      t += 1;
      reg.start('backup', `f${i}`).done();
    }
    t += 1;
    reg.start('transcribe', 'live');
    const list = reg.list();
    expect(list[0]).toMatchObject({ subject: 'live', phase: 'running' });
    expect(list).toHaveLength(FINISHED_KEEP + 1);
    expect(list.some((j) => j.subject === 'old')).toBe(false);
    expect(list[1].subject).toBe(`f${FINISHED_KEEP + 4}`);
  });

  it('落盘后重启：上次没跑完的记成失败（服务重启），结束的照留', async () => {
    const file = path.join(dir, 'service', 'jobs.json');
    const a = new JobRegistry({ bus: new ChangeBus('a'), file });
    a.start('transcribe', 'b1', { label: '云端识别中…' });
    a.start('backup', null).done();
    await a.close();

    const b = new JobRegistry({ bus: new ChangeBus('b'), file });
    const interrupted = await b.load();
    expect(interrupted).toEqual([expect.objectContaining({ kind: 'transcribe', subject: 'b1', phase: 'failed', error: INTERRUPTED_ERROR })]);
    expect(b.list().map((j) => [j.kind, j.phase])).toEqual(
      expect.arrayContaining([['transcribe', 'failed'], ['backup', 'done']]),
    );
    // 记成失败这一改也落了盘：再起一次不会重复报
    await b.close();
    const c = new JobRegistry({ bus: new ChangeBus('c'), file });
    expect(await c.load()).toEqual([]);
  });

  it('文件坏了当空的', async () => {
    const file = path.join(dir, 'jobs.json');
    await fs.writeFile(file, '{坏');
    const reg = new JobRegistry({ bus: new ChangeBus('t'), file });
    expect(await reg.load()).toEqual([]);
    expect(reg.list()).toEqual([]);
  });
});

describe('服务里的 jobs.*', () => {
  it('system.backup 与每日备份登记成不可取消的 backup 任务；重启后 jobs.list 看得到上次没跑完的转写', async () => {
    const dbFile = path.join(dir, 'reading-sby.db');
    const opts = { appVersion: '9.9.9', dataDir: dir, dbFile, contentMigrations: false, wikiIndex: { watch: false }, doctor: false as const, backups: { daily: false } };
    const s1 = await startKnowledgeService(opts);
    const client = connect(s1);
    await client.call('system.backup', {});
    await s1.dailyBackup.runOnce();
    const backups = (await client.call('jobs.list', {})).filter((j) => j.kind === 'backup');
    expect(backups.map((j) => j.phase)).toEqual(['done', 'done']);
    // 已结束：取消什么都不做
    s1.jobs.start('transcribe', 'a1');
    await s1.settle();
    s1.close();
    await s1.jobs.close();

    const s2 = await startKnowledgeService(opts);
    try {
      expect(s2.jobs.list().find((j) => j.kind === 'transcribe')).toMatchObject({ subject: 'a1', phase: 'failed', error: INTERRUPTED_ERROR });
    } finally {
      await s2.settle();
      s2.close();
    }
  });
});
