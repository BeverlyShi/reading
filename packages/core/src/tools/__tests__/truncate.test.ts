/**
 * 截断与分页的尾行提示：截了必须说出来，否则模型会把前 N 条当全部。
 */

import { describe, it, expect } from 'vitest';

import { listTier, paginateText, truncateList } from '../truncate.js';

describe('truncateList', () => {
  it('没超上限时原样给回，不挂多余的提示', () => {
    const result = truncateList(['a', 'b'], 30, '加 feed 缩小范围');
    expect(result).toEqual({ items: ['a', 'b'], total: 2 });
  });

  it('超了就截断，并说清还剩多少、下一步怎么缩小范围', () => {
    const items = Array.from({ length: 33 }, (_, i) => i);
    const result = truncateList(items, 30, '加 feed 或 period 缩小范围');
    expect(result.items).toHaveLength(30);
    expect(result.total).toBe(33);
    expect(result.note).toBe('返回前 30 条，还有 3 条，加 feed 或 period 缩小范围');
  });

  it('英文界面下尾行说英文', () => {
    const items = Array.from({ length: 33 }, (_, i) => i);
    const result = truncateList(items, 30, 'add feed or period to narrow it down', 'en');
    expect(result.note).toBe('Showing the first 30, 3 more; add feed or period to narrow it down');
  });
});

describe('paginateText', () => {
  const defaults = { maxChars: 10, cap: 20 };

  it('读得完时不给 next_offset，也不催模型翻页', () => {
    const page = paginateText('12345', {}, defaults);
    expect(page).toEqual({
      text: '12345', offset: 0, returned_chars: 5, total_chars: 5, has_more: false,
    });
  });

  it('没读完时给下一段起点，并说清怎么接着读', () => {
    const page = paginateText('1234567890ABC', { max_chars: 5 }, defaults);
    expect(page.text).toBe('12345');
    expect(page.has_more).toBe(true);
    expect(page.next_offset).toBe(5);
    expect(page.note).toBe('还没读完，把 next_offset=5 填进 offset 接着读');
  });

  it('英文界面下翻页提示说英文', () => {
    const page = paginateText('1234567890ABC', { max_chars: 5 }, defaults, 'en');
    expect(page.note).toBe('Not finished yet; pass next_offset=5 as offset to keep reading');
  });

  it('照着 next_offset 接着读，读到底 has_more 转 false', () => {
    const full = '1234567890ABC';
    const first = paginateText(full, { max_chars: 5 }, defaults);
    const second = paginateText(full, { offset: first.next_offset, max_chars: 20 }, defaults);
    expect(second.offset).toBe(5);
    expect(second.text).toBe('67890ABC');
    expect(second.has_more).toBe(false);
  });

  it('max_chars 写成字符串也认，超过上限夹回 cap', () => {
    expect(paginateText('1234567890ABC', { max_chars: '3' }, defaults).returned_chars).toBe(3);
    expect(paginateText('1234567890ABC', { max_chars: 999 }, defaults).returned_chars).toBe(13);
  });

  it('offset 越界当读完，不炸也不回负数', () => {
    const page = paginateText('12345', { offset: 99 }, defaults);
    expect(page).toMatchObject({ offset: 5, returned_chars: 0, has_more: false });
  });
});

describe('listTier', () => {
  it('默认 30 / 100 两道线：≤30 平铺、≤100 精简、更多给分组概况', () => {
    expect(listTier(0)).toBe('full');
    expect(listTier(30)).toBe('full');
    expect(listTier(31)).toBe('compact');
    expect(listTier(100)).toBe('compact');
    expect(listTier(101)).toBe('summary');
  });

  it('线可以由调用方给', () => {
    expect(listTier(6, { full: 5, compact: 10 })).toBe('compact');
    expect(listTier(11, { full: 5, compact: 10 })).toBe('summary');
  });
});
