/**
 * YouTube 视频导入（bookService.importYouTubeVideo 与 importBook 的分流）：
 * 粘贴链接 / 插件都落成 format='transcript' 的音视频资料、source_url 与 file_path 存规范链接、简介转纯文本；
 * 查重按视频 ID（库里带 &list= 的老链接也认）；缺的标题 / 频道 / 简介联网补，插件的「YouTube」站点名不当频道。
 * 数据库与联网全靠 mock。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/env', () => ({ isDesktop: () => true }));

const dbExecute = vi.fn().mockResolvedValue(undefined);
const dbSelect = vi.fn().mockResolvedValue([]);
vi.mock('@/services/db', () => ({ getDb: async () => ({ execute: dbExecute, select: dbSelect }) }));
vi.mock('@/services/parsers', () => ({
  getParser: () => { throw new Error('YouTube 不该走解析器'); },
  hasParserFor: () => true,
}));
const fetchMeta = vi.fn();
vi.mock('@/services/youtubeMeta', () => ({
  fetchYouTubeMeta: (...a: unknown[]) => fetchMeta(...a),
  fetchYouTubeCover: async () => 'data:image/jpeg;base64,AAA',
}));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ root: null }) } }));

import { DuplicateBookError, findBookBySourceUrl, importBook, importYouTubeVideo } from '../bookService';

const CANON = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

function insertCall() {
  return dbExecute.mock.calls.find(c => String(c[0]).includes('INSERT INTO books'));
}

function contentCall() {
  return dbExecute.mock.calls.find(c => String(c[0]).includes('INSERT INTO content_raw'));
}

beforeEach(() => {
  vi.clearAllMocks();
  dbSelect.mockResolvedValue([]);
  fetchMeta.mockResolvedValue({ title: '网上的标题', channel: '某频道', description: '网上的简介\n00:30 第二节' });
});

describe('importBook 分流 YouTube', () => {
  it('粘贴短链：落成音视频资料，规范链接，缺的信息联网补', async () => {
    const book = await importBook({ type: 'path', path: 'https://youtu.be/dQw4w9WgXcQ?t=42' });
    expect(book).toMatchObject({
      format: 'transcript', filePath: CANON, sourceUrl: CANON, title: '网上的标题', author: '某频道', coverData: 'data:image/jpeg;base64,AAA',
    });
    expect(book.mediaPath).toBeUndefined();
    expect(fetchMeta).toHaveBeenCalledWith('dQw4w9WgXcQ', { title: true, channel: true, description: true });
    const params = insertCall()![1] as unknown[];
    expect(params).toEqual([book.id, CANON, '网上的标题', '某频道', '', 'data:image/jpeg;base64,AAA', expect.any(Number), CANON, null]);
    expect(String(insertCall()![0])).toContain("'transcript', NULL");
    expect(contentCall()![1]).toEqual([book.id, '网上的简介\n00:30 第二节']);
  });

  it('插件送来的：标题与简介照收（HTML 转纯文本），站点名「YouTube」不当频道，只补频道', async () => {
    const book = await importBook({
      type: 'extension',
      path: `${CANON}&list=PL1`,
      extensionPayload: { url: `${CANON}&list=PL1`, title: '插件标题', html: '<p>第一段</p><p>第二段</p>', siteName: 'YouTube' },
    });
    expect(fetchMeta).toHaveBeenCalledWith('dQw4w9WgXcQ', { title: false, channel: true, description: false });
    expect(book).toMatchObject({ title: '插件标题', author: '某频道', sourceUrl: CANON });
    expect(contentCall()![1]).toEqual([book.id, '第一段\n\n第二段']);
  });

  it('库里已有同一视频（老链接带 &list=）：报重复，带上已有那本', async () => {
    dbSelect.mockImplementation(async (sql: string) => (
      sql.includes('FROM books ORDER BY created_at DESC') ? [{ id: 'old', file_path: 'x', source_url: `${CANON}&list=PL9`, format: 'article', title: '', author: '', language: '', created_at: 1 }] : []
    ));
    const err = await importBook({ type: 'path', path: CANON }).catch(e => e);
    expect(err).toBeInstanceOf(DuplicateBookError);
    expect((err as DuplicateBookError).existingBookId).toBe('old');
    expect(insertCall()).toBeUndefined();
  });

  it('子串碰巧含视频 ID 的别的链接不算重复', async () => {
    dbSelect.mockImplementation(async (sql: string) => (
      sql.includes('FROM books ORDER BY created_at DESC') ? [{ id: 'other', file_path: 'https://example.com/dQw4w9WgXcQ', source_url: 'https://example.com/dQw4w9WgXcQ', format: 'article', title: '', author: '', language: '', created_at: 1 }] : []
    ));
    await expect(importBook({ type: 'path', path: CANON })).resolves.toMatchObject({ format: 'transcript' });
  });
});

describe('importYouTubeVideo（订阅收录）', () => {
  it('条目自带信息：不联网补，频道 = 订阅源名，记 feed_id', async () => {
    const book = await importYouTubeVideo({ videoId: 'dQw4w9WgXcQ', title: '条目标题', channel: '订阅源', description: '<p>简介</p>' }, 'feed-1');
    expect(fetchMeta).not.toHaveBeenCalled();
    expect(book).toMatchObject({ title: '条目标题', author: '订阅源', format: 'transcript' });
    expect((insertCall()![1] as unknown[]).slice(-1)[0]).toBe('feed-1');
    expect(contentCall()![1]).toEqual([book.id, '简介']);
  });

  it('没有标题也没联网：按视频 ID 兜底，没有简介不写 content_raw', async () => {
    const book = await importYouTubeVideo({ videoId: 'dQw4w9WgXcQ' });
    expect(book.title).toBe('YouTube dQw4w9WgXcQ');
    expect(contentCall()).toBeUndefined();
  });
});

describe('findBookBySourceUrl 认 YouTube', () => {
  it('传进来的链接带参数：按视频 ID 找', async () => {
    dbSelect.mockImplementation(async (sql: string) => (
      sql.includes('FROM books ORDER BY created_at DESC') ? [{ id: 'y1', file_path: CANON, source_url: CANON, format: 'transcript', title: 't', author: '', language: '', created_at: 1 }] : []
    ));
    expect((await findBookBySourceUrl(`https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s`))?.id).toBe('y1');
  });
});
