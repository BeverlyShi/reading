/**
 * 书库领域（任务 16b）：books.* 元数据与 progress.* 在服务进程里的实现，经真实协议（内存端点）调用。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs, type ChangeMessage } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { splitDataUrl } from '../library.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

let dataDir: string;
let svc: KnowledgeService;

function connect(s: KnowledgeService, origin: 'ui' | 'mcp' | 'agent' = 'ui') {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

async function seed(id: string, extra: Record<string, unknown> = {}) {
  const row = {
    id,
    file_path: `/tmp/${id}.epub`,
    title: id,
    author: '',
    format: 'epub',
    created_at: 0,
    ...extra,
  };
  const cols = Object.keys(row);
  await svc.repo.db.execute(
    `INSERT INTO books (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    Object.values(row),
  );
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-lib-'));
  svc = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: ':memory:' });
});
afterEach(async () => {
  svc.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('books 查询', () => {
  it('list 按导入时间倒序，不带封面与目录；字段映射成契约 BookMeta', async () => {
    await seed('old', { created_at: 1, tags: '["a","b"]', topic_source: 'user', cover_data: 'data:image/png;base64,AAA', rel_path: '待整理/old.epub' });
    await seed('new', { created_at: 2, format: 'transcript', media_path: '/m.mp3', source_url: 'https://x/1' });
    await svc.repo.db.execute("INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text) VALUES ('new', 0, 0, 1, 'hi')");
    const client = connect(svc);
    await client.ready();

    const list = await client.call('books.list', {});
    expect(list.map((b) => b.id)).toEqual(['new', 'old']);
    const old = list[1];
    expect(old).toMatchObject({
      id: 'old',
      title: 'old',
      author: '',
      format: 'epub',
      filePath: '/tmp/old.epub',
      relPath: '待整理/old.epub',
      fileHash: null,
      tags: ['a', 'b'],
      topicSource: 'user',
      hasCover: true,
      transcriptReady: false,
      firstOpenedAt: null,
      version: 0,
    });
    expect(old).not.toHaveProperty('coverData');
    expect(old).not.toHaveProperty('toc');
    expect(list[0]).toMatchObject({ format: 'transcript', transcriptReady: true, mediaPath: '/m.mp3', sourceUrl: 'https://x/1', hasCover: false, topicSource: 'ai' });

    expect(await client.call('books.get', { id: 'old' })).toEqual(old);
    expect(await client.call('books.get', { id: 'nope' })).toBeNull();
    expect((await client.call('books.findBySourceUrl', { url: 'https://x/1' }))?.id).toBe('new');
    expect(await client.call('books.findBySourceUrl', { url: 'https://x/2' })).toBeNull();
  });

  it('cover 拆成 mime + base64；toc 解析成数组，坏数据给空数组', async () => {
    await seed('a', { cover_data: 'data:image/jpeg;base64,QUJD', toc: '[{"id":"1","label":"一","href":"c1.xhtml","subitems":[]}]' });
    await seed('b', { toc: 'not json' });
    const client = connect(svc);
    await client.ready();
    expect(await client.call('books.cover', { id: 'a' })).toEqual({ mime: 'image/jpeg', data: 'QUJD' });
    expect(await client.call('books.cover', { id: 'b' })).toBeNull();
    expect(await client.call('books.toc', { id: 'a' })).toEqual([{ id: '1', label: '一', href: 'c1.xhtml', subitems: [] }]);
    expect(await client.call('books.toc', { id: 'b' })).toEqual([]);
    expect(splitDataUrl('https://img/x.png')).toEqual({ mime: '', data: 'https://img/x.png' });
  });
});

describe('books.patch', () => {
  it('只改给了的字段，发一批 book 变更（带发起方与请求 id），版本号 +1；firstOpenedAt 只记第一次', async () => {
    await seed('a', { author: '甲' });
    const client = connect(svc);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));

    const meta = await client.call('books.patch', { id: 'a', patch: { title: '新名', tags: ['x'], firstOpenedAt: 100 } });
    expect(meta).toMatchObject({ title: '新名', author: '甲', tags: ['x'], firstOpenedAt: 100, version: 1 });
    await client.call('books.patch', { id: 'a', patch: { firstOpenedAt: 200 } });
    expect((await client.call('books.get', { id: 'a' }))?.firstOpenedAt).toBe(100);
    await client.call('books.patch', { id: 'a', patch: { firstOpenedAt: null } });
    expect((await client.call('books.get', { id: 'a' }))?.firstOpenedAt).toBeNull();

    await tick();
    expect(seen).toHaveLength(3);
    const first = seen[0];
    expect(first.type === 'changes' && first.origin).toBe('ui');
    expect(first.type === 'changes' && first.requestId).toEqual(expect.any(Number));
    expect(first.type === 'changes' && first.changes).toEqual([{ entity: 'book', op: 'upsert', key: 'a', data: meta }]);

    await expect(client.call('books.patch', { id: 'nope', patch: { title: 'x' } })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('外部客户端不能直接写', async () => {
    await seed('a');
    const client = connect(svc, 'mcp');
    await client.ready();
    await expect(client.call('books.patch', { id: 'a', patch: { title: 'x' } })).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('progress', () => {
  it('save 落库并发 progress 变更；值没变不写不发；get / list 读回', async () => {
    await seed('a');
    const client = connect(svc);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));

    expect(await client.call('progress.get', { bookId: 'a' })).toBeNull();
    const p = { bookId: 'a', progressPercent: 42, currentChapter: '第一章', lastReadAt: 1000, position: 'epubcfi(/6/2)' };
    await client.call('progress.save', p);
    expect(await client.call('progress.get', { bookId: 'a' })).toEqual(p);
    expect(await client.call('progress.list', {})).toEqual([p]);
    await client.call('progress.save', p);
    await tick();
    const batches = seen.filter((m) => m.type === 'changes');
    expect(batches).toHaveLength(1);
    expect(batches[0].type === 'changes' && batches[0].changes).toEqual([{ entity: 'progress', op: 'upsert', key: 'a', data: p }]);
  });

  it('高频连发：排队中的合并成一笔，只写最后的值、只发一批', async () => {
    await seed('a');
    const client = connect(svc);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    // 先占住数据库队列，让后面几笔在队里等
    const hold = svc.repo.exclusive(() => new Promise((r) => setTimeout(r, 30)));
    const saves = [10, 20, 30, 40].map((n) =>
      client.call('progress.save', { bookId: 'a', progressPercent: n, currentChapter: null, lastReadAt: n, position: null }),
    );
    await hold;
    await Promise.all(saves);
    await tick();
    expect((await client.call('progress.get', { bookId: 'a' }))?.progressPercent).toBe(40);
    const batches = seen.filter((m) => m.type === 'changes');
    expect(batches).toHaveLength(1);
    expect(batches[0].type === 'changes' && batches[0].changes[0]).toMatchObject({ entity: 'progress', data: { progressPercent: 40 } });
  });

  it('只给界面调', async () => {
    await seed('a');
    const client = connect(svc, 'agent');
    await client.ready();
    await expect(
      client.call('progress.save', { bookId: 'a', progressPercent: 1, currentChapter: null, lastReadAt: null, position: null }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});
