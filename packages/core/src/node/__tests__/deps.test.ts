/**
 * 无头侧取数（core/node/deps.ts）：SQL 与前端 bookService 同口径——列、排序、null 处理
 * 三样对上，MCP 在 app 关着时给出的结果才与 app 内一致。
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, it, expect } from 'vitest';
import { parsePeriod } from '../../tools/checkFeeds.js';
import {
  NO_WIKI_ROOT,
  countFeedUpdatesFromDb,
  createNodeToolDeps,
  latestFeedItemFetchedAtFromDb,
  listFeedFoldersFromDb,
  listFeedItemsFetchedBetweenFromDb,
  listFeedsFromDb,
  findBookBySourceUrlFromDb,
  findChunkFromDb,
  getBookRawTextFromDb,
  listBooksFromDb,
  listChapterChunksFromDb,
  listFeedItemsFromDb,
  listIndexStatusFromDb,
  listTopicsFromDb,
  readUiLanguageFromDb,
  saveBookPagesToDb,
} from '../deps.js';
import { listBookPages } from '../../bookPages.js';
import {
  makeMigratedDb,
  seedBook,
  seedChapterChunk,
  seedTopic,
  type TestDb,
} from '../../testing/db.js';

async function book(
  db: TestDb,
  id: string,
  patch: { title?: string; author?: string | null; format?: string; sourceUrl?: string | null; createdAt?: number; topicId?: string | null } = {},
): Promise<void> {
  await db.execute(
    'INSERT INTO books (id, file_path, title, author, format, source_url, created_at, topic_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      `/tmp/${id}`,
      patch.title ?? id,
      patch.author ?? '',
      patch.format ?? 'epub',
      patch.sourceUrl ?? null,
      patch.createdAt ?? 0,
      patch.topicId ?? null,
    ],
  );
}

describe('saveBookPagesToDb', () => {
  it('整本重写逐页文字（识字回写用）：has_text 按有没有字算，旧行与失败哨兵一起换掉', async () => {
    const db = await makeMigratedDb();
    await book(db, 'scan', { format: 'pdf' });
    await db.execute("INSERT INTO book_pages (book_id, page, text, has_text) VALUES ('scan', 0, '', 0), ('scan', 1, '', 0)");
    await saveBookPagesToDb(db, 'scan', [{ page: 1, text: '甲' }, { page: 2, text: '' }]);
    expect(await listBookPages(db, 'scan')).toEqual([{ page: 1, text: '甲', hasText: true }, { page: 2, text: '', hasText: false }]);
    expect(await db.select<unknown[]>('SELECT 1 FROM book_pages WHERE book_id = ? AND page = 0', ['scan'])).toEqual([]);
    db.close();
  });
});

describe('listBooksFromDb', () => {
  it('按导入时间倒序，author / source_url 为空时不带出该字段（books.author 是 NOT NULL，空值即空串）', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { title: '活着', author: '余华', createdAt: 100 });
    await book(db, 'b2', { title: '新书', createdAt: 200, sourceUrl: 'https://x.test/a' });

    const books = await listBooksFromDb(db);
    expect(books.map(b => b.id)).toEqual(['b2', 'b1']);
    expect(books[0]).toEqual({
      id: 'b2', title: '新书', format: 'epub', sourceUrl: 'https://x.test/a', createdAt: 200,
      topicId: null, transcriptReady: false,
    });
    expect(books[1].author).toBe('余华');
    db.close();
  });

  it('落了盘的资料带 relPath（books.rel_path），没有的不带', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { createdAt: 100 });
    await book(db, 'b2', { createdAt: 200 });
    await db.execute("UPDATE books SET rel_path = '大模型评测/论文/Attention.pdf' WHERE id = 'b2'");
    const books = await listBooksFromDb(db);
    expect(books[0].relPath).toBe('大模型评测/论文/Attention.pdf');
    expect(books[1]).not.toHaveProperty('relPath');
    db.close();
  });

  it('落了转写句的书 transcriptReady 为真（browse_library 的「转写中」看它）', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { format: 'transcript' });
    await book(db, 'b2', { format: 'transcript' });
    await db.execute(
      "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text) VALUES ('b1', 0, 0, 100, '第一句')",
    );

    const ready = Object.fromEntries(
      (await listBooksFromDb(db)).map(b => [b.id, b.transcriptReady]),
    );
    expect(ready).toEqual({ b1: true, b2: false });
    db.close();
  });
});

describe('getBookRawTextFromDb', () => {
  it('先读 content_raw；转写类没有 content_raw 时回落逐句转写', async () => {
    const db = await makeMigratedDb();
    await book(db, 'b1', { format: 'article' });
    await book(db, 'b2', { format: 'transcript' });
    await db.execute("INSERT INTO content_raw (book_id, raw_text) VALUES ('b1', '<p>正文</p>')");
    await db.execute(
      "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, clean_text) VALUES ('b2', 1, 0, 1, '原句二', '清洗句二')",
    );
    await db.execute(
      "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text) VALUES ('b2', 0, 0, 1, '原句一')",
    );

    expect(await getBookRawTextFromDb(db, 'b1')).toBe('<p>正文</p>');
    // 有 clean_text 用它，按 idx 升序拼；没有说话人只写时间
    expect(await getBookRawTextFromDb(db, 'b2')).toBe('[00:00] 原句一\n[00:00] 清洗句二');
    expect(await getBookRawTextFromDb(db, '不存在')).toBe('');
    db.close();
  });

  it('音视频的文字稿：一句一行带时间与说话人（从 1 起），切换说话人空一行，过一小时用 h:mm:ss；简介在最前面', async () => {
    const db = await makeMigratedDb();
    await book(db, 'p1', { format: 'transcript' });
    await db.execute("INSERT INTO content_raw (book_id, raw_text) VALUES ('p1', '<p>本期聊播客的简介</p>')");
    const rows: Array<[number, number, number, string, number | null]> = [
      [0, 5_000, 9_000, '大家好', 0],
      [1, 9_500, 12_000, '欢迎收听', 0],
      [2, 65_000, 70_000, '我是嘉宾', 1],
      [3, 3_725_000, 3_730_000, '最后一句', null],
    ];
    for (const [idx, start, end, text, speaker] of rows) {
      await db.execute(
        'INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)',
        ['p1', idx, start, end, text, speaker],
      );
    }

    expect(await getBookRawTextFromDb(db, 'p1')).toBe([
      '简介', '', '本期聊播客的简介', '',
      '[00:05] 说话人1：大家好',
      '[00:09] 说话人1：欢迎收听',
      '',
      '[01:05] 说话人2：我是嘉宾',
      '',
      '[1:02:05] 最后一句',
    ].join('\n'));
    expect(await getBookRawTextFromDb(db, 'p1', 'en')).toMatch(/^Show notes\n\n本期聊播客的简介\n\n\[00:05\] Speaker 1: 大家好/);
    db.close();
  });

  it('音视频还没转写：文字稿为空时只给简介', async () => {
    const db = await makeMigratedDb();
    await book(db, 'p2', { format: 'transcript' });
    await db.execute("INSERT INTO content_raw (book_id, raw_text) VALUES ('p2', '只有简介')");
    expect(await getBookRawTextFromDb(db, 'p2')).toBe('简介\n\n只有简介');
    db.close();
  });
});

describe('findBookBySourceUrlFromDb', () => {
  it('同 URL 多本时取最近导入的那本；没有则 null', async () => {
    const db = await makeMigratedDb();
    await book(db, 'old', { sourceUrl: 'https://x.test/a', createdAt: 1 });
    await book(db, 'new', { sourceUrl: 'https://x.test/a', createdAt: 2 });

    expect((await findBookBySourceUrlFromDb(db, 'https://x.test/a'))?.id).toBe('new');
    expect(await findBookBySourceUrlFromDb(db, 'https://x.test/b')).toBeNull();
    db.close();
  });
});

describe('listTopicsFromDb', () => {
  it('带出 summary 与 source（source 缺省算 ai），创建时间倒序', async () => {
    const db = await makeMigratedDb();
    await seedTopic(db, 't1', '余华');
    await db.execute(
      "INSERT INTO topics (id, name, summary, source, created_at, updated_at) VALUES ('t2', '手动主题', '两句摘要', 'user', 1, 1)",
    );

    const topics = await listTopicsFromDb(db);
    expect(topics.map(t => t.id)).toEqual(['t2', 't1']);
    expect(topics[0]).toEqual({ id: 't2', name: '手动主题', summary: '两句摘要', source: 'user' });
    expect(topics[1].source).toBe('ai');
    expect(topics[1].summary).toBeUndefined();
    db.close();
  });
});

describe('listIndexStatusFromDb', () => {
  it('原样透出 embedding_status 与 phase1_done，不在取数层翻译', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await db.execute(
      "INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, embedding_status, created_at, updated_at) VALUES ('b1', 1, 0, 'done', 0, 0)",
    );

    expect(await listIndexStatusFromDb(db)).toEqual([
      { bookId: 'b1', embeddingStatus: 'done', chunked: true },
    ]);
    db.close();
  });
});

describe('findChunkFromDb / listChapterChunksFromDb', () => {
  it('按 id 取块（JOIN 出章节标题），同章按 seq 升序；查无返回 null', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await db.execute(
      "INSERT INTO chapter_chunks (id, book_id, chapter_href, chapter_title, created_at, updated_at) VALUES ('ch1', 'b1', 'c1.xhtml', '第三章', 0, 0)",
    );
    await seedChapterChunk(db, 'ch2', 'b1', 'c2.xhtml');
    const insert = async (id: string, chapter: string, seq: number) => {
      await db.execute(
        'INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, seq) VALUES (?, ?, ?, ?, ?)',
        [id, 'b1', chapter, `正文${id}`, seq],
      );
    };
    await insert('p2', 'ch1', 2);
    await insert('p1', 'ch1', 1);
    await insert('p3', 'ch2', 1);

    expect(await findChunkFromDb(db, 'p1')).toEqual({
      id: 'p1', bookId: 'b1', chapterChunkId: 'ch1', seq: 1, text: '正文p1', chapterTitle: '第三章',
    });
    expect(await findChunkFromDb(db, '不存在')).toBeNull();
    expect((await listChapterChunksFromDb(db, 'ch1')).map(c => c.id)).toEqual(['p1', 'p2']);
    // 没有章节标题的章不硬造一个
    expect((await listChapterChunksFromDb(db, 'ch2'))[0].chapterTitle).toBeUndefined();
    db.close();
  });
});

describe('countFeedUpdatesFromDb', () => {
  it('今天的条数与 period=today 的清单同一口径：按拉到本机的时间，上下界都卡', async () => {
    const db = await makeMigratedDb();
    await db.execute("INSERT INTO feeds (id, title, url, created_at) VALUES ('f1', 'Latent Space', 'https://x.test/feed', 0)");
    const today = parsePeriod('today');
    const day = 24 * 60 * 60 * 1000;
    const item = async (id: string, publishedAt: number | null, fetchedAt: number, status = 'unseen') => {
      await db.execute(
        'INSERT INTO feed_items (id, feed_id, guid, title, published_at, fetched_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, 'f1', id, id, publishedAt, fetchedAt, status],
      );
    };
    // 今天到达的都算今天（发布时间不管：一个月前发布的老文章今天才拉到，也是今天的更新）
    await item('old', today.since - 30 * day, today.since + 1000);
    await item('fresh', today.since + 2000, today.since + 3000, 'seen');
    await item('undated', null, today.since + 4000);
    // 昨天到达、今天发布的：不算今天
    await item('yesterday', today.since + 5000, today.since - 1000);

    const [counts] = await countFeedUpdatesFromDb(db, today.since, today.until);
    const listed = await listFeedItemsFromDb(db, { feedId: 'f1', since: today.since, until: today.until });
    expect(counts).toMatchObject({ feedId: 'f1', unseen: 3, today: 3 });
    expect(listed.map(row => row.id).sort()).toEqual(['fresh', 'old', 'undated']);
    expect(counts.today).toBe(listed.length);
    db.close();
  });
});

describe('订阅分类与按到达时间取条目（信息速递）', () => {
  async function seeded(): Promise<TestDb> {
    const db = await makeMigratedDb();
    await db.execute("INSERT INTO feed_folders (id, name, sort_order, created_at) VALUES ('d2', '投资', 1, 0), ('d1', 'AI科技', 0, 5)");
    await db.execute(
      "INSERT INTO feeds (id, title, url, created_at, folder_id) VALUES ('f1', 'A', 'https://a.test', 0, 'd1'), ('f2', 'B', 'https://b.test', 1, NULL)",
    );
    const item = async (id: string, feedId: string, fetchedAt: number, status = 'unseen') => {
      await db.execute(
        'INSERT INTO feed_items (id, feed_id, guid, title, fetched_at, status) VALUES (?, ?, ?, ?, ?, ?)',
        [id, feedId, id, id, fetchedAt, status],
      );
    };
    await item('i1', 'f1', 100);
    await item('i2', 'f2', 200);
    await item('i3', 'f1', 300, 'ignored');
    return db;
  }

  it('分类按侧栏顺序，源带上所属分类', async () => {
    const db = await seeded();
    expect(await listFeedFoldersFromDb(db)).toEqual([
      { id: 'd1', name: 'AI科技', position: 0 },
      { id: 'd2', name: '投资', position: 1 },
    ]);
    expect((await listFeedsFromDb(db)).map(feed => feed.folderId)).toEqual(['d1', null]);
    db.close();
  });

  it('按到达时间取条目，两端都含（不限状态）；最晚到达不算已删除的', async () => {
    const db = await seeded();
    expect((await listFeedItemsFetchedBetweenFromDb(db, 100, 300)).map(item => item.id)).toEqual(['i1', 'i2', 'i3']);
    expect((await listFeedItemsFetchedBetweenFromDb(db, 101, 300)).map(item => item.id)).toEqual(['i2', 'i3']);
    expect(await latestFeedItemFetchedAtFromDb(db)).toBe(200);
    db.close();
  });

  it('feedIds 按一组源筛，空组一条都不要', async () => {
    const db = await seeded();
    expect((await listFeedItemsFromDb(db, { feedIds: ['f1'] })).map(item => item.id).sort()).toEqual(['i1', 'i3']);
    expect(await listFeedItemsFromDb(db, { feedIds: [] })).toEqual([]);
    db.close();
  });
});

describe('界面语言', () => {
  it('读 settings 表的 ui_language，每次现读；没记录或值不认识按中文', async () => {
    const db = await makeMigratedDb();
    const deps = createNodeToolDeps(db);
    expect(await deps.uiLanguage()).toBe('zh');
    await db.execute("INSERT INTO settings (key, value) VALUES ('ui_language', 'en')");
    expect(await deps.uiLanguage()).toBe('en');
    await db.execute("UPDATE settings SET value = 'fr' WHERE key = 'ui_language'");
    expect(await readUiLanguageFromDb(db)).toBe('zh');
    db.close();
  });
});

describe('wiki 文件（信息速递）', () => {
  let root = '';
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  async function withRoot(): Promise<TestDb> {
    root = await mkdtemp(path.join(tmpdir(), 'reading-wiki-'));
    const db = await makeMigratedDb();
    await db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [root]);
    return db;
  }

  it('wiki 根读 settings 表的 wiki_root；没选过时速递几件都说清楚', async () => {
    const db = await makeMigratedDb();
    const deps = createNodeToolDeps(db);
    await expect(deps.listDigests()).rejects.toThrow(NO_WIKI_ROOT);
    await expect(deps.writeDigest('2026-10-09', 'x')).rejects.toThrow(/还没在 Reading 里选过 wiki 目录/);
    db.close();
  });

  it('写速递：没有 digests/ 就建，整份落盘、不留临时文件；读回与列表都对得上', async () => {
    const db = await withRoot();
    const deps = createNodeToolDeps(db);
    const text = '---\nkind: digest\ndate: 2026-10-09\nwindow_end: 2026-10-09T00:00:00.000Z\nedited_by_user: true\n---\n正文\n';

    await deps.writeDigest('2026-10-09', text);
    expect(await readFile(path.join(root, 'digests', '2026-10-09.md'), 'utf8')).toBe(text);
    expect(await readdir(path.join(root, 'digests'))).toEqual(['2026-10-09.md']);
    expect(await deps.readDigest('2026-10-09')).toBe(text);
    expect(await deps.readDigest('2026-10-08')).toBeNull();

    await writeFile(path.join(root, 'digests', 'notes.md'), '不是速递');
    const listed = await deps.listDigests();
    expect(listed).toHaveLength(1);
    expect(listed[0].meta).toMatchObject({
      date: '2026-10-09', windowEnd: Date.parse('2026-10-09T00:00:00.000Z'), editedByUser: true,
    });
    await expect(deps.writeDigest('../evil', 'x')).rejects.toThrow(/不是 YYYY-MM-DD/);
    db.close();
  });

  it('主题介绍、研究主题（.md 与原生 .tiptap.json 去重）、主题总结的归属', async () => {
    const db = await withRoot();
    const deps = createNodeToolDeps(db);
    expect(await deps.readTopicIntro()).toBeNull();
    expect(await deps.listResearchTopics()).toEqual([]);

    await writeFile(path.join(root, '主题介绍.md'), '# 主题介绍\n- [[美债]]：利率\n');
    await mkdir(path.join(root, 'questions'));
    await writeFile(path.join(root, 'questions', '美债.md'), '');
    await writeFile(path.join(root, 'questions', '美债.tiptap.json'), '{}');
    await writeFile(path.join(root, 'questions', 'AI 安全.tiptap.json'), '{}');
    await mkdir(path.join(root, '输出'));
    await writeFile(path.join(root, '输出', '利率判断.md'), '---\nrelations:\n  parent:\n    - 美债\n---\n正文');
    await writeFile(path.join(root, '输出', '散页.md'), '没有页头');

    expect(await deps.readTopicIntro()).toContain('[[美债]]');
    expect((await deps.listResearchTopics()).sort()).toEqual(['AI 安全', '美债']);
    expect((await deps.listTopicSummaries()).sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      { title: '利率判断', topics: ['美债'] },
      { title: '散页', topics: [] },
    ]);

    // 主题即文件夹：根下含 主题.tiptap.json 的文件夹是主题，里面的 .md（任意深度）是它的总结；
    // 概念、实体（看页头 type，放哪都一样）、原文快照、摘录、主题文件本身、没有主题文件的文件夹、待整理都不算
    await mkdir(path.join(root, 'AI 记忆', '论文'), { recursive: true });
    await mkdir(path.join(root, 'AI 记忆', '概念与实体'));
    await writeFile(path.join(root, 'AI 记忆', '主题.tiptap.json'), '{}');
    await writeFile(path.join(root, 'AI 记忆', '综述.md'), '---\ncreated_at: 2026-01-01\n---\n正文');
    await writeFile(path.join(root, 'AI 记忆', '论文', '细读.md'), '正文');
    await writeFile(path.join(root, 'AI 记忆', '论文', '网页.md'), '---\ntype: source\nbook_id: b1\n---\n正文');
    await writeFile(path.join(root, 'AI 记忆', '论文', 'MemGPT 摘录.md'), '---\nbook_id: b1\n---\n摘');
    await writeFile(path.join(root, 'AI 记忆', '概念与实体', '情景记忆.md'), '---\ntype: concept\n---\n');
    await writeFile(path.join(root, 'AI 记忆', '工作记忆.md'), '---\ntype: concept\n---\n');
    await writeFile(path.join(root, 'AI 记忆', '论文', 'OpenAI.md'), '---\ntype: entity\n---\n');
    await writeFile(path.join(root, 'AI 记忆', '概念与实体', '挪进来的总结.md'), '正文');
    await mkdir(path.join(root, '待整理'));
    await writeFile(path.join(root, '待整理', '主题.tiptap.json'), '{}');
    await mkdir(path.join(root, 'assets'));
    expect((await deps.listResearchTopics()).sort()).toEqual(['AI 安全', 'AI 记忆', '美债']);
    const summaries = (await deps.listTopicSummaries()).filter(s => s.topics[0] === 'AI 记忆');
    // 概念页 / 实体页已取消：页头还写着 type: concept / entity 的老页也按总结算
    expect(summaries.map(s => s.title).sort()).toEqual(['OpenAI', '工作记忆', '情景记忆', '挪进来的总结', '细读', '综述']);
    db.close();
  });

  it('按路径列目录（不只 .md，带大小）与替身：替身只认「 引用.md」结尾、页头 type: source-ref 且写了 book_id 的', async () => {
    const db = await withRoot();
    const deps = createNodeToolDeps(db);
    await mkdir(path.join(root, '大模型评测', '论文'), { recursive: true });
    await writeFile(path.join(root, '大模型评测', '论文', 'Attention.pdf'), 'pdf!');
    await writeFile(path.join(root, '大模型评测', '旅行照片 引用.md'), '---\ntype: source-ref\nbook_id: "bk0004"\n---\n');
    await writeFile(path.join(root, '大模型评测', '论文', '另一份 引用.md'), '---\ntype: source-ref\nbook_id: bk0009\n---\n');
    await writeFile(path.join(root, '大模型评测', '普通页 引用.md'), '---\ntype: output\n---\n正文');
    await writeFile(path.join(root, '大模型评测', '没写书 引用.md'), '---\ntype: source-ref\n---\n');
    await writeFile(path.join(root, '大模型评测', '写了书.md'), '---\ntype: source-ref\nbook_id: bk0010\n---\n');

    const listed = await deps.listWikiEntries!('大模型评测/论文', false);
    expect(listed).toEqual(expect.arrayContaining([
      expect.objectContaining({ rel: '大模型评测/论文/Attention.pdf', isDir: false, size: 4 }),
    ]));
    expect((await deps.listWikiEntries!('大模型评测', true)).map(entry => entry.rel)).toContain('大模型评测/论文/Attention.pdf');

    const aliases = (await deps.listAliases!()).sort((a, b) => a.rel.localeCompare(b.rel));
    expect(aliases).toEqual([
      { rel: '大模型评测/旅行照片 引用.md', bookId: 'bk0004' },
      { rel: '大模型评测/论文/另一份 引用.md', bookId: 'bk0009' },
    ].sort((a, b) => a.rel.localeCompare(b.rel)));
    db.close();
  });
});
