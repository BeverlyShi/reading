// @vitest-environment node
/**
 * 照片集的库读写与阅读计时（架构 v2 任务 B3，契约 1.6.0）：原界面 photoService / bookAnalysisService 的裸 SQL 搬进服务后口径不变。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs, type ChangeMessage } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient, type PortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

let dataDir: string;
let svc: KnowledgeService;
let client: PortApiClient;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-photos-'));
  svc = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: ':memory:', wikiIndex: { watch: false }, contentMigrations: false });
  const [a, b] = memoryEndpointPair();
  svc.server.connect(a, 'ui');
  client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  await client.ready();
});
afterEach(async () => {
  await svc.settle();
  svc.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const sql = (s: string, params: unknown[] = []) => client.request('x.sql.execute', { sql: s, params });
const select = <T>(s: string, params: unknown[] = []) => client.request('x.sql.select', { sql: s, params }) as Promise<T>;

async function addPhoto(id: string, albumId: string, takenAt: number | null, thumb: string | null = `/t/${id}.jpg`) {
  await sql(
    `INSERT INTO photos (id, album_id, file_path, thumb_path, source_path, file_name, size_bytes, taken_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, albumId, `/p/${id}.jpg`, thumb, `/src/${id}.jpg`, `${id}.jpg`, 100, takenAt, 1],
  );
}

describe('photos.*', () => {
  it('建照片集：books 一行 format = photos，发 book 变更；file_path 缺省 photos://<id>，给了 sourceDir 用它', async () => {
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    const a = await client.call('photos.createAlbum', { title: '旅行' });
    expect(a).toMatchObject({ title: '旅行', format: 'photos', filePath: `photos://${a.id}`, topicId: null });
    const b = await client.call('photos.createAlbum', { title: '相机', sourceDir: '/Users/x/DCIM' });
    expect(b.filePath).toBe('/Users/x/DCIM');
    await new Promise((r) => setTimeout(r, 0));
    const books = seen.flatMap((m) => (m.type === 'changes' ? m.changes : [])).filter((c) => c.entity === 'book');
    expect(books.map((c) => c.key)).toEqual([a.id, b.id]);
  });

  it('照片按拍摄时间升序；张数、日期范围、前 3 张缩略图；没照片的照片集也有一条', async () => {
    const a = await client.call('photos.createAlbum', { title: 'A' });
    const empty = await client.call('photos.createAlbum', { title: '空' });
    await addPhoto('p3', a.id, 300);
    await addPhoto('p1', a.id, 100);
    await addPhoto('p2', a.id, 200, null);
    await addPhoto('p4', a.id, 400);
    await addPhoto('p5', a.id, 500);
    expect((await client.call('photos.list', { albumId: a.id })).map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect((await client.call('photos.list', { albumId: a.id }))[0]).toMatchObject({ albumId: a.id, fileName: 'p1.jpg', sizeBytes: 100, thumbPath: '/t/p1.jpg', lat: null });
    expect(await client.call('photos.albumSummary', { albumIds: [a.id, empty.id] })).toEqual({
      [a.id]: { count: 5, from: 100, to: 500, coverThumbs: ['/t/p1.jpg', '/t/p3.jpg', '/t/p4.jpg'] },
      [empty.id]: { count: 0, from: null, to: null, coverThumbs: [] },
    });
    expect(await client.call('photos.albumSummary', { albumIds: [] })).toEqual({});
  });

  it('视频登记：重复登记忽略，按拍摄时间升序；去登记不删资料', async () => {
    const a = await client.call('photos.createAlbum', { title: 'A' });
    for (const id of ['v1', 'v2']) {
      await sql('INSERT INTO books (id, file_path, title, format, created_at) VALUES (?, ?, ?, ?, ?)', [id, `/${id}.mp4`, id, 'transcript', 1]);
    }
    await client.call('photos.addVideos', { albumId: a.id, videos: [{ bookId: 'v2', takenAt: 20 }, { bookId: 'v1', takenAt: 10 }] });
    await client.call('photos.addVideos', { albumId: a.id, videos: [{ bookId: 'v1', takenAt: 99 }] });
    expect(await client.call('photos.albumVideos', { albumId: a.id })).toEqual([
      { albumId: a.id, bookId: 'v1', takenAt: 10 },
      { albumId: a.id, bookId: 'v2', takenAt: 20 },
    ]);
    await client.call('photos.removeVideos', { albumId: a.id, bookIds: ['v1'] });
    await client.call('photos.removeVideos', { albumId: a.id, bookIds: [] });
    expect((await client.call('photos.albumVideos', { albumId: a.id })).map((v) => v.bookId)).toEqual(['v2']);
    expect(await select<unknown[]>('SELECT id FROM books WHERE id = ?', ['v1'])).toHaveLength(1);
  });
});

describe('progress.saveChapterRead', () => {
  it('按书 + 章覆盖写；只给界面', async () => {
    await sql('INSERT INTO books (id, file_path, title, format, created_at) VALUES (?, ?, ?, ?, ?)', ['b1', '/b.epub', '书', 'epub', 1]);
    await client.call('progress.saveChapterRead', { bookId: 'b1', chapterHref: 'c1.xhtml', readSeconds: 0, isRead: true, lastActiveAt: 1 });
    await client.call('progress.saveChapterRead', { bookId: 'b1', chapterHref: 'c1.xhtml', readSeconds: 42, isRead: false, lastActiveAt: 2 });
    expect(await select('SELECT book_id, chapter_href, read_seconds, is_read, last_active_at FROM chapter_read_status')).toEqual([
      { book_id: 'b1', chapter_href: 'c1.xhtml', read_seconds: 42, is_read: 0, last_active_at: 2 },
    ]);
    const [m, n] = memoryEndpointPair();
    svc.server.connect(m, 'mcp');
    const mcp = createPortApiClient({ origin: 'mcp', connectTimeoutMs: 500 });
    mcp.attach(n);
    await expect(mcp.request('progress.saveChapterRead', { bookId: 'b1', chapterHref: 'c', readSeconds: 1, isRead: true, lastActiveAt: 1 })).rejects.toMatchObject({ code: 'forbidden' });
  });
});
