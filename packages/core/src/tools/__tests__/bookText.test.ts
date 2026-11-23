/**
 * 文字版的生成：PDF 按页（无字页标注、扫描版不生成）、EPUB 按章、转写稿一句一行（整理过的优先）。
 * 取数走真实迁移建的内存库（bookTextSourceFromDb），另测一遍工具依赖上的取数（bookTextSourceFromDeps）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bookPagesStatements } from '../../bookPages.js';
import { makeMigratedDb, type TestDb } from '../../testing/db.js';
import { attachmentEpubText, bookTextOutcome, bookTextSourceFromDb, bookTextSourceFromDeps, buildBookText } from '../bookText.js';
import type { McpToolDeps } from '../types.js';

const NOW = new Date(2026, 10, 20, 9, 5);

let db: TestDb;

beforeEach(async () => {
  db = await makeMigratedDb();
});
afterEach(() => db.close());

async function addBook(id: string, format: string, title: string, relPath: string | null): Promise<void> {
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at, format, rel_path) VALUES (?, ?, ?, 0, ?, ?)',
    [id, `/tmp/${id}`, title, format, relPath],
  );
}

async function addPages(id: string, pages: Array<{ page: number; text: string }>): Promise<void> {
  for (const st of bookPagesStatements(id, pages)) await db.execute(st.sql, st.params);
}

async function addSegment(id: string, idx: number, startMs: number, text: string, clean: string | null, speaker: number | null) {
  await db.execute(
    'INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, clean_text, speaker_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, idx, startMs, startMs + 1000, text, clean, speaker],
  );
}

describe('PDF', () => {
  it('开头写明标题、路径、格式、生成时间；每页一行页码，没字的页标明没有文字层', async () => {
    await addBook('p1', 'pdf', '论文', '机器学习/论文.pdf');
    await addPages('p1', [{ page: 1, text: '第一页的字' }, { page: 2, text: '' }, { page: 3, text: '第三页' }]);
    const text = await buildBookText(bookTextSourceFromDb(db), 'p1', { lang: 'zh', now: NOW });
    expect(text).not.toBeNull();
    const [head, body] = text!.split('\n\n---\n\n');
    expect(head).toContain('标题: 论文');
    expect(head).toContain('路径: 机器学习/论文.pdf');
    expect(head).toContain('格式: PDF');
    expect(head).toContain('生成时间: 2026-11-20 09:05');
    expect(body).toBe('[第 1 页]\n第一页的字\n\n[第 2 页]\n（这一页没有文字层）\n\n[第 3 页]\n第三页\n');
  });

  it('英文界面用英文标记', async () => {
    await addBook('p1', 'pdf', 'Paper', 'ml/paper.pdf');
    await addPages('p1', [{ page: 1, text: 'hello' }, { page: 2, text: ' ' }]);
    const text = await buildBookText(bookTextSourceFromDb(db), 'p1', { lang: 'en', now: NOW });
    expect(text).toContain('Format: PDF');
    expect(text).toContain('[Page 1]\nhello\n\n[Page 2]\n(this page has no text layer)');
  });

  it('扫描版（一页字都没有）不生成；逐页文字还没抽的也不生成，原因分开', async () => {
    await addBook('scan', 'pdf', '扫描', 'a/scan.pdf');
    await addPages('scan', [{ page: 1, text: '' }, { page: 2, text: '' }]);
    await addBook('raw', 'pdf', '没抽', 'a/raw.pdf');
    const source = bookTextSourceFromDb(db);
    expect(await buildBookText(source, 'scan', { lang: 'zh' })).toBeNull();
    expect(await bookTextOutcome(source, 'scan', { lang: 'zh' })).toEqual({ skip: 'scanned' });
    expect(await bookTextOutcome(source, 'raw', { lang: 'zh' })).toEqual({ skip: 'no_pages' });
  });

  it('扫描版给了识字：按页写，没识别完的页标注，识字没覆盖的页写明；识不出字仍不生成', async () => {
    await addBook('scan', 'pdf', '扫描', 'a/scan.pdf');
    await addPages('scan', [{ page: 1, text: '' }, { page: 2, text: '' }, { page: 3, text: '' }]);
    const source = bookTextSourceFromDb(db);
    const seen: number[] = [];
    const text = await buildBookText(source, 'scan', {
      lang: 'zh',
      now: NOW,
      ocr: async (book, pages) => {
        seen.push(pages.length);
        expect(book.relPath).toBe('a/scan.pdf');
        return [{ page: 1, text: '甲', truncated: false }, { page: 2, text: '乙', truncated: true }];
      },
    });
    expect(seen).toEqual([3]);
    expect(text!.split('\n\n---\n\n')[1]).toBe('[第 1 页]\n甲\n\n[第 2 页]\n乙\n（这一页没识别完）\n\n[第 3 页]\n（这一页没有识别出文字）\n');
    expect(await bookTextOutcome(source, 'scan', { lang: 'zh', ocr: async () => [{ page: 1, text: ' ', truncated: false }] }))
      .toEqual({ skip: 'scanned' });
    expect(await bookTextOutcome(source, 'scan', { lang: 'zh', ocr: async () => null })).toEqual({ skip: 'scanned' });
  });

  it('有文字层的 PDF 不调识字', async () => {
    await addBook('p2', 'pdf', '有字', 'a/p2.pdf');
    await addPages('p2', [{ page: 1, text: '字' }]);
    let called = false;
    await buildBookText(bookTextSourceFromDb(db), 'p2', { lang: 'zh', ocr: async () => { called = true; return null; } });
    expect(called).toBe(false);
  });
});

describe('EPUB', () => {
  it('每章前一行章名；章节由宿主给', async () => {
    await addBook('e1', 'epub', '小说', '文学/小说.epub');
    const text = await buildBookText(bookTextSourceFromDb(db), 'e1', {
      lang: 'zh',
      now: NOW,
      chapters: [{ title: '第一章', text: '甲\n\n乙' }, { title: '空章', text: '  ' }, { title: '第二章', text: '丙' }],
    });
    expect(text).toContain('格式: EPUB');
    expect(text!.split('\n\n---\n\n')[1]).toBe('第一章\n\n甲\n\n乙\n\n第二章\n\n丙\n');
  });

  it('页头之后列目录：写的行号正好是那一章章名所在的行（read 的 offset 直接能用）', async () => {
    await addBook('e1', 'epub', '小说', '文学/小说.epub');
    const text = (await buildBookText(bookTextSourceFromDb(db), 'e1', {
      lang: 'zh',
      now: NOW,
      chapters: [{ title: '第一章', text: '甲\n\n乙' }, { title: '空章', text: '  ' }, { title: '第二章', text: '丙\n丁' }],
    }))!;
    const lines = text.split('\n');
    const entries = [...text.matchAll(/^- 第 (\d+) 行：(.+)$/gm)].map(m => ({ line: Number(m[1]), title: m[2] }));
    expect(entries.map(e => e.title)).toEqual(['第一章', '第二章']);
    for (const entry of entries) expect(lines[entry.line - 1]).toBe(entry.title);
    expect(text).toContain('目录（每章在本文件第几行，用 read 的 offset 跳过去）：');
  });

  it('英文界面的目录也对得上行号', async () => {
    await addBook('e1', 'epub', 'Novel', 'lit/novel.epub');
    const text = (await buildBookText(bookTextSourceFromDb(db), 'e1', {
      lang: 'en',
      now: NOW,
      chapters: [{ title: 'One', text: 'a' }, { title: 'Two', text: 'b\nc' }, { title: 'Three', text: 'd' }],
    }))!;
    const lines = text.split('\n');
    const entries = [...text.matchAll(/^- line (\d+): (.+)$/gm)].map(m => ({ line: Number(m[1]), title: m[2] }));
    expect(entries.map(e => e.title)).toEqual(['One', 'Two', 'Three']);
    for (const entry of entries) expect(lines[entry.line - 1]).toBe(entry.title);
  });

  it('没给章节、库里也没切过就不生成', async () => {
    await addBook('e1', 'epub', '小说', '文学/小说.epub');
    expect(await bookTextOutcome(bookTextSourceFromDb(db), 'e1', { lang: 'zh' })).toEqual({ skip: 'no_chapters' });
  });
});

describe('转写稿', () => {
  it('一句一行带时间与说话人，整理过的文字优先；简介放最前面', async () => {
    await addBook('t1', 'transcript', '第265期', '播客/第265期.md');
    await db.execute('INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)', ['t1', '本期聊读书']);
    await addSegment('t1', 0, 0, '大家好 我是主持人', '大家好，我是主持人。', 0);
    await addSegment('t1', 1, 65_000, '你好', null, 1);
    const text = await buildBookText(bookTextSourceFromDb(db), 't1', { lang: 'zh', now: NOW });
    expect(text).toContain('格式: 音视频转写稿');
    expect(text!.split('\n\n---\n\n')[1]).toBe(
      '简介\n\n本期聊读书\n\n[00:00] 说话人1：大家好，我是主持人。\n\n[01:05] 说话人2：你好\n',
    );
  });

  it('没有转写句不生成；书不在、格式没有文字版也不生成', async () => {
    await addBook('t2', 'transcript', '未转写', '播客/未转写.md');
    await addBook('a1', 'article', '网页', 'a/网页.md');
    const source = bookTextSourceFromDb(db);
    expect(await bookTextOutcome(source, 't2', { lang: 'zh' })).toEqual({ skip: 'no_transcript' });
    expect(await bookTextOutcome(source, 'a1', { lang: 'zh' })).toEqual({ skip: 'unsupported' });
    expect(await bookTextOutcome(source, 'nope', { lang: 'zh' })).toEqual({ skip: 'not_found' });
  });
});

describe('工具依赖上的取数', () => {
  it('书单、逐页、文字稿都从 deps 取', async () => {
    const deps = {
      listBooks: async () => [
        { id: 'p1', title: '论文', format: 'pdf', relPath: 'a/论文.pdf' },
        { id: 't1', title: '播客', format: 'transcript', relPath: 'a/播客.md' },
      ],
      listBookPages: async () => [{ page: 1, text: '字', hasText: true }],
      listTranscriptSegments: async (id: string) => (id === 't1' ? [{ startMs: 0, endMs: 1, text: '嗨', speakerId: null }] : []),
      getBookRawText: async () => '[00:00] 嗨',
    } as unknown as McpToolDeps;
    const source = bookTextSourceFromDeps(deps);
    expect(await buildBookText(source, 'p1', { lang: 'zh', now: NOW })).toContain('[第 1 页]\n字');
    expect(await buildBookText(source, 't1', { lang: 'zh', now: NOW })).toContain('---\n\n[00:00] 嗨\n');
  });
});

describe('附件 EPUB 的文字版', () => {
  it('开头一行说明 + 目录（行号对得上每节开头），没章名的取那一节第一行，空节跳过', () => {
    const text = attachmentEpubText('书.epub', [
      { title: 'Introduction', text: '导论第一段\n导论第二段' },
      { title: '', text: '  ' },
      { title: '', text: 'Chapter 2 Signs\n正文' },
    ], 'zh');
    expect(text.startsWith('这是附件《书.epub》转好的文字版。')).toBe(true);
    const lines = text.split('\n');
    const entries = [...text.matchAll(/^- 第 (\d+) 行：(.+)$/gm)].map(m => ({ line: Number(m[1]), title: m[2] }));
    expect(entries.map(e => e.title)).toEqual(['Introduction', 'Chapter 2 Signs']);
    expect(lines[entries[0].line - 1]).toBe('导论第一段');
    expect(lines[entries[1].line - 1]).toBe('Chapter 2 Signs');
  });
});
