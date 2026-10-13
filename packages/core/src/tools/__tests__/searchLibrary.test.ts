/**
 * search_library：在正文里检索。
 *
 * 覆盖：topic_id 展开成主题下的书（与 book_ids 取并集）、命中带 chunk_id（read_source_context
 * 的入口）、索引没建好的书要在结果开头点名说出来、一本就绪的都没有时不给假空结果。
 */

import { describe, it, expect, vi } from 'vitest';

import { searchLibrary } from '../searchLibrary.js';
import { book, deps, hit, status } from './stubs.js';

const books = [
  book({ id: 'b1', title: '活着', topicId: 't1' }),
  book({ id: 'b2', title: '许三观卖血记', topicId: 't1' }),
  book({ id: 'b3', title: '别的书' }),
];

const allDone = [status('b1', 'done'), status('b2', 'done'), status('b3', 'done')];

const searchable = (patch = {}) => deps({
  listBooks: async () => books,
  listIndexStatus: async () => allDone,
  ...patch,
});

describe('search_library', () => {
  it('topic_id 展开成该主题下的所有书，与 book_ids 取并集', async () => {
    const searchBooks = vi.fn().mockResolvedValue([hit()]);
    await searchLibrary(
      { query: '苦难', topic_id: 't1', book_ids: ['b3'] },
      searchable({ searchBooks }),
    );

    expect([...searchBooks.mock.calls[0][0].searchableBookIds].sort()).toEqual(['b1', 'b2', 'b3']);
  });

  it('不传范围即全库；每条命中带 chunk_id', async () => {
    const searchBooks = vi.fn().mockResolvedValue([hit()]);
    const result = await searchLibrary({ query: '苦难' }, searchable({ searchBooks })) as {
      searched_books: number; passages: Array<Record<string, unknown>>;
    };

    expect(result.searched_books).toBe(3);
    expect(result.passages[0]).toMatchObject({
      rank: 1, chunk_id: 'c1', book_id: 'b1', book_title: '活着', chapter: '第三章', quotable: true,
    });
  });

  it('范围里有书没索引好 → 警告排在结果最前面，点名书名与状态，且不把它算进检索范围', async () => {
    const searchBooks = vi.fn().mockResolvedValue([hit()]);
    const result = await searchLibrary({ query: '苦难' }, searchable({
      searchBooks,
      listIndexStatus: async () => [status('b1', 'done'), status('b2', 'pending'), status('b3', 'error')],
    })) as { warning: string; searched_books: number };

    expect(Object.keys(result)[0]).toBe('warning');
    expect(result.warning).toContain('《许三观卖血记》索引构建中');
    expect(result.warning).toContain('《别的书》索引失败');
    expect(result.searched_books).toBe(1);
    expect(searchBooks.mock.calls[0][0].searchableBookIds).toEqual(['b1']);
  });

  it('范围内一本就绪的都没有 → 不检索、不给空 passages，直接把话说清楚', async () => {
    const searchBooks = vi.fn();
    await expect(searchLibrary({ query: '苦难' }, searchable({
      searchBooks,
      listIndexStatus: async () => [],
    }))).rejects.toThrow(/索引构建中/);
    expect(searchBooks).not.toHaveBeenCalled();
  });

  it('topic_id 下没有书 / book_ids 全不在库里 → 报错并指路 browse_library', async () => {
    await expect(searchLibrary({ query: 'q', topic_id: 'nope' }, searchable()))
      .rejects.toThrow(/browse_library/);
    await expect(searchLibrary({ query: 'q', book_ids: ['zzz'] }, searchable()))
      .rejects.toThrow(/browse_library/);
  });

  it('英文界面：警告与报错是英文', async () => {
    const en = (patch = {}) => searchable({ uiLanguage: async () => 'en', ...patch });
    const result = await searchLibrary({ query: 'pain' }, en({
      searchBooks: vi.fn().mockResolvedValue([hit()]),
      listIndexStatus: async () => [status('b1', 'done'), status('b2', 'pending'), status('b3', 'error')],
    })) as { warning: string };
    expect(result.warning).toBe(
      'Note: "许三观卖血记" is still being indexed; "别的书" failed to index. These results do not include their content.',
    );
    await expect(searchLibrary({ query: 'q' }, en({ listIndexStatus: async () => [] })))
      .rejects.toThrow(/No search was run this time/);
    await expect(searchLibrary({ query: 'q', topic_id: 'nope' }, en())).rejects.toThrow(/^Topic "nope" has no books/);
  });
});
