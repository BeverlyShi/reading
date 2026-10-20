// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { filterBooks, matchesMaterialQuery, sortBooksByCreatedAt, sourceHost, UNCLASSIFIED } from '../materialsFilter';

function book(id: string, format: Book['format'], createdAt: number, extra: Partial<Book> = {}): Book {
  return { id, filePath: `/${id}`, title: id.toUpperCase(), author: '', language: 'zh', format, createdAt, ...extra };
}

function question(rel: string, bookIds: string[] = [], linkNames: string[] = []): WikiPage {
  return { rel, bookIds, linkNames } as unknown as WikiPage;
}

describe('materialsFilter', () => {
  it('排序支持新→旧与旧→新', () => {
    const rows = [book('a', 'epub', 100), book('b', 'epub', 300), book('c', 'epub', 200)];
    expect(sortBooksByCreatedAt(rows, 'newest').map(row => row.id)).toEqual(['b', 'c', 'a']);
    expect(sortBooksByCreatedAt(rows, 'oldest').map(row => row.id)).toEqual(['a', 'c', 'b']);
  });

  it('筛选：组内是或、两组之间是且，空的那组不筛', () => {
    const rows = [book('a', 'epub', 100), book('b', 'article', 200), book('c', 'epub', 300)];
    const map = new Map([['a', ['questions/读书.md']], ['b', ['questions/写作.md']]]);
    const pick = (formats: string[], topics: string[]) => filterBooks(rows, { formats, topics }, map).map(row => row.id);

    expect(pick([], [])).toEqual(['a', 'b', 'c']);
    expect(pick(['article'], [])).toEqual(['b']);
    expect(pick([], ['questions/读书.md', 'questions/写作.md'])).toEqual(['a', 'b']);
    expect(pick(['epub'], ['questions/写作.md'])).toEqual([]);
    expect(pick(['epub'], ['questions/读书.md'])).toEqual(['a']);
  });

  it('筛选：「未归类」是主题组里的一项，和真主题之间是或', () => {
    const rows = [book('a', 'epub', 100), book('b', 'article', 200), book('c', 'epub', 300)];
    const map = new Map([['a', ['questions/读书.md']]]);
    const pick = (formats: string[], topics: string[]) => filterBooks(rows, { formats, topics }, map).map(row => row.id);

    expect(pick([], [UNCLASSIFIED])).toEqual(['b', 'c']);
    expect(pick([], [UNCLASSIFIED, 'questions/读书.md'])).toEqual(['a', 'b', 'c']);
    expect(pick(['epub'], [UNCLASSIFIED])).toEqual(['c']);
  });

  it('归属口径：只看主题页头 book_ids，正文引用的书不算', () => {
    const index = { byType: { question: [
      question('questions/如何读书.md', ['a']),
      question('questions/写作.md', ['c'], ['book:b', '概念页']),
    ] } } as unknown as WikiIndex;
    const map = buildBookTopicIndex(index);
    expect(map.get('a')).toEqual(['questions/如何读书.md']);
    expect(map.get('c')).toEqual(['questions/写作.md']);
    expect(map.has('b')).toBe(false);
  });

  it('搜索匹配标题或来源域名，不分大小写；来源取不到时只看标题', () => {
    const withUrl = book('a', 'article', 1, { title: 'Harness 笔记', sourceUrl: 'https://www.Example.com/p' });
    expect(matchesMaterialQuery(withUrl, 'harness')).toBe(true);
    expect(matchesMaterialQuery(withUrl, 'example')).toBe(true);
    expect(matchesMaterialQuery(withUrl, 'www')).toBe(false);
    expect(matchesMaterialQuery(withUrl, '  ')).toBe(true);
    expect(matchesMaterialQuery(book('b', 'epub', 1, { sourceUrl: '不是网址' }), '网址')).toBe(false);
    expect(sourceHost('https://www.example.com/x')).toBe('example.com');
    expect(sourceHost(undefined)).toBeNull();
  });
});
