/**
 * browse_library：回答「库里有什么」。
 *
 * 覆盖：无参数给主题总览（不是一张平铺书单）、按主题 / 书名过滤、索引三态翻成人话、
 * topic_id 不存在时报得让模型能自救。
 */

import { describe, it, expect } from 'vitest';

import { browseLibrary } from '../browseLibrary.js';
import { book, deps, status, topic } from './stubs.js';

const books = [
  book({ id: 'b1', title: '活着', author: '余华', createdAt: 100, topicId: 't1' }),
  book({ id: 'b2', title: '许三观卖血记', createdAt: 300, topicId: 't1' }),
  book({ id: 'b3', title: '未归类的一篇', format: 'article', createdAt: 200 }),
];

const topics = [
  topic({ id: 't1', name: '余华', summary: '同一个作者的几本', source: 'user' }),
  topic({ id: 't2', name: '空主题' }),
];

const library = (patch = {}) => deps({
  listBooks: async () => books,
  listTopics: async () => topics,
  listIndexStatus: async () => [
    status('b1', 'done'),
    status('b2', 'pending'),
    status('b3', 'error'),
  ],
  ...patch,
});

describe('browse_library', () => {
  it('不带参数 → 主题总览 + 未归类计数 + 最近导入的几本', async () => {
    const result = await browseLibrary({}, library()) as {
      total_books: number;
      topics: Array<Record<string, unknown>>;
      uncategorized_books: number;
      recent_books: Array<{ book_id: string }>;
    };

    expect(result.total_books).toBe(3);
    expect(result.topics).toEqual([
      { topic_id: 't1', name: '余华', summary: '同一个作者的几本', books: 2, source: 'user' },
      { topic_id: 't2', name: '空主题', books: 0, source: 'ai' },
    ]);
    expect(result.uncategorized_books).toBe(1);
    // 最近导入的排前面
    expect(result.recent_books.map(b => b.book_id)).toEqual(['b2', 'b3', 'b1']);
  });

  it('topic_id → 只列这个主题下的书，出参给主题名而不是只给 id', async () => {
    const result = await browseLibrary({ topic_id: 't1' }, library()) as {
      topic_name: string; matched: number; books: Array<Record<string, unknown>>;
    };

    expect(result.topic_name).toBe('余华');
    expect(result.matched).toBe(2);
    expect(result.books.map(b => b.book_id)).toEqual(['b2', 'b1']);
    expect(result.books[1]).toMatchObject({ title: '活着', author: '余华', topic: '余华' });
  });

  it('query → 按书名 / 作者过滤，未归类的书 topic 为 null', async () => {
    const result = await browseLibrary({ query: '未归类' }, library()) as {
      matched: number; books: Array<{ book_id: string; topic: string | null }>;
    };

    expect(result.matched).toBe(1);
    expect(result.books[0]).toMatchObject({ book_id: 'b3', topic: null });
  });

  it('索引状态翻成人话三态，查不到状态行的书按「索引构建中」', async () => {
    const result = await browseLibrary({ limit: 50 }, library()) as {
      recent_books: Array<{ book_id: string; index_status: string }>;
    };
    const states = Object.fromEntries(result.recent_books.map(b => [b.book_id, b.index_status]));
    expect(states).toEqual({ b1: '可搜', b2: '索引构建中', b3: '索引失败' });

    const noStatus = await browseLibrary({}, library({ listIndexStatus: async () => [] })) as {
      recent_books: Array<{ index_status: string }>;
    };
    expect(noStatus.recent_books.every(b => b.index_status === '索引构建中')).toBe(true);
  });

  it('topic_id 不存在 → 报错并指路，不静默给空书单', async () => {
    await expect(browseLibrary({ topic_id: 'nope' }, library())).rejects.toThrow(/browse_library/);
  });
});
