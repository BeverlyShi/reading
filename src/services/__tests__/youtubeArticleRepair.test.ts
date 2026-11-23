/**
 * 存量 YouTube「文章」改成音视频资料（youtubeArticleRepair）：只跑一次（settings 标记）、改 format 与规范链接、
 * file_path 撞 UNIQUE 时留原值、简介 HTML 转纯文本、清 para:N 旧进度、新布局下重写快照；
 * 以及视频页简介解析（youtubeMeta.parseWatchPageDescription）。用内存里的假库，不碰真库。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ rootLoaded: false }), subscribe: () => () => {} } }));

import { repairYouTubeArticles, YOUTUBE_ARTICLE_REPAIR_KEY, type YouTubeArticleRepairPorts } from '../youtubeArticleRepair';
import { parseWatchPageDescription } from '../youtubeMeta';

interface FakeBook { id: string; file_path: string; title: string; source_url: string | null; created_at: number; rel_path: string | null; format: string }

function fakePorts(books: FakeBook[], raw: Record<string, string>, progress: Record<string, string | null>, opts: { done?: boolean; root?: string | null } = {}) {
  const settings = new Map<string, string>(opts.done ? [[YOUTUBE_ARTICLE_REPAIR_KEY, '1']] : []);
  const rewriteSnapshot = vi.fn(async () => {});
  const ports: YouTubeArticleRepairPorts = {
    select: async <T,>(sql: string, params: unknown[] = []): Promise<T> => {
      if (sql.includes('FROM settings')) return (settings.has(String(params[0])) ? [{ value: settings.get(String(params[0])) }] : []) as T;
      if (sql.includes("format = 'article'")) {
        return books.filter(b => b.format === 'article' && (`${b.source_url}${b.file_path}`.includes('youtu'))) as T;
      }
      if (sql.includes('WHERE file_path = ? AND id <> ?')) return books.filter(b => b.file_path === params[0] && b.id !== params[1]).map(b => ({ id: b.id })) as T;
      if (sql.includes('FROM content_raw')) return (raw[String(params[0])] != null ? [{ raw_text: raw[String(params[0])] }] : []) as T;
      throw new Error(`unexpected select ${sql}`);
    },
    execute: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('UPDATE content_raw')) raw[String(params[1])] = String(params[0]);
      else if (sql.startsWith('UPDATE books')) {
        const b = books.find(x => x.id === params[2])!;
        if (books.some(x => x.id !== b.id && x.file_path === params[1])) throw new Error('UNIQUE constraint failed: books.file_path');
        Object.assign(b, { format: 'transcript', source_url: params[0], file_path: params[1] });
      } else if (sql.startsWith('UPDATE reading_progress')) {
        if (progress[String(params[0])]?.startsWith('para:')) progress[String(params[0])] = null;
      } else if (sql.startsWith('INSERT INTO settings')) settings.set(String(params[0]), String(params[1]));
      else throw new Error(`unexpected execute ${sql}`);
    },
    rewriteSnapshot,
    folderRoot: () => opts.root ?? null,
  };
  return { ports, settings, rewriteSnapshot };
}

const CANON = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

describe('repairYouTubeArticles', () => {
  it('YouTube 文章改成音视频资料：规范链接、简介转纯文本、清 para 进度、重写快照，记完成标记', async () => {
    const books: FakeBook[] = [
      { id: 'a', format: 'article', file_path: `${CANON}&list=PL1`, source_url: `${CANON}&list=PL1`, title: '视频', created_at: 5, rel_path: '待整理/视频.md' },
      { id: 'b', format: 'article', file_path: 'https://example.com/post', source_url: 'https://example.com/post', title: '文章', created_at: 6, rel_path: null },
    ];
    const raw = { a: '<p>第一段 &amp; 简介</p><p>00:30 第二段</p>', b: '<p>正文</p>' };
    const progress: Record<string, string | null> = { a: 'para:12', b: 'para:3' };
    const { ports, settings, rewriteSnapshot } = fakePorts(books, raw, progress, { root: '/wiki' });

    expect(await repairYouTubeArticles(ports)).toEqual(['a']);
    expect(books[0]).toMatchObject({ format: 'transcript', file_path: CANON, source_url: CANON });
    expect(books[1].format).toBe('article');
    expect(raw).toEqual({ a: '第一段 & 简介\n\n00:30 第二段', b: '<p>正文</p>' });
    expect(progress).toEqual({ a: null, b: 'para:3' });
    expect(rewriteSnapshot).toHaveBeenCalledWith(
      { id: 'a', title: '视频', format: 'transcript', filePath: CANON, createdAt: 5, sourceUrl: CANON },
      '待整理/视频.md',
    );
    expect(settings.has(YOUTUBE_ARTICLE_REPAIR_KEY)).toBe(true);
  });

  it('规范链接已被别的书占着（file_path UNIQUE）：file_path 留原值，照样改成音视频', async () => {
    const books: FakeBook[] = [
      { id: 'old', format: 'article', file_path: 'https://youtu.be/dQw4w9WgXcQ', source_url: 'https://youtu.be/dQw4w9WgXcQ', title: '老', created_at: 1, rel_path: null },
      { id: 'new', format: 'transcript', file_path: CANON, source_url: CANON, title: '新', created_at: 2, rel_path: null },
    ];
    const { ports, rewriteSnapshot } = fakePorts(books, {}, {}, { root: '/wiki' });
    expect(await repairYouTubeArticles(ports)).toEqual(['old']);
    expect(books[0]).toMatchObject({ format: 'transcript', file_path: 'https://youtu.be/dQw4w9WgXcQ', source_url: CANON });
    // 没落盘的不重写快照
    expect(rewriteSnapshot).not.toHaveBeenCalled();
  });

  it('跑过一次就不再跑；老布局不重写快照', async () => {
    const books: FakeBook[] = [
      { id: 'a', format: 'article', file_path: CANON, source_url: CANON, title: '视频', created_at: 5, rel_path: 'x.md' },
    ];
    const first = fakePorts(books, {}, {}, { done: true });
    expect(await repairYouTubeArticles(first.ports)).toEqual([]);
    expect(books[0].format).toBe('article');

    const second = fakePorts(books, {}, {}, { root: null });
    expect(await repairYouTubeArticles(second.ports)).toEqual(['a']);
    expect(second.rewriteSnapshot).not.toHaveBeenCalled();
  });
});

describe('parseWatchPageDescription', () => {
  it('优先读播放器数据里的全文简介，没有退回 description meta', () => {
    const html = '<meta name="description" content="开头一截&amp;…"><script>var ytInitialPlayerResponse = {"videoDetails":{"shortDescription":"第一行\\n00:30 第二行 \\"引号\\""}};</script>';
    expect(parseWatchPageDescription(html)).toBe('第一行\n00:30 第二行 "引号"');
    expect(parseWatchPageDescription('<meta name="description" content="开头一截&amp;…">')).toBe('开头一截&…');
    expect(parseWatchPageDescription('<html></html>')).toBe('');
  });
});
