// @vitest-environment node
/**
 * 收件箱 · 内置精选目录
 *
 * 目录是随 app 走的静态 JSON，改坏了在跑起来之前没人知道，所以结构在这里钉死：
 * 分类数、url 全局唯一、lang 只有两种、字段非空、标记只有五种。活性（源还活着没有）由
 * `pnpm feeds:verify` 联网跑，不进单测。
 */
import { describe, it, expect } from 'vitest';
import { loadFeedDirectory, localizeFeedDirectory, type FeedDirectory } from '@/services/feed/directory';

const directory = loadFeedDirectory();
const allFeeds = directory.categories.flatMap(c => c.feeds);

describe('内置目录的结构', () => {
  it('14 个分类（含外刊书籍），每个分类都有 id、标题、说明和源', () => {
    expect(directory.categories).toHaveLength(14);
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

const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

describe('localizeFeedDirectory', () => {
  const sample: FeedDirectory = {
    version: 1,
    updatedAt: '2026-10-10',
    categories: [
      {
        id: 'mixed',
        title: '混合',
        titleEn: 'Mixed',
        desc: '中英都有',
        descEn: 'Both languages',
        feeds: [
          { title: 'A', url: 'https://a.example/feed', lang: 'en', desc: '甲', descEn: 'Alpha' },
          { title: '乙', url: 'https://b.example/feed', lang: 'zh', desc: '乙源' },
        ],
      },
      {
        id: 'zh-only',
        title: '只有中文',
        desc: '中文源',
        feeds: [{ title: '丙', url: 'https://c.example/feed', lang: 'zh', desc: '丙源' }],
      },
      {
        id: 'untranslated',
        title: '没翻',
        feeds: [{ title: 'D', url: 'https://d.example/feed', lang: 'en', desc: '丁' }],
      },
    ],
  };

  it('中文原样返回', () => {
    expect(localizeFeedDirectory(sample, 'zh')).toBe(sample);
  });

  it('英文只留英文源、字段换成英文、空分类去掉', () => {
    const en = localizeFeedDirectory(sample, 'en');
    expect(en.version).toBe(1);
    expect(en.updatedAt).toBe('2026-10-10');
    expect(en.categories.map(c => c.id)).toEqual(['mixed', 'untranslated']);
    const [mixed] = en.categories;
    expect(mixed.title).toBe('Mixed');
    expect(mixed.desc).toBe('Both languages');
    expect(mixed.feeds).toHaveLength(1);
    expect(mixed.feeds[0]).toMatchObject({ title: 'A', url: 'https://a.example/feed', desc: 'Alpha' });
  });

  it('缺英文字段时退回中文，没有 desc 的分类也不凭空多出 desc', () => {
    const untranslated = localizeFeedDirectory(sample, 'en').categories[1];
    expect(untranslated.title).toBe('没翻');
    expect(untranslated.desc).toBeUndefined();
    expect(untranslated.feeds[0].desc).toBe('丁');
  });

  it('不改动传入的目录', () => {
    localizeFeedDirectory(sample, 'en');
    expect(sample.categories).toHaveLength(3);
    expect(sample.categories[0].title).toBe('混合');
    expect(sample.categories[0].feeds).toHaveLength(2);
  });

  it('真实目录：英文版源数等于英文源总数，分类名、说明、介绍都不含中文', () => {
    const en = localizeFeedDirectory(directory, 'en');
    const enFeeds = en.categories.flatMap(c => c.feeds);
    expect(enFeeds).toHaveLength(allFeeds.filter(f => f.lang === 'en').length);
    for (const category of en.categories) {
      expect(category.title).not.toMatch(CJK);
      if (category.desc !== undefined) expect(category.desc).not.toMatch(CJK);
    }
    for (const feed of enFeeds) {
      expect(feed.lang).toBe('en');
      expect(feed.desc).not.toMatch(CJK);
    }
  });
});
