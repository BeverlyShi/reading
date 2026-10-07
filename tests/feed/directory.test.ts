/**
 * 收件箱 · 内置精选目录
 *
 * 目录是随 app 走的静态 JSON，改坏了在跑起来之前没人知道，所以结构在这里钉死：
 * 分类数、url 全局唯一、lang 只有两种、字段非空、标记只有五种。活性（源还活着没有）由
 * `pnpm feeds:verify` 联网跑，不进单测。
 */
import { describe, it, expect } from 'vitest';
import {
  loadFeedDirectory, filterDirectory,
  type DirectoryCategory, type HideableFeedTag,
} from '@/services/feed/directory';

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
    feeds: [{ title: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/', lang: 'en', desc: 'LLM 实践笔记', tags: ['frequent'] }],
  },
  {
    id: 'c', title: '丙类',
    feeds: [
      { title: '经济学人', url: 'https://economist.com/rss', lang: 'en', desc: '国际周刊', tags: ['paywall'] },
      { title: '某公众号', url: 'https://wechat2rss.example/x.xml', lang: 'zh', desc: '公众号文章', tags: ['wechat', 'guarded'] },
    ],
  },
];

const titles = (result: DirectoryCategory[]) => result.flatMap(c => c.feeds).map(f => f.title);
const hide = (...tags: HideableFeedTag[]) => new Set(tags);

describe('filterDirectory', () => {
  it('条件全空（含纯空白关键字、空隐藏集）原样返回', () => {
    expect(filterDirectory(CATEGORIES, {})).toBe(CATEGORIES);
    expect(filterDirectory(CATEGORIES, { keyword: '   ', lang: 'all', hide: hide() })).toBe(CATEGORIES);
  });

  it('按标题过滤且不分大小写，一条不剩的分类整个去掉', () => {
    const result = filterDirectory(CATEGORIES, { keyword: 'openai' });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('a');
    expect(result[0].feeds.map(f => f.title)).toEqual(['OpenAI News']);
  });

  it('说明里命中也算', () => {
    expect(titles(filterDirectory(CATEGORIES, { keyword: '科技爱好者' }))).toEqual(['阮一峰的网络日志']);
  });

  it('地址里命中也算', () => {
    expect(titles(filterDirectory(CATEGORIES, { keyword: 'simonwillison.net' }))).toEqual(['Simon Willison']);
  });

  it('一条都没命中就返回空数组，不返回空分类', () => {
    expect(filterDirectory(CATEGORIES, { keyword: '不存在的词' })).toEqual([]);
  });

  it('按语言过滤，空分类去掉', () => {
    const zh = filterDirectory(CATEGORIES, { lang: 'zh' });
    expect(zh.map(c => c.id)).toEqual(['a', 'c']);
    expect(titles(zh)).toEqual(['阮一峰的网络日志', '某公众号']);
    expect(titles(filterDirectory(CATEGORIES, { lang: 'en' }))).toEqual(['OpenAI News', 'Simon Willison', '经济学人']);
  });

  it('带任一被隐藏标记的源去掉，没被隐藏的标记不影响', () => {
    const result = filterDirectory(CATEGORIES, { hide: hide('paywall', 'wechat') });
    expect(result.map(c => c.id)).toEqual(['a', 'b']);
    expect(titles(result)).toEqual(['OpenAI News', '阮一峰的网络日志', 'Simon Willison']);
    expect(titles(filterDirectory(CATEGORIES, { hide: hide('frequent') }))).not.toContain('Simon Willison');
  });

  it('关键字、语言、隐藏同时生效', () => {
    expect(titles(filterDirectory(CATEGORIES, { keyword: '周刊', lang: 'zh' }))).toEqual(['阮一峰的网络日志']);
    expect(titles(filterDirectory(CATEGORIES, { keyword: '周刊', lang: 'en' }))).toEqual(['经济学人']);
    expect(filterDirectory(CATEGORIES, { keyword: '周刊', lang: 'en', hide: hide('paywall') })).toEqual([]);
  });

  it('不改原数组', () => {
    const before = JSON.stringify(CATEGORIES);
    filterDirectory(CATEGORIES, { keyword: 'openai', lang: 'en', hide: hide('paywall') });
    expect(JSON.stringify(CATEGORIES)).toBe(before);
  });
});
