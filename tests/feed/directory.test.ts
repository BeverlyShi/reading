/**
 * 收件箱 · 内置精选目录
 *
 * 目录是随 app 走的静态 JSON，改坏了在跑起来之前没人知道，所以结构在这里钉死：
 * 分类数、url 全局唯一、lang 只有两种、字段非空、标记只有五种。活性（源还活着没有）由
 * `pnpm feeds:verify` 联网跑，不进单测。
 */
import { describe, it, expect } from 'vitest';
import { loadFeedDirectory } from '@/services/feed/directory';

const directory = loadFeedDirectory();
const allFeeds = directory.categories.flatMap(c => c.feeds);

describe('内置目录的结构', () => {
  it('13 个分类，每个分类都有 id、标题、说明和源', () => {
    expect(directory.categories).toHaveLength(13);
    for (const category of directory.categories) {
      expect(category.id).toBeTruthy();
      expect(category.title).toBeTruthy();
      expect(category.desc?.trim()).toBeTruthy();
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

  it('tags 只含五种合法值、不重复，guarded 与 unverified 不同时出现', () => {
    const legal = ['paywall', 'frequent', 'wechat', 'guarded', 'unverified'];
    for (const feed of allFeeds) {
      if (feed.tags === undefined) continue;
      expect(Array.isArray(feed.tags)).toBe(true);
      for (const tag of feed.tags) expect(legal).toContain(tag);
      expect(new Set(feed.tags).size).toBe(feed.tags.length);
      expect(feed.tags.includes('guarded') && feed.tags.includes('unverified')).toBe(false);
    }
  });
});
