// @vitest-environment node
/**
 * 导入落盘（主题即文件夹 · 批 2b）：新布局下导入完成后把书落进目标文件夹，本地 epub / pdf 按内容指纹查重，
 * 网址 PDF 复制进 wiki 后删掉数据目录 pdfs/ 里下载的那份；老布局一切照旧（不算指纹、不落盘）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  folderRoot: null as string | null,
  invoke: vi.fn(),
  execute: vi.fn(async () => ({ rowsAffected: 1 })),
  select: vi.fn(async (_sql: string, _params?: unknown[]) => [] as unknown[]),
  placeNewBook: vi.fn(),
  removeBookFiles: vi.fn(async () => {}),
  deepParse: vi.fn(async () => ({ totalChars: 10, rawText: '' })),
}));

vi.mock('@/platform', () => ({ invoke: h.invoke }));
vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/db', () => ({ getDb: async () => ({ execute: h.execute, select: h.select }) }));
vi.mock('@/services/parsers', () => ({
  hasParserFor: (path: string) => !/\.(jpg|docx)$/i.test(path),
  getParser: () => ({
    quickParse: async () => ({ title: '论文', author: '某人', language: 'zh', coverData: null, format: 'pdf', toc: [] }),
    deepParse: h.deepParse,
  }),
}));
vi.mock('@/services/sources/bookFolders', () => ({ placeNewBook: h.placeNewBook, removeBookFiles: h.removeBookFiles }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ root: h.folderRoot ?? '/legacy' }) } }));
vi.mock('@/services/wiki/wikiLayoutFlag', () => ({ isWikiLayoutV2: (root: string) => root === h.folderRoot }));

import { importBook, removeBook } from '../bookService';

beforeEach(() => {
  vi.clearAllMocks();
  h.folderRoot = null;
  h.select.mockImplementation(async () => []);
  h.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'file_sha1') return 'hash-1';
    if (cmd === 'download_remote_pdf') return '/data/pdfs/abc.pdf';
    return undefined;
  });
  h.placeNewBook.mockImplementation(async (_book: unknown, destDir: string) => ({
    relPath: `${destDir ?? '待整理'}/论文.pdf`, fileHash: 'hash-1', filePath: `/wiki/${destDir ?? '待整理'}/论文.pdf`,
  }));
});

describe('importBook 落盘', () => {
  it('老布局：不算指纹、不落盘，返回的书与以前一样', async () => {
    const book = await importBook({ type: 'path', path: '/Users/me/论文.pdf' });
    expect(h.invoke).not.toHaveBeenCalledWith('file_sha1', expect.anything());
    expect(h.placeNewBook).not.toHaveBeenCalled();
    expect(book.filePath).toBe('/Users/me/论文.pdf');
    expect(book).not.toHaveProperty('relPath');
  });

  it('新布局：落进调用方给的文件夹，副本路径、rel_path、指纹并进返回的书', async () => {
    h.folderRoot = '/wiki';
    const book = await importBook({ type: 'path', path: '/Users/me/论文.pdf' }, undefined, undefined, undefined, null, { destDir: 'AI/论文' });
    expect(h.invoke).toHaveBeenCalledWith('file_sha1', { path: '/Users/me/论文.pdf' });
    expect(h.placeNewBook).toHaveBeenCalledWith(expect.objectContaining({ id: book.id, format: 'pdf', filePath: '/Users/me/论文.pdf' }), 'AI/论文');
    expect(book).toMatchObject({ relPath: 'AI/论文/论文.pdf', fileHash: 'hash-1', filePath: '/wiki/AI/论文/论文.pdf' });
  });

  it('新布局：原件已在 wiki 里（文件监听认出放进来的）→ 不再复制，直接以这个 rel 记位置与指纹', async () => {
    h.folderRoot = '/wiki';
    const book = await importBook({ type: 'path', path: '/wiki/AI/论文.pdf' }, undefined, undefined, undefined, null, {
      destDir: 'AI', inPlaceRel: 'AI/论文.pdf',
    });
    expect(h.placeNewBook).not.toHaveBeenCalled();
    expect(book).toMatchObject({ relPath: 'AI/论文.pdf', fileHash: 'hash-1', filePath: '/wiki/AI/论文.pdf' });
    expect(h.execute).toHaveBeenCalledWith('UPDATE books SET rel_path = ?, file_hash = ? WHERE id = ?', ['AI/论文.pdf', 'hash-1', book.id]);
  });

  it('新布局：没有解析器的格式只存放不解析，文件名连扩展名当标题，source_hash 记下来', async () => {
    h.folderRoot = '/wiki';
    const book = await importBook({ type: 'path', path: '/Users/me/报告.docx' }, undefined, undefined, undefined, undefined, { destDir: 'AI' });
    expect(book).toMatchObject({ format: 'file', title: '报告.docx' });
    expect(h.deepParse).not.toHaveBeenCalled();
    expect(h.placeNewBook).toHaveBeenCalled();
    const insert = (h.execute.mock.calls as unknown as Array<[string, unknown[]]>).find(call => call[0].includes('INSERT INTO books'))!;
    expect(insert[1]).toContain('hash-1');
    const image = await importBook({ type: 'path', path: '/Users/me/IMG_1.JPG' });
    expect(image.format).toBe('image');
  });

  it('新布局：撞重复时报出已有的那本，调用方才能决定跳过还是加引用', async () => {
    h.folderRoot = '/wiki';
    h.select.mockImplementation(async (sql: string) => (sql.includes('file_hash') ? [{ id: 'old' }] : []));
    await expect(importBook({ type: 'path', path: '/elsewhere/任意.mp3' })).rejects.toMatchObject({ message: 'DUPLICATE', existingBookId: 'old' });
  });

  it('新布局：内容指纹撞上库里已有的书 → DUPLICATE，不落库', async () => {
    h.folderRoot = '/wiki';
    h.select.mockImplementation(async (sql: string) => (sql.includes('file_hash') ? [{ id: 'old' }] : []));
    await expect(importBook({ type: 'path', path: '/elsewhere/同一份.pdf' })).rejects.toThrow('DUPLICATE');
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('新布局的网址 PDF：复制进 wiki 后，等正文解析完删掉 pdfs/ 里下载的那份', async () => {
    h.folderRoot = '/wiki';
    const book = await importBook({ type: 'path', path: 'https://example.com/paper.pdf' });
    expect(book.filePath).toBe('/wiki/待整理/论文.pdf');
    await vi.waitFor(() => expect(h.invoke).toHaveBeenCalledWith('remove_downloaded_pdf', { path: '/data/pdfs/abc.pdf' }));
    // 网址来源不算本地指纹
    expect(h.invoke).not.toHaveBeenCalledWith('file_sha1', expect.anything());
  });

  it('老布局的网址 PDF：下载的那份留着（它就是阅读器读的文件）', async () => {
    await importBook({ type: 'path', path: 'https://example.com/paper.pdf' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(h.invoke).not.toHaveBeenCalledWith('remove_downloaded_pdf', expect.anything());
  });
});

describe('removeBook 清理', () => {
  const row = (over: Record<string, unknown>) => ({ file_path: '/x', format: 'pdf', source_url: null, media_path: null, rel_path: null, ...over });
  const sqls = () => (h.execute.mock.calls as unknown[][]).map(call => String(call[0]));
  const invoked = () => (h.invoke.mock.calls as unknown[][]).map(call => call[0]);

  it('不分布局都补齐漏删：chunk_fts 行、订阅条目的已收录指向、文章图片、播客缓存', async () => {
    h.select.mockImplementation(async () => [row({ format: 'transcript', media_path: '/cache/transcribe/ab/audio.mp3' })]);
    await removeBook('b1');
    expect(sqls()).toEqual(expect.arrayContaining([
      'DELETE FROM chunk_fts WHERE book_id = ?',
      'UPDATE feed_items SET saved_book_id = NULL WHERE saved_book_id = ?',
    ]));
    expect(h.invoke).toHaveBeenCalledWith('delete_book_with_degrade', { input: { bookId: 'b1' } });
    expect(h.invoke).toHaveBeenCalledWith('remove_article_images', { bookId: 'b1' });
    expect(h.invoke).toHaveBeenCalledWith('remove_transcribe_cache', { mediaPath: '/cache/transcribe/ab/audio.mp3' });
    expect(h.removeBookFiles).not.toHaveBeenCalled();
  });

  it('老布局的网址 PDF：按下载路径删 pdfs/ 里那份', async () => {
    h.select.mockImplementation(async () => [row({ file_path: '/data/pdfs/abc.pdf', source_url: 'https://a.com/p.pdf' })]);
    await removeBook('b1');
    expect(h.invoke).toHaveBeenCalledWith('remove_downloaded_pdf', { path: '/data/pdfs/abc.pdf' });
  });

  it('新布局：删文件夹里的原文与摘录；网址 PDF 的副本在 wiki 里，pdfs/ 里迁移前的那份按网址删（不再拿 wiki 路径去撞主进程）', async () => {
    h.folderRoot = '/wiki';
    h.select.mockImplementation(async () => [row({ file_path: '/wiki/AI/p.pdf', source_url: 'https://a.com/p.pdf', rel_path: 'AI/p.pdf' })]);
    await removeBook('b1');
    expect(h.removeBookFiles).toHaveBeenCalledWith('/wiki', { id: 'b1', format: 'pdf', relPath: 'AI/p.pdf' });
    expect(h.invoke).toHaveBeenCalledWith('remove_downloaded_pdf', { url: 'https://a.com/p.pdf' });
    expect(h.invoke).not.toHaveBeenCalledWith('remove_downloaded_pdf', { path: '/wiki/AI/p.pdf' });
  });

  it('照片集：数据目录里的缩略图目录照样清', async () => {
    h.folderRoot = '/wiki';
    h.select.mockImplementation(async () => [row({ format: 'photos', rel_path: '待整理/旅行' })]);
    await removeBook('p1');
    expect(h.removeBookFiles).toHaveBeenCalledWith('/wiki', { id: 'p1', format: 'photos', relPath: '待整理/旅行' });
    expect(invoked()).toContain('remove_photo_album_files');
  });
});
