/**
 * 主进程外壳的库读写 x.shell.*（架构 v2 任务 B5，取代 x.sql / x.cmd）：只给 origin = service 的连接，语句写死在服务里。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient, type PortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

let dataDir: string;
let svc: KnowledgeService;
let shell: PortApiClient;

function connect(origin: 'ui' | 'service') {
  const [a, b] = memoryEndpointPair();
  svc.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-shell-'));
  svc = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: ':memory:', wikiIndex: { watch: false }, contentMigrations: false });
  shell = connect('service');
  await shell.ready();
  await svc.repo.db.execute("INSERT INTO books (id, file_path, title, created_at, format) VALUES ('al', '/Users/x/DCIM', '相册', 0, 'photos')");
  await svc.repo.db.execute("INSERT INTO books (id, file_path, title, created_at, format) VALUES ('t1', '/x/a.m4a', '播客', 0, 'transcript')");
});
afterEach(async () => {
  await svc.settle();
  svc.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const photo = (id: string, takenAt: number) => ({
  id, albumId: 'al', filePath: `/p/${id}.jpg`, thumbPath: null, sourcePath: `/src/${id}.jpg`, fileName: `${id}.jpg`, sizeBytes: 10,
  width: null, height: null, takenAt, lat: null, lng: null, camera: null, liveVideoPath: null, createdAt: 1,
});

describe('x.shell.*', () => {
  it('界面与外部连接调不了', async () => {
    await expect(connect('ui').request('x.shell.photos.scanState', {})).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('照片：插入、按集取文件位置、改位置、清点、按源文件夹找集、删除', async () => {
    await shell.request('x.shell.photos.insert', { rows: [photo('p2', 2), photo('p1', 1)] });
    const files = (await shell.request('x.shell.photos.files', { albumId: 'al' })) as Array<{ id: string }>;
    expect(files.map((f) => f.id)).toEqual(['p1', 'p2']);
    await shell.request('x.shell.photos.setPaths', { id: 'p1', filePath: '/wiki/相册/p1.jpg' });
    expect(await shell.request('x.shell.photos.files', { albumId: 'al', ids: ['p1'] })).toEqual([
      { id: 'p1', filePath: '/wiki/相册/p1.jpg', thumbPath: null, sourcePath: '/src/p1.jpg', liveVideoPath: null },
    ]);
    const state = (await shell.request('x.shell.photos.scanState', {})) as { photos: unknown[]; bookPaths: string[] };
    expect(state.photos).toHaveLength(2);
    expect(state.bookPaths).toContain('/Users/x/DCIM');
    expect(await shell.request('x.shell.photos.albumByDir', { dir: '/Users/x/DCIM' })).toBe('al');
    expect(await shell.request('x.shell.photos.albumByDir', { dir: '/nope' })).toBeNull();
    expect(await shell.request('x.shell.photos.delete', { albumId: 'al', ids: ['p1', 'p2'] })).toBe(2);
    expect(await shell.request('x.shell.photos.files', { albumId: 'al' })).toEqual([]);
  });

  it('转写：写回逐句稿、清洗结果、音频位置；文字版取数', async () => {
    await shell.request('x.shell.writeSegments', {
      bookId: 't1',
      segments: [{ idx: 0, beginMs: 0, endMs: 1000, text: '你好' }, { idx: 1, beginMs: 1000, endMs: 2000, text: '世界' }],
    });
    await shell.request('x.shell.transcriptCleanup', { bookId: 't1', updates: [{ idx: 0, cleanText: '你好。', paragraph: 0 }] });
    await shell.request('x.shell.setMediaPath', { bookId: 't1', mediaPath: '/cache/a.mp3' });
    expect(await svc.repo.db.select('SELECT clean_text FROM transcript_segments WHERE book_id = ? ORDER BY idx', ['t1'])).toEqual([
      { clean_text: '你好。' }, { clean_text: null },
    ]);
    expect(await svc.repo.db.select("SELECT media_path FROM books WHERE id = 't1'")).toEqual([{ media_path: '/cache/a.mp3' }]);
    expect(await shell.request('x.shell.bookText', { method: 'book', bookId: 't1' })).toMatchObject({ id: 't1', format: 'transcript' });
    expect(await shell.request('x.shell.bookText', { method: 'transcript', bookId: 't1', lang: 'zh' })).toContain('你好');
    await expect(shell.request('x.shell.bookText', { method: 'drop', bookId: 't1' })).rejects.toMatchObject({ code: 'invalid_args' });
  });
});
