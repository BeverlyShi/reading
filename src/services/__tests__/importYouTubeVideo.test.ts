/**
 * YouTube 视频导入（bookService.importYouTubeVideo 与 importBook 的分流）：
 * 粘贴链接 / 插件都落成 format='transcript' 的音视频资料、source_url 与 file_path 存规范链接、简介转纯文本；
 * 查重按视频 ID（库里带 &list= 的老链接也认）；缺的标题 / 频道 / 简介联网补，插件的「YouTube」站点名不当频道。
 * 数据库与联网全靠 mock。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/env', () => ({ isDesktop: () => true }));

// 库读写经契约（架构 v2 任务 B4）：getApi 换成录音桩
vi.mock('@/services/api', async () => (await import('./libraryApiStub')).libraryApiModule());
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
import { libraryApi } from './libraryApiStub';

const CANON = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

/** 落新书那一次调用（books.create） */
function created() {
  return libraryApi.argsOf('books.create');
}

/** 库里已有的一份（books.list 的一行） */
function libraryHas(over: { id: string; filePath: string; sourceUrl: string; format: string }) {
  libraryApi.on('books.list', () => [{
    title: '', author: '', language: '', createdAt: 1, tags: [], mediaPath: null, totalChars: null, firstOpenedAt: null,
    aiSummary: null, topicId: null, topicSource: null, relPath: null, fileHash: null, hasCover: false, transcriptReady: false, version: 0,
    ...over,
  }]);
}

beforeEach(() => {
  vi.clearAllMocks();
  libraryApi.reset();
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
    expect(created()).toEqual({
      book: {
        id: book.id, filePath: CANON, title: '网上的标题', author: '某频道', format: 'transcript', coverData: 'data:image/jpeg;base64,AAA',
        createdAt: expect.any(Number), sourceUrl: CANON, feedId: null,
      },
      rawText: '网上的简介\n00:30 第二节',
    });
  });

  it('插件送来的：标题与简介照收（HTML 转纯文本），站点名「YouTube」不当频道，只补频道', async () => {
    const book = await importBook({
      type: 'extension',
      path: `${CANON}&list=PL1`,
      extensionPayload: { url: `${CANON}&list=PL1`, title: '插件标题', html: '<p>第一段</p><p>第二段</p>', siteName: 'YouTube' },
    });
    expect(fetchMeta).toHaveBeenCalledWith('dQw4w9WgXcQ', { title: false, channel: true, description: false });
    expect(book).toMatchObject({ title: '插件标题', author: '某频道', sourceUrl: CANON });
    expect(created()?.rawText).toBe('第一段\n\n第二段');
  });

  it('库里已有同一视频（老链接带 &list=）：报重复，带上已有那本', async () => {
    libraryHas({ id: 'old', filePath: 'x', sourceUrl: `${CANON}&list=PL9`, format: 'article' });
    const err = await importBook({ type: 'path', path: CANON }).catch(e => e);
    expect(err).toBeInstanceOf(DuplicateBookError);
    expect((err as DuplicateBookError).existingBookId).toBe('old');
    expect(created()).toBeUndefined();
  });

  it('子串碰巧含视频 ID 的别的链接不算重复', async () => {
    libraryHas({ id: 'other', filePath: 'https://example.com/dQw4w9WgXcQ', sourceUrl: 'https://example.com/dQw4w9WgXcQ', format: 'article' });
    await expect(importBook({ type: 'path', path: CANON })).resolves.toMatchObject({ format: 'transcript' });
  });
});

describe('importYouTubeVideo（订阅收录）', () => {
  it('条目自带信息：不联网补，频道 = 订阅源名，记 feed_id', async () => {
    const book = await importYouTubeVideo({ videoId: 'dQw4w9WgXcQ', title: '条目标题', channel: '订阅源', description: '<p>简介</p>' }, 'feed-1');
    expect(fetchMeta).not.toHaveBeenCalled();
    expect(book).toMatchObject({ title: '条目标题', author: '订阅源', format: 'transcript' });
    expect(created()?.book.feedId).toBe('feed-1');
    expect(created()?.rawText).toBe('简介');
  });

  it('没有标题也没联网：按视频 ID 兜底，没有简介不写 content_raw', async () => {
    const book = await importYouTubeVideo({ videoId: 'dQw4w9WgXcQ' });
    expect(book.title).toBe('YouTube dQw4w9WgXcQ');
    expect(created()?.rawText).toBeUndefined();
  });
});

describe('findBookBySourceUrl 认 YouTube', () => {
  it('传进来的链接带参数：按视频 ID 找', async () => {
    libraryHas({ id: 'y1', filePath: CANON, sourceUrl: CANON, format: 'transcript' });
    expect((await findBookBySourceUrl(`https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s`))?.id).toBe('y1');
  });
});
