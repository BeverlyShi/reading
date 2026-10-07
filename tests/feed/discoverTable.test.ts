/**
 * 收件箱 · 发现页表格的行（发现页表格化方案 §3）
 *
 * buildDiscoverRows：目录摊平保持顺序、已订阅按 url 对上、搜索命中名称 / 介绍 / 分类名（大小写不敏感）、
 * 分类多选、状态筛选、组合筛选；isDefaultDiscoverFilters 决定「重置 ×」出不出。
 */
import { describe, expect, it } from 'vitest';
import type { DirectoryCategory } from '@/services/feed/directory';
import type { Feed } from '@/services/feed/types';
import {
  buildDiscoverRows, defaultDiscoverFilters, isDefaultDiscoverFilters, type DiscoverFilters,
} from '@/services/feed/discoverTable';

const CATEGORIES: DirectoryCategory[] = [
  {
    id: 'ai', title: 'AI 前沿', feeds: [
      { title: 'OpenAI News', url: 'u1', lang: 'en', desc: '官方动态' },
      { title: '阮一峰的网络日志', url: 'u2', lang: 'zh', desc: '每周科技爱好者周刊' },
    ],
  },
  {
    id: 'design', title: '设计', feeds: [
      { title: 'Sidebar', url: 'u3', lang: 'en', desc: '每日设计链接' },
      { title: 'Smashing', url: 'u4', lang: 'en', desc: 'web design' },
    ],
  },
  {
    id: 'tech', title: '科技', feeds: [{ title: 'The Verge', url: 'u5', lang: 'en', desc: 'tech news' }],
  },
];

const feed = (id: string, url: string): Feed => ({
  id, title: id, url, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true, etag: null,
  lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
});
const FEEDS = new Map([['u2', feed('a', 'u2')], ['u4', feed('b', 'u4')]]);
const rows = (patch: Partial<DiscoverFilters> = {}) =>
  buildDiscoverRows(CATEGORIES, FEEDS, { ...defaultDiscoverFilters(), ...patch }).map(row => row.entry.url);

describe('buildDiscoverRows', () => {
  it('默认：全部源按目录顺序（分类顺序 → 分类内顺序），带分类与已订阅的源', () => {
    const all = buildDiscoverRows(CATEGORIES, FEEDS, defaultDiscoverFilters());
    expect(all.map(row => row.entry.url)).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);
    expect(all[2]).toMatchObject({ categoryId: 'design', categoryTitle: '设计', feed: undefined });
    expect(all[1].feed?.id).toBe('a');
  });

  it('搜索命中名称（大小写不敏感）、介绍、分类名；纯空白等于不搜', () => {
    expect(rows({ q: 'openai' })).toEqual(['u1']);
    expect(rows({ q: '周刊' })).toEqual(['u2']);
    expect(rows({ q: '设计' })).toEqual(['u3', 'u4']);
    expect(rows({ q: 'ai 前' })).toEqual(['u1', 'u2']);
    expect(rows({ q: '   ' })).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);
    expect(rows({ q: '不存在' })).toEqual([]);
  });

  it('分类多选：只留选中的分类，顺序仍按目录', () => {
    expect(rows({ categoryIds: ['tech', 'ai'] })).toEqual(['u1', 'u2', 'u5']);
  });

  it('状态：已订阅 / 未订阅', () => {
    expect(rows({ status: 'subscribed' })).toEqual(['u2', 'u4']);
    expect(rows({ status: 'unsubscribed' })).toEqual(['u1', 'u3', 'u5']);
  });

  it('组合筛选取交集', () => {
    expect(rows({ categoryIds: ['design'], status: 'unsubscribed' })).toEqual(['u3']);
    expect(rows({ q: 'design', categoryIds: ['design', 'tech'], status: 'subscribed' })).toEqual(['u4']);
  });
});

describe('isDefaultDiscoverFilters', () => {
  it('搜索空白、无分类、状态全部才算默认', () => {
    expect(isDefaultDiscoverFilters(defaultDiscoverFilters())).toBe(true);
    expect(isDefaultDiscoverFilters({ ...defaultDiscoverFilters(), q: '  ' })).toBe(true);
    expect(isDefaultDiscoverFilters({ ...defaultDiscoverFilters(), q: 'x' })).toBe(false);
    expect(isDefaultDiscoverFilters({ ...defaultDiscoverFilters(), categoryIds: ['ai'] })).toBe(false);
    expect(isDefaultDiscoverFilters({ ...defaultDiscoverFilters(), status: 'subscribed' })).toBe(false);
  });
});
