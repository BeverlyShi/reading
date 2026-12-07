/**
 * 书库读写走 getApi()（任务 16b）：进度防抖合并、书库整份加载的换算、服务推来的资料与进度变更进实体缓存前的换算。
 * getApi() 换成桩，只看调了什么、换算对不对。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, BookMeta, ChangeMessage } from '@reading/core/api';

vi.mock('@/services/env', () => ({ isDesktop: () => true }));
vi.mock('@/services/parsers', () => ({ getParser: () => null, hasParserFor: () => false }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ root: null }) } }));

import { __setApiForTests } from '@/services/api';
import { adaptLibraryChanges } from '@/services/api/libraryChanges';
import { getAllBooks, saveProgress } from '@/services/bookService';
import { coverToDataUrl, mergeBookMeta, metaToBook } from '../bookMeta';
import { __resetProgressWriter, flushProgressWrites, PROGRESS_DEBOUNCE_MS } from '../progressWriter';
import { __resetEntityCache, getEntitySnapshot, replaceScope } from '@/stores/entityCache';
import type { Book } from '@/types/book';

const meta = (id: string, over: Partial<BookMeta> = {}): BookMeta => ({
  id, title: id, author: '', language: 'zh', format: 'epub', filePath: `/${id}.epub`, relPath: null, fileHash: null,
  mediaPath: null, sourceUrl: null, transcriptReady: false, totalChars: null, createdAt: 1, firstOpenedAt: null,
  aiSummary: null, tags: [], topicId: null, topicSource: null, hasCover: false, version: 0, ...over,
});

let calls: Array<[string, unknown]>;
let results: Record<string, (args: unknown) => unknown>;

beforeEach(() => {
  calls = [];
  results = {};
  const api: ApiClient = {
    call: (async (op: string, args: unknown) => {
      calls.push([op, args]);
      return results[op]?.(args) ?? null;
    }) as ApiClient['call'],
    onChange: () => () => {},
  };
  __setApiForTests(api);
  __resetProgressWriter();
  __resetEntityCache();
});
afterEach(() => {
  vi.useRealTimers();
  __setApiForTests(null);
});

describe('进度防抖', () => {
  it('同一份资料连着存几笔：只发最后一笔 progress.save，调用方一起等它落定', async () => {
    vi.useFakeTimers();
    const a = saveProgress('a', { progressPercent: 10, lastReadAt: 1 });
    const b = saveProgress('a', { progressPercent: 20, lastReadAt: 2, cfiPosition: 'cfi', currentChapter: '一' });
    const other = saveProgress('b', { progressPercent: 150 });
    await vi.advanceTimersByTimeAsync(PROGRESS_DEBOUNCE_MS - 1);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([a, b, other]);
    expect(calls).toEqual([
      ['progress.save', { bookId: 'a', progressPercent: 20, currentChapter: '一', lastReadAt: 2, position: 'cfi' }],
      // 百分比夹到 0–100
      ['progress.save', { bookId: 'b', progressPercent: 100, currentChapter: null, lastReadAt: null, position: null }],
    ]);
  });

  it('flush：没到期的立刻写出去；写失败交给调用方', async () => {
    results['progress.save'] = () => { throw new Error('disk full'); };
    const p = saveProgress('a', { progressPercent: 5 });
    await flushProgressWrites();
    expect(calls.map(c => c[0])).toEqual(['progress.save']);
    await expect(p).rejects.toThrow('disk full');
  });
});

describe('整份加载书库', () => {
  it('books.list + progress.list；有封面的取封面，epub / pdf 取目录，换算成界面的 Book', async () => {
    results['books.list'] = () => [
      meta('e', { hasCover: true, topicSource: 'user', relPath: 'AI/e.epub', tags: ['x'] }),
      meta('t', { format: 'transcript', transcriptReady: true, mediaPath: '/m.mp3' }),
    ];
    results['progress.list'] = () => [{ bookId: 'e', progressPercent: 30, currentChapter: null, lastReadAt: 9, position: 'cfi' }];
    results['books.cover'] = () => ({ mime: 'image/png', data: 'AAA' });
    results['books.toc'] = () => [{ id: '1', label: '一', href: 'c1', subitems: [] }];

    const books = await getAllBooks();
    expect(calls.map(c => c[0]).sort()).toEqual(['books.cover', 'books.list', 'books.toc', 'progress.list']);
    expect(books[0]).toMatchObject({
      id: 'e', coverData: 'data:image/png;base64,AAA', toc: [{ id: '1', label: '一', href: 'c1', subitems: [] }],
      topicSource: 'user', relPath: 'AI/e.epub', tags: ['x'], firstOpenedAt: null,
      progress: { progressPercent: 30, lastReadAt: 9, cfiPosition: 'cfi' },
    });
    expect(books[0].transcriptReady).toBeUndefined();
    expect(books[1]).toMatchObject({ id: 't', topicSource: 'ai', transcriptReady: true, mediaPath: '/m.mp3', coverData: undefined, toc: undefined, progress: undefined });
  });

  it('封面不是 data URL 的老数据原样还回去', () => {
    expect(coverToDataUrl({ mime: '', data: 'https://img/x.png' })).toBe('https://img/x.png');
    expect(coverToDataUrl(null)).toBeUndefined();
  });
});

describe('服务推来的变更进缓存前的换算', () => {
  const batch = (changes: unknown[], seq = 1): ChangeMessage =>
    ({ type: 'changes', seq, instance: 'svc', origin: 'agent', requestId: null, at: 0, changes }) as ChangeMessage;

  it('book upsert 合进已有那本：封面、目录沿用；内容没变就还是原对象', () => {
    const existing: Book = { ...metaToBook(meta('a', { hasCover: true })), coverData: 'data:x', toc: [] };
    delete existing.progress;
    replaceScope('library', { books: [existing], libraryReady: true });

    const same = adaptLibraryChanges(batch([{ entity: 'book', op: 'upsert', key: 'a', data: meta('a', { hasCover: true, version: 3 }) }]));
    expect(same.type === 'changes' && same.changes[0]).toMatchObject({ data: existing });
    expect(same.type === 'changes' && (same.changes[0] as { data: unknown }).data).toBe(existing);

    const renamed = adaptLibraryChanges(batch([{ entity: 'book', op: 'upsert', key: 'a', data: meta('a', { title: '新名', hasCover: true }) }], 2));
    const data = renamed.type === 'changes' ? (renamed.changes[0] as { data: Book }).data : null;
    expect(data).toMatchObject({ title: '新名', coverData: 'data:x', toc: [] });
    expect(mergeBookMeta(existing, meta('a', { hasCover: false })).coverData).toBeUndefined();
  });

  it('progress：比缓存里旧的那笔丢掉（防抖落库后才回来的批次不让位置往回跳）', () => {
    replaceScope('library', { books: [], progress: [{ bookId: 'a', progressPercent: 50, currentChapter: null, lastReadAt: 200, position: 'new' }] });
    const stale = adaptLibraryChanges(batch([
      { entity: 'progress', op: 'upsert', key: 'a', data: { bookId: 'a', progressPercent: 40, currentChapter: null, lastReadAt: 100, position: 'old' } },
      { entity: 'progress', op: 'upsert', key: 'b', data: { bookId: 'b', progressPercent: 1, currentChapter: null, lastReadAt: 1, position: null } },
    ]));
    expect(stale.type === 'changes' && stale.changes.map(c => c.key)).toEqual(['b']);
    expect(getEntitySnapshot().progress.get('a')?.position).toBe('new');
  });
});
