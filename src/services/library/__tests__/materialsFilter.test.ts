// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { matchesMaterialQuery, sourceHost } from '../materialsFilter';

function book(id: string, format: Book['format'], createdAt: number, extra: Partial<Book> = {}): Book {
  return { id, filePath: `/${id}`, title: id.toUpperCase(), author: '', language: 'zh', format, createdAt, ...extra };
}

function question(rel: string, bookIds: string[] = [], linkNames: string[] = []): WikiPage {
  return { rel, bookIds, linkNames } as unknown as WikiPage;
}

describe('materialsFilter', () => {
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
