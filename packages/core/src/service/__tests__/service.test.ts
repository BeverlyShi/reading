import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { API_VERSION, ChangeBus, validateArgs, type ChangeMessage } from '../../api/index.js';
import { ApiError } from '../../api/protocol.js';
import { createBridgeApiClient } from '../bridgeClient.js';
import { toEnvelope } from '../envelope.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { ServiceServer } from '../server.js';
import { decodeSetting, encodeSetting } from '../settings.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { openRepository, rewritePlaceholders } from '../node/repository.js';
import { DiagLog } from '../node/diagLog.js';
import { latestSchemaVersion } from '../../db/node.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

let dataDir: string;
let svc: KnowledgeService;

let diag: DiagLog;
async function start(extra: Partial<Parameters<typeof startKnowledgeService>[0]> = {}): Promise<KnowledgeService> {
  diag = new DiagLog({ dir: path.join(dataDir, 'logs') });
  const s = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: ':memory:', diag, ...extra });
  return s;
}

function connect(s: KnowledgeService, origin: 'ui' | 'mcp' | 'service' = 'ui') {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-test-'));
  svc = await start();
});
afterEach(async () => {
  svc.close();
  // 诊断日志是异步追加的：写完再删目录
  await diag.flush();
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('握手与调用', () => {
  it('握手拿到 seq 与实例号；settings 写读往返，写入推一批 setting 变更（带发起方与请求 id）', async () => {
    const client = connect(svc);
    const ack = await client.ready();
    expect(ack.instance).toBe(svc.bus.instance);
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));

    await client.call('settings.set', { key: 'reader_font_size', value: 18 });
    expect(await client.call('settings.get', { key: 'reader_font_size' })).toBe(18);
    await client.call('settings.set', { key: 'wiki_root', value: '/Users/x/wiki' });
    expect(await client.call('settings.getMany', { keys: ['wiki_root', 'ui_language'] })).toEqual({
      wiki_root: '/Users/x/wiki',
      ui_language: null,
    });
    await tick();
    // 换了 wiki 根：wiki 索引跟着换根（这里的根不存在，索引清空）并发 resync(wiki)
    await svc.wiki.ready;
    await tick();
    const batches = () => seen.filter((m) => m.type === 'changes');
    expect(batches()).toHaveLength(2);
    expect(seen.some((m) => m.type === 'resync' && m.scope === 'wiki')).toBe(true);
    const first = seen[0];
    expect(first.type).toBe('changes');
    if (first.type === 'changes') {
      expect(first.origin).toBe('ui');
      expect(first.requestId).toEqual(expect.any(Number));
      expect(first.changes).toEqual([{ entity: 'setting', op: 'upsert', key: 'reader_font_size', value: 18 }]);
      expect(first.seq).toBe(ack.seq + 1);
    }

    // 删一个没设过的：不发变更；删设过的：发 remove
    await client.call('settings.remove', { key: 'daily_goal_minutes' });
    await client.call('settings.remove', { key: 'reader_font_size' });
    await tick();
    expect(batches()).toHaveLength(3);
    expect(await client.call('settings.get', { key: 'reader_font_size' })).toBeNull();
  });

  it('老写法存的设置原样读得出，不合 schema 的当没设过', async () => {
    const ex = svc.repo.db;
    const put = (k: string, v: string) => ex.execute('INSERT INTO settings (key, value) VALUES (?, ?)', [k, v]);
    await put('reader_font_size', '16');
    await put('library_group_mode', 'flat');
    await put('library_collapsed_topics', '["a","__none__"]');
    await put('transcribe_cleanup', 'true');
    await put('transcript_pos:book1', '12345');
    await put('ui_language', 'fr');
    const client = connect(svc);
    expect(
      await client.call('settings.getMany', {
        keys: ['reader_font_size', 'library_group_mode', 'library_collapsed_topics', 'transcribe_cleanup', 'transcript_pos:book1', 'ui_language'],
      }),
    ).toEqual({
      reader_font_size: 16,
      library_group_mode: 'flat',
      library_collapsed_topics: ['a', '__none__'],
      transcribe_cleanup: true,
      'transcript_pos:book1': 12345,
      ui_language: null,
    });
    // 编码与老写法同形
    expect(encodeSetting(16)).toBe('16');
    expect(encodeSetting(true)).toBe('true');
    expect(encodeSetting('flat')).toBe('flat');
    expect(decodeSetting('reader_font_family', '16')).toBe('16');
    expect(decodeSetting('reader_placement', '{"mode":"float"}')).toEqual({ mode: 'float' });
  });

  it('角色与参数校验在服务端：mcp 不能写设置，未登记的键 invalid_args', async () => {
    const mcp = connect(svc, 'mcp');
    await expect(mcp.request('settings.set', { key: 'wiki_root', value: '/x' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(mcp.request('settings.get', { key: 'nope' })).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(mcp.request('pages.create', { kind: 'output', body: '' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(mcp.request('jobs.list', {})).resolves.toEqual([]);
    await expect(mcp.request('x.sql.select', { sql: 'SELECT 1' })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('system.info 与 system.backup', async () => {
    const client = connect(svc);
    const info = await client.call('system.info', {});
    expect(info).toMatchObject({ apiVersion: API_VERSION, appVersion: '9.9.9', wikiRoot: null, uiLanguage: 'zh', ready: true });
    expect(info.dbVersion).toBe(latestSchemaVersion());
    // 启动时迁好了：记了一笔
    await diag.flush();
    const text = (await Promise.all((await diag.list()).map((n) => fs.readFile(path.join(diag.dir, n), 'utf8')))).join('');
    expect(text).toContain('"kind":"schema-migrated","from":0');
  });

  it('版本不兼容：握手被拒，排着的调用收到 version_mismatch', async () => {
    const [a, b] = memoryEndpointPair();
    svc.server.connect(a, 'ui');
    const client = createPortApiClient({ origin: 'ui', apiVersion: '2.0.0', connectTimeoutMs: 500 });
    client.attach(b);
    await expect(client.ready()).rejects.toMatchObject({ code: 'version_mismatch' });
  });
});

describe('界面删裸 SQL 通道后补的操作（架构 v2 任务 B5）', () => {
  it('settings.legacy*：白名单内的老行可读写删，其余键拒绝，只给界面', async () => {
    const ui = connect(svc);
    expect(await ui.call('settings.legacyGet', { key: 'wiki_layout_v2_done:/w' })).toBeNull();
    await ui.call('settings.legacySet', { key: 'wiki_layout_v2_done:/w', value: '123' });
    expect(await ui.call('settings.legacyGet', { key: 'wiki_layout_v2_done:/w' })).toBe('123');
    await ui.call('settings.legacyRemove', { key: 'wiki_layout_v2_done:/w' });
    expect(await ui.call('settings.legacyGet', { key: 'wiki_layout_v2_done:/w' })).toBeNull();
    await expect(ui.call('settings.legacySet', { key: 'wiki_root', value: '/x' })).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(ui.call('settings.legacySet', { key: 'wiki_layout_v2_done:', value: 'x' })).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(connect(svc, 'mcp').call('settings.legacyGet', { key: 'deepseek_api_key' })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('books.delete：删掉库里的行并发 book remove', async () => {
    await svc.repo.db.execute("INSERT INTO books (id, file_path, title, created_at, format) VALUES ('d1', '/x/a.pdf', 'A', 0, 'pdf')");
    const ui = connect(svc);
    const batches: ChangeMessage[] = [];
    ui.onChange((m) => batches.push(m));
    expect(await ui.call('books.delete', { id: 'd1' })).toEqual({ degradedPages: 0 });
    expect(await svc.repo.db.select("SELECT id FROM books WHERE id = 'd1'")).toEqual([]);
    expect(batches.some((m) => m.type === 'changes' && m.changes.some((c) => c.entity === 'book' && c.op === 'remove' && c.key === 'd1'))).toBe(true);
  });
});

describe('过渡期老通道', () => {
  it('裸 SQL（$1 占位符）与原 Tauri 数据命令', async () => {
    const client = connect(svc);
    expect(await client.request('x.sql.load', { url: 'sqlite:reading-sby.db' })).toBe(true);
    await client.request('x.sql.execute', { sql: 'INSERT INTO settings (key, value) VALUES ($1, $2)', params: ['k1', 'v1'] });
    expect(await client.request('x.sql.select', { sql: 'SELECT value FROM settings WHERE key = $1', params: ['k1'] })).toEqual([
      { value: 'v1' },
    ]);
    // 批写：CAS 不中整批回滚
    await expect(
      client.request('x.cmd', {
        cmd: 'db_execute_batch',
        args: {
          statements: [
            { sql: 'INSERT INTO settings (key, value) VALUES (?, ?)', params: ['k2', 'v2'] },
            { sql: 'UPDATE settings SET value = ? WHERE key = ?', params: ['x', 'missing'], expected_rows: 1 },
          ],
        },
      }),
    ).rejects.toThrow(/CAS/);
    expect(await client.request('x.sql.select', { sql: "SELECT COUNT(*) AS n FROM settings WHERE key = 'k2'" })).toEqual([{ n: 0 }]);
    await expect(client.request('x.cmd', { cmd: 'wiki_read_file', args: {} })).rejects.toMatchObject({ code: 'unknown_op' });
  });

  it('rewritePlaceholders 跳过引号里的 $', () => {
    expect(rewritePlaceholders("SELECT '$1', $1, \"$2\" FROM t WHERE a = $2")).toBe("SELECT '$1', ?1, \"$2\" FROM t WHERE a = ?2");
  });

  it('文件库可以备份', async () => {
    const repo = openRepository({ file: path.join(dataDir, 'a.db'), backupDir: path.join(dataDir, 'bk') });
    await repo.db.execute('CREATE TABLE t (x)');
    const file = await repo.backup();
    expect((await fs.stat(file)).size).toBeGreaterThan(0);
    repo.close();
  });
});

describe('连接生命周期', () => {
  it('服务重启：旧连接上没回的请求 unavailable，新实例握手后补一条 resync(all)', async () => {
    const client = connect(svc);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    // 一个永远不回的请求
    const [a, b] = memoryEndpointPair();
    const silent = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500 });
    silent.attach(b);
    a.onMessage((m) => {
      if ((m as { type: string }).type === 'hello') a.post({ type: 'hello-ack', apiVersion: '1.0.0', seq: 0, instance: 'old' });
    });
    await silent.ready();
    const hanging = silent.request('x.sql.select', { sql: 'SELECT 1' });
    // 旧实例还开着、同一目录起新实例（模拟重启）：真实场景里旧进程已死、锁会被接管，这里跳过实例锁
    const svc2 = await start({ lock: false });
    const resyncs: ChangeMessage[] = [];
    silent.onChange((m) => resyncs.push(m));
    const [c, d] = memoryEndpointPair();
    svc2.server.connect(c, 'ui');
    silent.attach(d);
    await expect(hanging).rejects.toMatchObject({ code: 'unavailable' });
    await silent.ready();
    expect(resyncs).toEqual([expect.objectContaining({ type: 'resync', scope: 'all', instance: svc2.bus.instance })]);
    svc2.close();
    expect(seen).toEqual([]);
  });

  it('变更 seq 跳号：先补一条 resync 再交出这批', async () => {
    const [a, b] = memoryEndpointPair();
    const client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500 });
    client.attach(b);
    a.onMessage((m) => {
      if ((m as { type: string }).type === 'hello') a.post({ type: 'hello-ack', apiVersion: '1.0.0', seq: 3, instance: 'i' });
    });
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    a.post({ type: 'changes', seq: 4, instance: 'i', origin: 'ui', requestId: null, at: 0, changes: [] });
    a.post({ type: 'changes', seq: 6, instance: 'i', origin: 'ui', requestId: null, at: 0, changes: [] });
    await tick();
    expect(seen.map((m) => `${m.type}:${m.seq}`)).toEqual(['changes:4', 'resync:6', 'changes:6']);
  });

  it('取消：发 cancel，本地立即 cancelled，处理函数拿到 abort', async () => {
    let aborted = false;
    const server = new ServiceServer({
      handlers: {},
      bus: new ChangeBus('t'),
      extensions: {
        'x.slow': {
          callers: ['ui'],
          handler: (_a, ctx) =>
            new Promise((resolve) => {
              ctx.signal?.addEventListener('abort', () => {
                aborted = true;
                resolve(null);
              });
            }),
        },
      },
    });
    const [a, b] = memoryEndpointPair();
    server.connect(a, 'ui');
    const client = createPortApiClient({ origin: 'ui' });
    client.attach(b);
    const ctrl = new AbortController();
    const p = client.request('x.slow', {}, { signal: ctrl.signal });
    await client.ready();
    await tick();
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ code: 'cancelled' });
    await tick();
    await tick();
    expect(aborted).toBe(true);
  });

  it('反向调用界面：有界面连接就问它，没有回 unavailable', async () => {
    await expect(svc.server.callUi('ui.appContext', {})).rejects.toMatchObject({ code: 'unavailable' });
    const ui = connect(svc);
    ui.serveUi({ 'ui.appContext': async () => ({ page: 'a.md' }) });
    await ui.ready();
    expect(await svc.server.callUi('ui.appContext', {})).toEqual({ page: 'a.md' });
  });

  it('还没接端点时的调用等握手；一直没接就 unavailable', async () => {
    const client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 30 });
    await expect(client.call('system.info', {})).rejects.toMatchObject({ code: 'unavailable' });
    const late = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500 });
    const p = late.call('system.info', {});
    const [a, b] = memoryEndpointPair();
    svc.server.connect(a, 'ui');
    late.attach(b);
    await expect(p).resolves.toMatchObject({ ready: true });
  });
});

describe('桥接客户端（界面一侧）', () => {
  it('信封还原成带 code 的 ApiError；取消按调用号走', async () => {
    const port = connect(svc);
    const cancelled: number[] = [];
    const api = createBridgeApiClient({
      call: (op, args) => toEnvelope(port.request(op, args)),
      cancel: (id) => cancelled.push(id),
      onChange: (h) => port.onChange(h),
    });
    expect(await api.call('settings.get', { key: 'wiki_root' })).toBeNull();
    await expect(api.call('settings.set', { key: 'nope', value: 1 })).rejects.toBeInstanceOf(ApiError);
    const err = await toEnvelope(Promise.reject(new Error('boom')));
    expect(err).toEqual({ ok: false, error: { code: 'internal', message: 'boom' } });
  });
});

describe('统一诊断日志', () => {
  const read = async () => {
    await diag.flush();
    const names = await diag.list();
    const text = (await Promise.all(names.map((n) => fs.readFile(path.join(diag.dir, n), 'utf8')))).join('');
    return text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };

  it('服务启动记一条；界面送来的记录 src 记 renderer（不信自报），主进程的照它带的', async () => {
    const ui = connect(svc);
    const shell = connect(svc, 'service');
    expect(await ui.request('x.diag.write', { records: [{ kind: 'longtask', ms: 80, src: 'main' }, { nope: 1 }] })).toBe(1);
    await shell.request('x.diag.write', { records: [{ kind: 'unresponsive', src: 'main' }, { kind: 'error', src: 'renderer' }] });
    await expect(ui.request('x.diag.flush', {})).rejects.toMatchObject({ code: 'forbidden' });
    const recs = await read();
    expect(recs.map((r) => `${r.kind}:${r.src}`)).toEqual(
      expect.arrayContaining(['service-start:service', 'longtask:renderer', 'unresponsive:main', 'error:renderer']),
    );
  });

  it('契约操作失败记 call-failed，只记操作名与错误码，不带参数内容', async () => {
    const ui = connect(svc);
    await expect(ui.request('settings.get', { key: 'nope' })).rejects.toMatchObject({ code: 'invalid_args' });
    const recs = await read();
    expect(recs.find((r) => r.kind === 'call-failed' && r.code === 'invalid_args')).toMatchObject({ name: 'settings.get', origin: 'ui' });
    expect(JSON.stringify(recs)).not.toContain('nope');
  });
});
