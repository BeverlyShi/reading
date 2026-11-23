// @vitest-environment node
/**
 * 收件箱 · 收进资料库
 *
 * 覆盖（技术方案 §5.2）：feed 自带全文时不回网络抓（走「正文已在手」的 source）／只给摘要
 * 时退回按 link 走 Readability ／ feedId 透传给 importBook ／已收过的直接还旧账。
 * importBook 与 markSaved 全走 deps 注入，不碰库也不打网络。
 */
import { describe, it, expect, vi } from 'vitest';
import { saveToLibrary, type SaveToLibraryDeps } from '../../src/services/feed/saveToLibrary';
import type { ParseSource } from '../../src/services/parsers/base';
import type { Feed, FeedItem } from '../../src/services/feed/types';

// bookService 拖着解析器、库连接一起进来，本用例全靠注入，桩掉即可
vi.mock('../../src/services/bookService', () => ({
  importBook: vi.fn(),
  findBookBySourceUrl: vi.fn(),
}));
vi.mock('../../src/services/feed/feedRepo', () => ({ markSaved: vi.fn() }));

const FEED: Feed = {
  id: 'feed-1',
  title: '灯下漫笔',
  url: 'https://dengxia.example.com/feed.xml',
  siteUrl: 'https://dengxia.example.com',
  iconDataUrl: null,
  intervalMin: 60,
  enabled: true,
  etag: null,
  lastModified: null,
  lastFetchedAt: null,
  lastError: null,
  failCount: 0,
  folderId: null,
  createdAt: 0,
};

function makeItem(patch: Partial<FeedItem> = {}): FeedItem {
  return {
    id: 'item-1',
    feedId: 'feed-1',
    guid: 'a1',
    title: '第一篇',
    link: 'https://dengxia.example.com/1',
    summary: '摘要',
    contentHtml: null,
    publishedAt: null,
    fetchedAt: 0,
    status: 'seen',
    savedBookId: null,
    ...patch,
  };
}

/** 记账用的假导入链路：只把调用记下来。 */
function makeDeps() {
  const sources: ParseSource[] = [];
  const feedIds: Array<string | undefined> = [];
  const saved: Array<{ itemId: string; bookId: string }> = [];
  const deps: SaveToLibraryDeps = {
    async importBook(source, _a, _b, _c, feedId) {
      sources.push(source);
      feedIds.push(feedId);
      return { id: 'book-1' };
    },
    async markSaved(itemId, bookId) {
      saved.push({ itemId, bookId });
    },
  };
  return { deps, sources, feedIds, saved };
}

describe('saveToLibrary', () => {
  it('feed 自带全文时正文直接用，不回网络抓', async () => {
    const { deps, sources } = makeDeps();
    await saveToLibrary(makeItem({ contentHtml: '<p>正文</p>' }), FEED, deps);

    expect(sources[0].type).toBe('extension');
    expect(sources[0].type === 'extension' && sources[0].extensionPayload.html).toBe('<p>正文</p>');
    expect(sources[0].type === 'extension' && sources[0].extensionPayload.url)
      .toBe('https://dengxia.example.com/1');
  });

  it('X 账号订阅的条目（guid x:<id>）：整串推文照单收下，标 prebuilt，不按推文链接重抓', async () => {
    const { deps, sources } = makeDeps();
    const html = '<p>第一条</p><hr><p>第二条</p>';
    await saveToLibrary(
      makeItem({ guid: 'x:1', link: 'https://x.com/dotey/status/1', contentHtml: html }),
      { ...FEED, url: 'https://x.com/dotey' },
      deps,
    );

    expect(sources[0]).toMatchObject({
      type: 'extension',
      path: 'https://x.com/dotey/status/1',
      extensionPayload: { url: 'https://x.com/dotey/status/1', html, prebuilt: true },
    });
  });

  it('只给摘要时按原文链接走 Readability', async () => {
    const { deps, sources } = makeDeps();
    await saveToLibrary(makeItem({ contentHtml: null }), FEED, deps);

    expect(sources[0]).toEqual({ type: 'path', path: 'https://dengxia.example.com/1' });
  });

  it('把来源订阅源透传给 importBook，并回写条目为已收录', async () => {
    const { deps, feedIds, saved } = makeDeps();
    const result = await saveToLibrary(makeItem(), FEED, deps);

    expect(feedIds).toEqual(['feed-1']);
    expect(saved).toEqual([{ itemId: 'item-1', bookId: 'book-1' }]);
    expect(result.bookId).toBe('book-1');
    expect(result.created).toBe(true);
  });

  it('已收过的直接还旧账，不再导入一遍', async () => {
    const { deps, sources, saved } = makeDeps();
    const result = await saveToLibrary(
      makeItem({ status: 'saved', savedBookId: 'book-old' }), FEED, deps,
    );

    expect(result.bookId).toBe('book-old');
    expect(result.created).toBe(false);
    expect(sources).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('没有正文也没有原文链接的条目收不进来', async () => {
    const { deps } = makeDeps();
    await expect(saveToLibrary(makeItem({ link: null, contentHtml: null }), FEED, deps))
      .rejects.toThrow('收录不了');
  });

  it('这篇早先已从别处导入过时认下已有那本', async () => {
    const saved: Array<{ itemId: string; bookId: string }> = [];
    const result = await saveToLibrary(makeItem(), FEED, {
      async importBook() { throw new Error('DUPLICATE'); },
      async findBookBySourceUrl() { return { id: 'book-existing' }; },
      async markSaved(itemId, bookId) { saved.push({ itemId, bookId }); },
    });

    expect(result.bookId).toBe('book-existing');
    expect(result.created).toBe(false);
    expect(saved).toEqual([{ itemId: 'item-1', bookId: 'book-existing' }]);
  });
});
