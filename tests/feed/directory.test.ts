/**
 * 收件箱 · 内置精选目录
 *
 * 目录是随 app 走的静态 JSON，改坏了在跑起来之前没人知道，所以结构在这里钉死：
 * 分类数、url 全局唯一、lang 只有两种、字段非空。活性（源还活着没有）由
 * `pnpm feeds:verify` 联网跑，不进单测。
 */
import { describe, it, expect } from 'vitest';
import {
  isDirectoryUrl, loadFeedDirectory, searchDirectory, splitFeedsByDirectory,
  type DirectoryCategory, type FeedDirectory,
} from '@/services/feed/directory';
import type { Feed } from '@/services/feed/types';

const directory = loadFeedDirectory();
const allFeeds = directory.categories.flatMap(c => c.feeds);

describe('内置目录的结构', () => {
  it('7 个分类，每个分类都有 id、标题和源', () => {
    expect(directory.categories).toHaveLength(7);
    for (const category of directory.categories) {
      expect(category.id).toBeTruthy();
      expect(category.title).toBeTruthy();
      expect(category.feeds.length).toBeGreaterThan(0);
    }
  });

  it('版本与更新日期齐全', () => {
    expect(directory.version).toBeGreaterThanOrEqual(1);
    expect(directory.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('url 全局唯一', () => {
    const urls = allFeeds.map(f => f.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('每条 title/url/desc 非空，lang 只有 en/zh，url 走 http(s) 或 rsshub://', () => {
    for (const feed of allFeeds) {
      expect(feed.title.trim()).toBeTruthy();
      expect(feed.desc.trim()).toBeTruthy();
      expect(['en', 'zh']).toContain(feed.lang);
      expect(feed.url).toMatch(/^(https?:\/\/|rsshub:\/\/)/);
    }
  });
});

const CATEGORIES: DirectoryCategory[] = [
  {
    id: 'a', title: '甲类',
    feeds: [
      { title: 'OpenAI News', url: 'https://openai.com/news/rss.xml', lang: 'en', desc: '官方动态' },
      { title: '阮一峰的网络日志', url: 'https://www.ruanyifeng.com/blog/atom.xml', lang: 'zh', desc: '每周科技爱好者周刊' },
    ],
  },
  {
    id: 'b', title: '乙类',
    feeds: [{ title: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/', lang: 'en', desc: 'LLM 实践笔记' }],
  },
];

describe('searchDirectory', () => {
  it('空关键字（含纯空白）原样返回', () => {
    expect(searchDirectory(CATEGORIES, '')).toBe(CATEGORIES);
    expect(searchDirectory(CATEGORIES, '   ')).toBe(CATEGORIES);
  });

  it('按标题过滤且不分大小写，一条不剩的分类整个去掉', () => {
    const result = searchDirectory(CATEGORIES, 'openai');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('a');
    expect(result[0].feeds.map(f => f.title)).toEqual(['OpenAI News']);
  });

  it('说明里命中也算', () => {
    const result = searchDirectory(CATEGORIES, '周刊');
    expect(result.flatMap(c => c.feeds).map(f => f.title)).toEqual(['阮一峰的网络日志']);
  });

  it('地址里命中也算', () => {
    const result = searchDirectory(CATEGORIES, 'simonwillison.net');
    expect(result.flatMap(c => c.feeds).map(f => f.title)).toEqual(['Simon Willison']);
  });

  it('一条都没命中就返回空数组，不返回空分类', () => {
    expect(searchDirectory(CATEGORIES, '不存在的词')).toEqual([]);
  });

  it('不改原数组', () => {
    const before = JSON.stringify(CATEGORIES);
    searchDirectory(CATEGORIES, 'openai');
    expect(JSON.stringify(CATEGORIES)).toBe(before);
  });
});

function feed(url: string, title = url): Feed {
  return {
    id: url, title, url, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true,
    etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
  };
}

const DIRECTORY: FeedDirectory = { version: 1, updatedAt: '2026-09-10', categories: CATEGORIES };

describe('isDirectoryUrl / splitFeedsByDirectory', () => {
  it('目录里有的地址算目录源，没有的不算', () => {
    expect(isDirectoryUrl('https://openai.com/news/rss.xml', DIRECTORY)).toBe(true);
    expect(isDirectoryUrl('https://example.com/feed.xml', DIRECTORY)).toBe(false);
  });

  it('只把不在目录里的源算成「我的导入」，目录地址收成一份 Set', () => {
    const feeds = [feed('https://openai.com/news/rss.xml'), feed('https://example.com/feed.xml', '自己加的')];
    const { imported, directoryUrls } = splitFeedsByDirectory(feeds, DIRECTORY);
    expect(imported.map(f => f.title)).toEqual(['自己加的']);
    expect(directoryUrls.size).toBe(3);
    expect(directoryUrls.has('https://simonwillison.net/atom/everything/')).toBe(true);
  });
});
