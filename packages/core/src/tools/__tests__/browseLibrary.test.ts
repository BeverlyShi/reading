/**
 * browse_library：MCP 唯一的读入口，三档钻取。
 *
 * 覆盖：不传参给主题总览（含未归类与总书数）、传 topic_id 给书单（含 uncategorized 那档）、
 * 传 book_id 读原文（HTML 剥成纯文本、翻页、读完为止）、book_id 不存在、音视频没有文字稿时的三种状态（未转写 / 转写中 / 转写失败）。
 */

import { describe, it, expect, vi } from 'vitest';

import { browseLibrary } from '../browseLibrary.js';
import { book, deps, topic } from './stubs.js';

const books = [
  book({ id: 'b1', title: '活着', author: '余华', createdAt: 100, topicId: 't1' }),
  book({ id: 'b2', title: '许三观卖血记', createdAt: 300, topicId: 't1' }),
  book({
    id: 'b3', title: '未归类的一篇', format: 'article', createdAt: 200,
    sourceUrl: 'https://x.com/a',
  }),
  book({ id: 'b4', title: '一期播客', format: 'transcript', createdAt: 400, transcriptReady: false }),
];

const topics = [
  topic({ id: 't1', name: '余华', summary: '同一个作者的几本', source: 'user' }),
  topic({ id: 't2', name: '空主题' }),
];

const library = (patch = {}) => deps({
  listBooks: async () => books,
  listTopics: async () => topics,
  ...patch,
});

describe('browse_library · 第 1 档（不传参）', () => {
  it('给主题总览 + 未归类那一档 + 全库书数', async () => {
    const result = await browseLibrary({}, library()) as {
      total_books: number;
      topics: Array<Record<string, unknown>>;
      uncategorized: Record<string, unknown>;
    };

    expect(result.total_books).toBe(4);
    expect(result.topics).toEqual([
      { topic_id: 't1', name: '余华', books: 2 },
      { topic_id: 't2', name: '空主题', books: 0 },
    ]);
    expect(result.uncategorized).toEqual({ topic_id: 'uncategorized', name: '未归类', books: 2 });
  });

  it('不碰原文取数——总览这一档不该把正文拖回来', async () => {
    const getBookRawText = vi.fn();
    await browseLibrary({}, library({ getBookRawText }));
    expect(getBookRawText).not.toHaveBeenCalled();
  });
});

describe('browse_library · 第 2 档（topic_id）', () => {
  it('列该主题下的书，最近导入的排前面，字段语义化', async () => {
    const result = await browseLibrary({ topic_id: 't1' }, library()) as {
      topic_name: string; book_count: number; books: Array<Record<string, unknown>>;
    };

    expect(result.topic_name).toBe('余华');
    expect(result.book_count).toBe(2);
    expect(result.books.map(b => b.book_id)).toEqual(['b2', 'b1']);
    expect(result.books[1]).toMatchObject({ title: '活着', author: '余华', status: '正常' });
  });

  it('topic_id 传 uncategorized → 列还没归类的书', async () => {
    const result = await browseLibrary({ topic_id: 'uncategorized' }, library()) as {
      topic_name: string; books: Array<Record<string, unknown>>;
    };

    expect(result.topic_name).toBe('未归类');
    expect(result.books.map(b => b.book_id)).toEqual(['b4', 'b3']);
    expect(result.books[1]).toMatchObject({ source_url: 'https://x.com/a', type: 'article' });
  });

  it('转写句还没落库的转写类书 → 按 app 里的任务状态报「未转写 / 转写中 / 转写失败」，无头侧没有状态按未转写', async () => {
    const statusOf = async (patch: Record<string, unknown>) => {
      const result = await browseLibrary({ topic_id: 'uncategorized' }, library(patch)) as {
        books: Array<{ book_id: string; status: string }>;
      };
      return result.books.find(b => b.book_id === 'b4')!.status;
    };
    expect(await statusOf({})).toBe('未转写');
    expect(await statusOf({ getTranscribeState: async () => 'idle' })).toBe('未转写');
    expect(await statusOf({ getTranscribeState: async () => 'transcribing' })).toBe('转写中');
    expect(await statusOf({ getTranscribeState: async () => 'failed' })).toBe('转写失败');
  });

  it('topic_id 不存在 → 报错并指路，不静默给空书单', async () => {
    await expect(browseLibrary({ topic_id: 'nope' }, library())).rejects.toThrow(/browse_library/);
  });
});

describe('browse_library · 第 3 档（book_id）', () => {
  const article = (text: string) => library({ getBookRawText: async () => text });

  it('读原文：HTML 剥成纯文本，带总字数与「读完了」', async () => {
    const result = await browseLibrary(
      { book_id: 'b3' },
      article('<p>第一段</p><p>第二段</p>'),
    ) as Record<string, unknown>;

    expect(result).toMatchObject({
      book_id: 'b3',
      title: '未归类的一篇',
      offset: 0,
      has_more: false,
      text: '第一段\n\n第二段',
    });
    expect(result.total_chars).toBe('第一段\n\n第二段'.length);
    expect(result).not.toHaveProperty('next_offset');
  });

  it('分页：max_chars 截断给 next_offset，照它翻页读到完', async () => {
    const long = '甲乙丙丁戊己庚辛';
    const first = await browseLibrary({ book_id: 'b3', max_chars: 3 }, article(long)) as {
      text: string; has_more: boolean; next_offset: number; returned_chars: number;
    };

    expect(first.text).toBe('甲乙丙');
    expect(first.returned_chars).toBe(3);
    expect(first.has_more).toBe(true);
    expect(first.next_offset).toBe(3);

    const second = await browseLibrary(
      { book_id: 'b3', offset: first.next_offset, max_chars: 100 },
      article(long),
    ) as { text: string; has_more: boolean; offset: number };

    expect(second.offset).toBe(3);
    expect(second.text).toBe('丁戊己庚辛');
    expect(second.has_more).toBe(false);
  });

  it('转写中 → 只给状态说明，不去读正文', async () => {
    const getBookRawText = vi.fn();
    const result = await browseLibrary({ book_id: 'b4' }, library({
      getBookRawText, getTranscribeState: async () => 'transcribing',
    })) as { status: string; note: string; text?: string };

    expect(result.status).toBe('转写中');
    expect(result.note).toContain('不要重复提交');
    expect(result.text).toBeUndefined();
    expect(getBookRawText).not.toHaveBeenCalled();
  });

  it('未转写 → 指路 transcribe_media 并说明用户自付费', async () => {
    const result = await browseLibrary({ book_id: 'b4' }, library()) as { status: string; note: string };
    expect(result.status).toBe('未转写');
    expect(result.note).toMatch(/transcribe_media/);
    expect(result.note).toMatch(/用户自付费，一小时约 ¥0\.1/);
  });

  it('没有纯文本正文（EPUB 那种）→ 说清读不到，不装作空书', async () => {
    const result = await browseLibrary({ book_id: 'b1' }, article('')) as {
      status: string; note: string;
    };

    expect(result.status).toBe('无可读原文');
    expect(result.note).toContain('EPUB');
  });

  it('book_id 不存在 → 报错并指回前两档拿 id', async () => {
    await expect(browseLibrary({ book_id: 'zzz' }, library())).rejects.toThrow(/topic_id/);
  });

  it('book_id 与 topic_id 同传 → book_id 优先，直接读原文', async () => {
    const result = await browseLibrary(
      { book_id: 'b3', topic_id: 't1' },
      article('正文'),
    ) as { text: string; book_id: string };

    expect(result.book_id).toBe('b3');
    expect(result.text).toBe('正文');
  });
});
