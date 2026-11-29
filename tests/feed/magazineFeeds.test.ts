/**
 * 外刊书籍订阅（magazineFeeds）
 *
 * 覆盖：订阅地址的认法 ／ 文件树 → 一期一条（epub 优先、没有才用 PDF，mobi 不要）／
 * 按年归档的旧刊也认、别的杂志文件夹不串 ／ 期号日期不晚于现在 ／ fetchFeedDocument 改调文件树接口 ／
 * 粘贴文件夹网址能认成订阅源 ／ 收录：先下电子书再按本地文件导入、书名改成条目标题。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MAGAZINE_TREE_API, isMagazineFeedUrl, isMagazineIssueBook, magazineDirOf, magazineFeedUrl, magazineIssueFormat, parseMagazineTree,
} from '../../src/services/feed/magazineFeeds';
import { fetchFeedDocument, resolvePlatformFeed } from '../../src/services/feed/platformFeeds';
import { saveToLibrary } from '../../src/services/feed/saveToLibrary';
import type { Feed, FeedItem } from '../../src/services/feed/types';

vi.mock('../../src/services/bookService', () => ({
  importBook: vi.fn(),
  findBookBySourceUrl: vi.fn(),
  updateBookMeta: vi.fn(),
}));
vi.mock('../../src/services/feed/feedRepo', () => ({ markSaved: vi.fn() }));

const ECONOMIST = 'https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist';
const RAW = 'https://raw.githubusercontent.com/hehonghui/awesome-english-ebooks/master';

const TREE = {
  tree: [
    { path: '01_economist', type: 'tree' },
    { path: '01_economist/README.md', type: 'blob', size: 100 },
    { path: '01_economist/te_2026.11.28/README.md', type: 'blob', size: 1137 },
    { path: '01_economist/te_2026.11.28/TheEconomist.2026.11.28.epub', type: 'blob', size: 5662140 },
    { path: '01_economist/te_2026.11.28/TheEconomist.2026.11.28.mobi', type: 'blob', size: 7037809 },
    { path: '01_economist/te_2026.11.28/TheEconomist.2026.11.28.pdf', type: 'blob', size: 8088634 },
    { path: '01_economist/te_2026.11.21/TheEconomist.2026.11.21.pdf', type: 'blob', size: 2 * 1024 * 1024 },
    { path: '01_economist/2025/te_2025.01.04/TheEconomist.2025.01.04.epub', type: 'blob', size: 4 * 1024 * 1024 },
    { path: '02_new_yorker/2026.11.30/new_yorker.2026.11.30.epub', type: 'blob', size: 6367229 },
  ],
};

describe('订阅地址', () => {
  it('认杂志文件夹网页，别的 GitHub 地址不认', () => {
    expect(magazineDirOf(ECONOMIST)).toBe('01_economist');
    expect(magazineDirOf(`${ECONOMIST}/`)).toBe('01_economist');
    expect(isMagazineFeedUrl('https://github.com/hehonghui/awesome-english-ebooks')).toBe(false);
    expect(isMagazineFeedUrl('https://github.com/someone/else/tree/master/01_economist')).toBe(false);
    expect(magazineFeedUrl('01_economist')).toBe(ECONOMIST);
  });

  it('条目链接是这个仓库的 epub / PDF 才算一期', () => {
    expect(magazineIssueFormat(`${RAW}/01_economist/te_2026.11.28/TheEconomist.2026.11.28.epub`)).toBe('epub');
    expect(magazineIssueFormat(`${RAW}/04_atlantic/2026.09.02/Atlantic_2026.09.02.pdf`)).toBe('pdf');
    expect(magazineIssueFormat('https://example.com/book.epub')).toBeNull();
    expect(magazineIssueFormat(null)).toBeNull();
  });
});

describe('parseMagazineTree', () => {
  const NOW = Date.UTC(2026, 10, 29);
  const feed = parseMagazineTree(TREE, '01_economist', NOW);

  it('一期一条，新 → 旧，只取这本杂志的', () => {
    expect(feed.title).toBe('The Economist');
    expect(feed.items.map(i => i.title)).toEqual([
      'The Economist 2026.11.28',
      'The Economist 2026.11.21',
      'The Economist 2025.01.04',
    ]);
    expect(feed.items[0].guid).toBe('magazine:01_economist/te_2026.11.28');
  });

  it('有 epub 用 epub，没有才用 PDF；摘要写格式和大小', () => {
    expect(feed.items[0].link).toBe(`${RAW}/01_economist/te_2026.11.28/TheEconomist.2026.11.28.epub`);
    expect(feed.items[0].summary).toBe('EPUB · 5.4 MB');
    expect(feed.items[1].link).toBe(`${RAW}/01_economist/te_2026.11.21/TheEconomist.2026.11.21.pdf`);
    expect(feed.items[1].summary).toBe('PDF · 2.0 MB');
  });

  it('期号日期不晚于现在', () => {
    const ny = parseMagazineTree(TREE, '02_new_yorker', NOW);
    expect(ny.items[0].publishedAt).toBe(NOW);
    expect(feed.items[0].publishedAt).toBe(Date.UTC(2026, 10, 28));
  });

  it('接口返回不对就报错（交给拉取记失败）', () => {
    expect(() => parseMagazineTree({ message: 'API rate limit exceeded' }, '01_economist')).toThrow();
  });
});

describe('接入拉取与订阅', () => {
  it('fetchFeedDocument 改调文件树接口，条件请求头原样带上', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(TREE), { status: 200 }));
    const { res, parse } = await fetchFeedDocument(ECONOMIST, fetchImpl as never, { headers: { 'If-None-Match': 'abc' } });
    expect(fetchImpl).toHaveBeenCalledWith(MAGAZINE_TREE_API, { headers: { 'If-None-Match': 'abc' } });
    expect(res.status).toBe(200);
    expect((await parse()).items).toHaveLength(3);
  });

  it('粘贴杂志文件夹网址认成订阅源', async () => {
    const fetchImpl = vi.fn();
    expect(await resolvePlatformFeed(`${ECONOMIST}/`, fetchImpl as never)).toEqual({ feedUrl: ECONOMIST });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('收录一期', () => {
  const FEED: Feed = {
    id: 'feed-1', title: '经济学人', url: ECONOMIST, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true,
    etag: null, lastModified: null, lastFetchedAt: 1, lastError: null, failCount: 0, folderId: null, createdAt: 0,
  };
  const ITEM: FeedItem = {
    id: 'item-1', feedId: 'feed-1', guid: 'magazine:01_economist/te_2026.11.28', title: 'The Economist 2026.11.28',
    link: `${RAW}/01_economist/te_2026.11.28/TheEconomist.2026.11.28.epub`, summary: 'EPUB · 5.4 MB',
    contentHtml: null, publishedAt: 1, fetchedAt: 1, status: 'seen', savedBookId: null,
  };

  it('先下到本地，按本地文件导入，书名改成条目标题、作者用源名', async () => {
    const downloadEbook = vi.fn(async () => '/data/ebooks/abc.epub');
    const importBook = vi.fn(async () => ({ id: 'book-1' }));
    const updateBookMeta = vi.fn(async () => {});
    const markSaved = vi.fn(async () => {});
    const result = await saveToLibrary(ITEM, FEED, { downloadEbook, importBook, updateBookMeta, markSaved });
    expect(downloadEbook).toHaveBeenCalledWith(ITEM.link);
    expect(importBook).toHaveBeenCalledWith({ type: 'path', path: '/data/ebooks/abc.epub' }, undefined, undefined, undefined, 'feed-1');
    expect(updateBookMeta).toHaveBeenCalledWith('book-1', { title: 'The Economist 2026.11.28', author: '经济学人', sourceUrl: ITEM.link });
    expect(markSaved).toHaveBeenCalledWith('item-1', 'book-1');
    expect(result).toEqual({ bookId: 'book-1', created: true });
  });
});

describe('isMagazineIssueBook：库里的外刊一期在主题里也用杂志模式', () => {
  it('来源是这个仓库里的 epub 才算；PDF、别处的 epub 不算', () => {
    expect(isMagazineIssueBook({ format: 'epub', title: 'x', sourceUrl: `${RAW}/01_economist/te_2026.11.28/a.epub` })).toBe(true);
    expect(isMagazineIssueBook({ format: 'pdf', title: 'x', sourceUrl: `${RAW}/01_economist/te_2026.11.28/a.pdf` })).toBe(false);
    expect(isMagazineIssueBook({ format: 'epub', title: 'The Economist 2026.11.28', sourceUrl: 'https://example.com/a.epub' })).toBe(false);
  });

  it('更早收录、没记来源的：书名是「登记过的刊名 日期」才算', () => {
    expect(isMagazineIssueBook({ format: 'epub', title: 'The New Yorker 2026.11.30' })).toBe(true);
    expect(isMagazineIssueBook({ format: 'epub', title: 'Some Novel 2026.11.30' })).toBe(false);
    expect(isMagazineIssueBook({ format: 'epub', title: 'The New Yorker' })).toBe(false);
  });
});
