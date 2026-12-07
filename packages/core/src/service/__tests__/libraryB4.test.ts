/**
 * 契约 1.8（架构 v2 任务 B4）：界面剩下的零散读写归并进来的操作——导入落库、正文、查重、补齐选书、转写原样行、
 * 阅读时长、翻译存档、旧分组，以及界面改盘之后的归属与原文位置记账。经真实协议（内存端点）调用。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs, type ChangeMessage } from '../../api/index.js';
import { hashText } from '../../wikiWrite/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

const tick = () => new Promise(r => setTimeout(r, 0));

let dataDir: string;
let wikiRoot: string;
let svc: KnowledgeService | null = null;

function connect(s: KnowledgeService, origin: 'ui' | 'mcp' | 'agent' = 'ui') {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

async function start(): Promise<KnowledgeService> {
  svc = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: path.join(dataDir, 'app.db'),
    wikiIndex: { watch: false },
    contentMigrations: false,
  });
  return svc;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-b4-'));
  wikiRoot = path.join(dataDir, 'wiki');
  await fs.mkdir(path.join(wikiRoot, '甲'), { recursive: true });
  await fs.writeFile(path.join(wikiRoot, '甲', '笔记.md'), '用户写的\n');
});
afterEach(async () => {
  svc?.close();
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('books 导入侧', () => {
  it('create 落一行（给了 rawText 一并存正文），发 book 变更；setContent 整份替换、给了标题一并改', async () => {
    const s = await start();
    const client = connect(s);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange(m => seen.push(m));

    const meta = await client.call('books.create', {
      book: { id: 'a1', filePath: 'https://x/a', title: '文章', format: 'article', sourceUrl: 'https://x/a', feedId: null, toc: [] },
      rawText: '<p>正文</p>',
    });
    expect(meta).toMatchObject({ id: 'a1', title: '文章', format: 'article', sourceUrl: 'https://x/a', author: '', relPath: null });
    expect(await client.call('books.storedText', { id: 'a1' })).toBe('<p>正文</p>');

    await client.call('books.setContent', { id: 'a1', rawText: '新正文', title: '新标题' });
    expect(await client.call('books.storedText', { id: 'a1' })).toBe('新正文');
    expect((await client.call('books.get', { id: 'a1' }))?.title).toBe('新标题');
    await tick();
    const bookChanges = seen.flatMap(m => (m.type === 'changes' ? m.changes : [])).filter(c => c.entity === 'book');
    expect(bookChanges.map(c => c.key)).toEqual(['a1', 'a1']);

    // 没有这份资料
    await expect(client.call('books.setContent', { id: 'nope', rawText: 'x' })).rejects.toMatchObject({ code: 'not_found' });
    expect(await client.call('books.storedText', { id: 'nope' })).toBeNull();
  });

  it('findDuplicate：file_path / source_url / 内容指纹任一命中；没条件返回 null', async () => {
    const s = await start();
    const client = connect(s);
    await client.call('books.create', { book: { id: 'p1', filePath: '/a.pdf', title: 'p', format: 'pdf', sourceUrl: 'https://u', sourceHash: 'h1' } });
    await client.call('books.patch', { id: 'p1', patch: { relPath: '甲/a.pdf', fileHash: 'h2' } });

    expect(await client.call('books.findDuplicate', { filePaths: ['/a.pdf'] })).toBe('p1');
    expect(await client.call('books.findDuplicate', { filePaths: ['/b.pdf'], sourceUrls: ['https://u'] })).toBe('p1');
    expect(await client.call('books.findDuplicate', { hashes: ['h1'] })).toBe('p1');
    expect(await client.call('books.findDuplicate', { hashes: ['h2'] })).toBe('p1');
    expect(await client.call('books.findDuplicate', { hashes: ['h3'], filePaths: [] })).toBeNull();
    expect(await client.call('books.findDuplicate', {})).toBeNull();
  });

  it('patch 1.8 的几样：来源、字数、位置、文件路径、格式', async () => {
    const s = await start();
    const client = connect(s);
    await client.call('books.create', { book: { id: 'y1', filePath: 'https://youtu.be/x', title: 'y', format: 'article' } });
    const meta = await client.call('books.patch', {
      id: 'y1',
      patch: { format: 'transcript', sourceUrl: 'https://www.youtube.com/watch?v=x', filePath: 'https://www.youtube.com/watch?v=x', totalChars: 12, relPath: '甲/y.md', fileHash: 'h' },
    });
    expect(meta).toMatchObject({ format: 'transcript', sourceUrl: 'https://www.youtube.com/watch?v=x', filePath: 'https://www.youtube.com/watch?v=x', totalChars: 12, relPath: '甲/y.md', fileHash: 'h' });
    expect(await client.call('books.patch', { id: 'y1', patch: { relPath: null, fileHash: null } })).toMatchObject({ relPath: null, fileHash: null });
  });

  it('pendingText：没有逐页文字的 PDF（失败哨兵也算有）；落在 wiki 里、有正文的 epub / pdf / 转写', async () => {
    const s = await start();
    const client = connect(s);
    const db = s.repo.db;
    for (const [id, format, rel, at] of [['e', 'epub', '甲/e.epub', 1], ['p', 'pdf', '甲/p.pdf', 2], ['q', 'pdf', null, 3], ['f', 'pdf', null, 4], ['t', 'transcript', '甲/t.md', 5], ['t0', 'transcript', '甲/t0.md', 6]] as const) {
      await client.call('books.create', { book: { id, filePath: `/x/${id}`, title: id, format, createdAt: at } });
      if (rel) await client.call('books.patch', { id, patch: { relPath: rel } });
    }
    await client.call('books.savePages', { id: 'p', pages: [{ page: 1, text: '甲' }] });
    await client.call('books.savePages', { id: 'f', pages: [], failed: true });
    await db.execute("INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, clean_text, paragraph, speaker_id) VALUES ('t', 0, 0, 1000, 'hi', 'Hi.', 0, 1)");

    expect((await client.call('books.pendingText', { kind: 'pdfPages' })).map(b => b.id)).toEqual(['q']);
    expect(await client.call('books.pages', { id: 'f' })).toEqual([]);
    expect((await client.call('books.pendingText', { kind: 'bookText' })).map(b => b.id)).toEqual(['t', 'p', 'e']);
    expect(await client.call('books.transcriptRows', { id: 't' })).toEqual([
      { idx: 0, startMs: 0, endMs: 1000, text: 'hi', cleanText: 'Hi.', paragraph: 0, speakerId: 1 },
    ]);
  });
});

describe('阅读时长、翻译、旧分组', () => {
  it('progress.addActiveSeconds 按天累加', async () => {
    const s = await start();
    const client = connect(s);
    await client.call('progress.addActiveSeconds', { day: '2026-12-07', seconds: 15 });
    await client.call('progress.addActiveSeconds', { day: '2026-12-07', seconds: 5 });
    expect(await s.repo.db.select('SELECT day, active_seconds FROM daily_reading_stats')).toEqual([{ day: '2026-12-07', active_seconds: 20 }]);
  });

  it('translations：存、按书列（新的在前）、删', async () => {
    const s = await start();
    const client = connect(s);
    await client.call('books.create', { book: { id: 'b', filePath: '/b', title: 'b', format: 'epub' } });
    const first = await client.call('translations.save', { bookId: 'b', sourceText: 'a', targetText: '甲', highlightType: 'word', isFlashcard: true });
    expect(first).toMatchObject({ bookId: 'b', sourceText: 'a', targetText: '甲', provider: 'deepseek', isFlashcard: true });
    expect(first).not.toHaveProperty('contextSentence');
    await new Promise(r => setTimeout(r, 2));
    await client.call('translations.save', { bookId: 'b', sourceText: 'b c', targetText: '乙丙', contextSentence: 'x b c', highlightType: 'sentence', isFlashcard: false });
    expect((await client.call('translations.list', { bookId: 'b' })).map(t => t.sourceText)).toEqual(['b c', 'a']);
    await client.call('translations.delete', { id: first.id });
    expect((await client.call('translations.list', { bookId: 'b' })).map(t => t.sourceText)).toEqual(['b c']);
  });

  it('topics.legacyGroups：旧分组表，新建的在前', async () => {
    const s = await start();
    const client = connect(s);
    await s.repo.db.execute("INSERT INTO topics (id, name, source, summary, created_at, updated_at) VALUES ('t1', '老', 'user', '简介', 1, 1), ('t2', '新', 'ai', NULL, 2, 2)");
    expect(await client.call('topics.legacyGroups', {})).toEqual([
      { id: 't2', name: '新', summary: null, source: 'ai' },
      { id: 't1', name: '老', summary: '简介', source: 'user' },
    ]);
  });
});

describe('界面改盘之后的记账', () => {
  async function prepared() {
    const first = await start();
    await first.repo.db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [wikiRoot]);
    await first.repo.db.execute('INSERT INTO settings (key, value) VALUES (?, ?)', [`wiki_layout_v2_done:${wikiRoot}`, '1']);
    first.close();
    const s = await start();
    await s.wiki.ready;
    return s;
  }

  it('userEdits / snapshots / appRewrites / moves / removed 一笔做完，reviewState 读得到', async () => {
    const s = await prepared();
    const client = connect(s);
    await client.call('books.create', { book: { id: 'b1', filePath: path.join(wikiRoot, '甲/书.pdf'), title: '书', format: 'pdf' } });
    await client.call('books.patch', { id: 'b1', patch: { relPath: '甲/书.pdf' } });

    expect(await client.call('pages.reviewState', { rel: '甲/笔记.md' })).toBeNull();
    await client.call('files.noteLocalChanges', { userEdits: [{ rel: '甲/笔记.md', content: '用户写的\n' }] });
    expect(await client.call('pages.reviewState', { rel: '甲/笔记.md' })).toMatchObject({
      hash: await hashText('用户写的\n'), editedByUser: true, editedByAi: false, reviewSnapshot: '用户写的\n',
    });

    await client.call('files.noteLocalChanges', {
      snapshots: [{ rel: '甲/笔记.md', snapshot: '保留后的\n' }],
      appRewrites: [{ rel: '甲/笔记.md', before: '用户写的\n', after: '改了链接\n', snapshot: '保留后的（改了链接）\n' }],
    });
    expect(await client.call('pages.reviewState', { rel: '甲/笔记.md' })).toMatchObject({
      hash: await hashText('改了链接\n'), reviewSnapshot: '保留后的（改了链接）\n', editedByUser: true,
    });

    await client.call('files.noteLocalChanges', { moves: [{ from: '甲', to: '乙' }] });
    expect(await client.call('pages.reviewState', { rel: '甲/笔记.md' })).toBeNull();
    expect(await client.call('pages.reviewState', { rel: '乙/笔记.md' })).toMatchObject({ editedByUser: true });
    expect(await client.call('books.get', { id: 'b1' })).toMatchObject({ relPath: '乙/书.pdf', filePath: path.join(wikiRoot, '乙/书.pdf') });

    await client.call('files.noteLocalChanges', { removed: ['乙'] });
    expect((await client.call('books.get', { id: 'b1' }))?.relPath).toBeNull();
    expect(await client.call('pages.reviewState', { rel: '乙/笔记.md' })).not.toBeNull();
  });

  it('只给界面调', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    await expect(agent.call('files.noteLocalChanges', { removed: ['甲'] })).rejects.toMatchObject({ code: expect.any(String) });
  });
});
