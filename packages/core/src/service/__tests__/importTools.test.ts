/**
 * 任务 15 端到端：导入类工具在知识库服务里执行。
 *
 * - 导入一本书：照界面导入管线的写法（裸 SQL 建书行 + 原文、x.cmd 写章节分块与向量、索引状态）经界面连接写进服务，
 *   再按界面 importDeps 的接法（经服务的 books.* / search.library / chunks.*）跑 search_library → read_source_context
 *   两件工具，断言检索命中带 chunk_id、能接力读上下文、原文与章节读得到。
 * - 转写一段音频：transcribe.start 在服务里跑完 抽音频 → 上传 → 提交 → 轮询 → 取结果 → 落库 → 清洗，
 *   进度与结局走 job 变更；百炼与模型都用桩（CI 上没有 afconvert，抽音频换成拷文件）。
 *   还覆盖：没下载的播客给 audioUrl（下载 + 直链识别、不上传）、按设置 transcribe_cleanup 关掉清洗、缺 Key 不开。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ApiError, validateArgs, type ChangeMessage, type JobState } from '../../api/index.js';
import { setHandedKeys } from '../../keychain/index.js';
import { searchLibrary } from '../../tools/searchLibrary.js';
import { readSourceContext } from '../../tools/readSourceContext.js';
import { McpToolError, type McpToolDeps } from '../../tools/types.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient, type PortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService, type KnowledgeServiceOptions } from '../node/runtime.js';
import { writeChapterPhase1 } from '../../commands/index.js';
import { writeChunkEmbeddingsBatch } from '../../vector/index.js';

const DIM = 1024;
const vec = (hot: number) => Array.from({ length: DIM }, (_, i) => (i === hot ? 1 : 0.001));

let dataDir: string;
let svc: KnowledgeService;
let client: PortApiClient;
let fetchLog: string[];

async function start(transcribe: KnowledgeServiceOptions['transcribe'] = {}): Promise<void> {
  svc = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: ':memory:',
    wikiIndex: { watch: false },
    contentMigrations: false,
    transcribe,
  });
  const [a, b] = memoryEndpointPair();
  svc.server.connect(a, 'ui');
  client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  await client.ready();
}

const sql = (s: string, params: unknown[] = []) => client.request('x.sql.execute', { sql: s, params });

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-import-'));
  process.env.READING_CACHE_DIR = path.join(dataDir, 'cache');
  fetchLog = [];
});
afterEach(async () => {
  svc?.close();
  setHandedKeys(null);
  delete process.env.READING_CACHE_DIR;
  await fs.rm(dataDir, { recursive: true, force: true });
});

/** 界面 importDeps 的接法：读与检索都经服务；工具层失败（precondition_failed + reason=tool）还原成 McpToolError */
function serviceDeps(): McpToolDeps {
  const call = async <T>(op: string, args: Record<string, unknown>): Promise<T> => {
    try {
      return (await client.request(op, args)) as T;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'precondition_failed' && e.details?.reason === 'tool') throw new McpToolError(e.message);
      throw e;
    }
  };
  return {
    uiLanguage: async () => 'zh',
    listBooks: async () => (await call<Array<{ id: string; title: string }>>('x.sql.select', { sql: 'SELECT id, title FROM books' }))
      .map(b => ({ id: b.id, title: b.title, format: 'epub', createdAt: 0, topicId: null })),
    listIndexStatus: () => call('books.indexStatus', {}),
    searchBooks: input => call('search.library', { query: input.action.query, bookIds: input.searchableBookIds, limit: 200 }),
    findChunk: id => call('chunks.get', { id }),
    listChapterChunks: chapterChunkId => call('chunks.ofChapter', { chapterChunkId }),
  } as McpToolDeps;
}

/** 硅基流动的向量与精排桩：query 里有「活着」就靠近第 0 段 */
function installSiliconflowStub(): void {
  setHandedKeys({ siliconflow: 'sf-key' });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    fetchLog.push(String(url));
    const body = JSON.parse(String(init?.body ?? '{}')) as { input?: string[]; documents?: string[] };
    if (String(url).endsWith('/v1/embeddings')) {
      const hot = body.input?.[0]?.includes('活着') ? 0 : 1;
      return new Response(JSON.stringify({ data: [{ index: 0, embedding: vec(hot) }] }));
    }
    if (String(url).endsWith('/v1/rerank')) {
      return new Response(JSON.stringify({ results: (body.documents ?? []).map((_, index) => ({ index, relevance_score: 1 - index / 10 })) }));
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

describe('导入一本书，工具在服务里读与检索', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('导入后 search_library 命中带 chunk_id，read_source_context 接力读到同章上下文；原文、章节、索引进度都从服务读', async () => {
    await start();
    installSiliconflowStub();
    // —— 造一本建过索引的书（界面的建索引流水线已停用并删除（任务 B3），这里直接用 core 的写入函数写进服务的库）
    await sql('INSERT INTO books (id, file_path, title, author, format, created_at) VALUES (?, ?, ?, ?, ?, ?)', ['b1', '/books/huozhe.epub', '活着', '余华', 'epub', 1]);
    await sql('INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)', ['b1', '人是为活着本身而活着的。\n\n福贵牵着老牛。']);
    await svc.repo.exclusive(ex =>
      writeChapterPhase1(
        ex,
        { id: 'ch1', bookId: 'b1', chapterHref: 'c1.xhtml', chapterTitle: '第一章', charCount: 20, summaryOrder: 0 },
        [
          { id: 'p1', bookId: 'b1', chapterChunkId: 'ch1', text: '人是为活着本身而活着的。', charCount: 4000, seq: 0 },
          { id: 'p2', bookId: 'b1', chapterChunkId: 'ch1', text: '福贵牵着老牛。', charCount: 4000, seq: 1 },
        ],
        [],
      ),
    );
    await svc.repo.exclusive(ex =>
      writeChunkEmbeddingsBatch(ex, [
        { chunkId: 'p1', bookId: 'b1', embedding: vec(0), dim: DIM, model: 'BAAI/bge-m3', createdAt: 1 },
        { chunkId: 'p2', bookId: 'b1', embedding: vec(1), dim: DIM, model: 'BAAI/bge-m3', createdAt: 1 },
      ]),
    );
    await sql(
      "INSERT OR REPLACE INTO mm_book_status (book_id, phase1_done, phase2_done, embedding_status, created_at, updated_at) VALUES ('b1', 1, 0, 'done', 0, 0)",
    );

    // —— 服务里的读
    expect(await client.request('books.indexStatus', {})).toEqual([{ bookId: 'b1', embeddingStatus: 'done', chunked: true }]);
    expect(await client.request('books.rawText', { id: 'b1' })).toContain('人是为活着本身而活着的');
    expect(await client.request('chunks.ofChapter', { chapterChunkId: 'ch1' })).toMatchObject([{ id: 'p1', seq: 0 }, { id: 'p2', seq: 1 }]);

    // —— 工具：检索 → 接力读上下文
    const deps = serviceDeps();
    const found = (await searchLibrary({ query: '活着的意义' }, deps)) as { passages: Array<{ chunk_id: string; book_title: string }> };
    expect(found.passages[0]).toMatchObject({ chunk_id: 'p1', book_title: '活着' });
    // 索引字数超过整本直读的上限（charCount 记 8000），走向量 + 全文检索，都在服务的库上跑
    expect(fetchLog.some(u => u.endsWith('/v1/embeddings'))).toBe(true);
    const context = JSON.stringify(await readSourceContext({ chunk_id: found.passages[0].chunk_id, after: 1 }, deps));
    expect(context).toContain('福贵牵着老牛');
  });

  it('没配向量化 Key：检索回给模型看的那句话（McpToolError），不是空结果', async () => {
    await start();
    setHandedKeys({});
    await sql('INSERT INTO books (id, file_path, title, format, created_at) VALUES (?, ?, ?, ?, ?)', ['b1', '/b.epub', '活着', 'epub', 1]);
    await sql("INSERT OR REPLACE INTO mm_book_status (book_id, phase1_done, phase2_done, embedding_status, created_at, updated_at) VALUES ('b1', 1, 0, 'done', 0, 0)");
    await expect(searchLibrary({ query: '活着' }, serviceDeps())).rejects.toBeInstanceOf(McpToolError);
  });
});

/** 百炼录音文件识别的桩：上传凭证 → 上传 → 提交 → 轮询两次 → 结果 */
function dashscopeFetch(sentences: string[]): typeof fetch {
  let polls = 0;
  return (async (url: string) => {
    const u = String(url);
    fetchLog.push(u.replace(/\?.*$/, ''));
    if (u.includes('/uploads?action=getPolicy')) {
      return new Response(JSON.stringify({
        data: {
          upload_dir: 'dashscope-instant/x', upload_host: 'https://oss.example.com', oss_access_key_id: 'id', policy: 'p',
          signature: 's', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true',
        },
      }));
    }
    if (u === 'https://oss.example.com') return new Response('', { status: 200 });
    if (u.endsWith('/audio/asr/transcription')) return new Response(JSON.stringify({ output: { task_id: 't1' } }));
    if (u.endsWith('/tasks/t1')) {
      polls++;
      return new Response(JSON.stringify(polls < 2
        ? { output: { task_status: 'RUNNING' } }
        : { output: { task_status: 'SUCCEEDED', results: [{ transcription_url: 'https://result.example.com/r.json' }] }, usage: { duration: 180 } }));
    }
    if (u === 'https://result.example.com/r.json') {
      return new Response(JSON.stringify({
        transcripts: [{ sentences: sentences.map((text, i) => ({ text, begin_time: i * 1000, end_time: i * 1000 + 900, speaker_id: 0 })) }],
      }));
    }
    if (u === 'https://cdn.example.com/ep.mp3') {
      const res = new Response(new Uint8Array([1, 2, 3, 4]));
      Object.defineProperty(res, 'url', { value: 'https://cdn2.example.com/ep-final.mp3' });
      return res;
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const copyExtractor = async (media: string, dir: string) => {
  const wav = path.join(dir, 'audio_16k_mono.wav');
  const m4a = path.join(dir, 'audio.m4a');
  await fs.copyFile(media, wav);
  await fs.copyFile(media, m4a);
  return { m4a, wav };
};

function jobsOf(seen: ChangeMessage[]): JobState[] {
  return seen.flatMap(m => (m.type === 'changes' ? m.changes : []))
    .filter((c): c is Extract<typeof c, { entity: 'job' }> => c.entity === 'job')
    .map(c => c.data);
}

describe('转写一段音频，在服务里跑', () => {
  let cleanupPrompts: string[];
  beforeEach(() => {
    cleanupPrompts = [];
  });
  const transcribeDeps = (sentences: string[]): KnowledgeServiceOptions['transcribe'] => ({
    readKey: async provider => (provider === 'dashscope' ? 'ds-key' : 'deepseek-key'),
    fetch: dashscopeFetch(sentences),
    extractAudio: copyExtractor,
    pollIntervalMs: 1,
    cleanupChat: async prompt => {
      cleanupPrompts.push(prompt);
      return JSON.stringify({ sentences: [{ idx: 0, text: '你好，世界。' }, { idx: 1, text: '第二句。' }], paragraphs: [[0, 1]] });
    },
  });

  async function addMediaBook(id: string, mediaPath: string | null, sourceUrl: string | null = null): Promise<void> {
    await sql('INSERT INTO books (id, file_path, title, format, media_path, source_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id, mediaPath ?? sourceUrl, '一段录音', 'transcript', mediaPath, sourceUrl, 1,
    ]);
  }

  it('本地音频：上传 → 识别 → 落库 → 清洗，进度与完成走 job 变更，状态回到 idle', async () => {
    await start(transcribeDeps(['你好世界', '第二句']));
    const media = path.join(dataDir, 'talk.m4a');
    await fs.writeFile(media, new Uint8Array([0, 1, 2, 3]));
    await addMediaBook('a1', media);
    const seen: ChangeMessage[] = [];
    client.onChange(m => seen.push(m));

    const res = await client.request('transcribe.start', { bookId: 'a1' });
    expect(res).toMatchObject({ started: true, jobId: expect.any(String) });
    expect(await client.request('transcribe.state', { bookId: 'a1' })).toMatchObject({ state: 'transcribing' });
    expect(await client.request('transcribe.start', { bookId: 'a1' })).toEqual({ started: false, reason: 'already_running' });
    await svc.transcribe.idle();
    await new Promise(r => setTimeout(r, 0));

    const jobs = jobsOf(seen);
    expect(jobs.every(j => j.kind === 'transcribe' && j.subject === 'a1')).toBe(true);
    expect(jobs.map(j => j.label)).toEqual(expect.arrayContaining(['上传音频中…', '云端识别中…', '整理文字稿…']));
    expect(jobs.at(-1)).toMatchObject({ phase: 'done', progress: 1, label: '转写完成 · 计费时长 3 分钟' });
    expect(fetchLog).toContain('https://oss.example.com');
    expect(cleanupPrompts).toHaveLength(1);
    expect(await client.request('books.transcript', { id: 'a1' })).toEqual([
      { startMs: 0, endMs: 900, text: '你好，世界。', speakerId: 0 },
      { startMs: 1000, endMs: 1900, text: '第二句。', speakerId: 0 },
    ]);
    expect(await client.request('transcribe.state', { bookId: 'a1' })).toEqual({ state: 'idle', label: null });
    // 任务登记里也有这一条（任务 B3）
    expect(await client.request('jobs.list', {})).toEqual([
      expect.objectContaining({ jobId: (res as { jobId: string }).jobId, kind: 'transcribe', subject: 'a1', phase: 'done' }),
    ]);

    // 同一文件再转：命中缓存，不再提交识别
    fetchLog = [];
    await client.request('transcribe.start', { bookId: 'a1', cleanup: false });
    await svc.transcribe.idle();
    expect(fetchLog.some(u => u.endsWith('/audio/asr/transcription'))).toBe(false);
  });

  it('没下载的播客：界面给 audioUrl，服务下载到本地、写回 media_path，用直链识别（不上传）', async () => {
    await start(transcribeDeps(['你好世界', '第二句']));
    await addMediaBook('p1', null, 'https://podcast.example.com/ep/1');
    await expect(client.request('transcribe.start', { bookId: 'p1' })).rejects.toMatchObject({ code: 'precondition_failed' });

    const res = await client.request('transcribe.start', { bookId: 'p1', audioUrl: 'https://cdn.example.com/ep.mp3', cleanup: false });
    expect(res).toMatchObject({ started: true });
    await svc.transcribe.idle();
    expect(fetchLog).not.toContain('https://oss.example.com');
    const rows = await client.request('x.sql.select', { sql: 'SELECT media_path FROM books WHERE id = ?', params: ['p1'] }) as Array<{ media_path: string }>;
    expect(rows[0].media_path).toMatch(/audio\.mp3$/);
    expect(await fs.readFile(rows[0].media_path)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(await client.request('books.transcript', { id: 'p1' })).toHaveLength(2);
    expect(cleanupPrompts).toHaveLength(0);
  });

  it('jobs.cancel 中止在跑的转写：任务记 cancelled，transcribe.state 报失败，可以再开', async () => {
    const base = dashscopeFetch(['x']);
    // 识别一直不出结果，等着被取消
    const stuck = (async (url: string, init?: RequestInit) =>
      String(url).endsWith('/tasks/t1') ? new Response(JSON.stringify({ output: { task_status: 'RUNNING' } })) : base(url, init)) as typeof fetch;
    await start({ ...transcribeDeps(['x']), fetch: stuck });
    const media = path.join(dataDir, 'long.m4a');
    await fs.writeFile(media, new Uint8Array([7]));
    await addMediaBook('c1', media);
    const seen: ChangeMessage[] = [];
    client.onChange(m => seen.push(m));
    const res = (await client.request('transcribe.start', { bookId: 'c1' })) as { jobId: string };
    for (let i = 0; i < 200 && !jobsOf(seen).some(j => j.label === '云端识别中…'); i++) await new Promise(r => setTimeout(r, 5));
    await client.request('jobs.cancel', { jobId: res.jobId });
    await svc.transcribe.idle();
    await new Promise(r => setTimeout(r, 0));
    expect(jobsOf(seen).at(-1)).toMatchObject({ jobId: res.jobId, phase: 'cancelled' });
    expect(await client.request('transcribe.state', { bookId: 'c1' })).toMatchObject({ state: 'failed' });
    // 结束了的再取消：什么都不做；不存在的：not_found
    await expect(client.request('jobs.cancel', { jobId: res.jobId })).resolves.toBeNull();
    await expect(client.request('jobs.cancel', { jobId: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('设置 transcribe_cleanup = false 时默认不清洗；识别失败记 failed 并带原因', async () => {
    await start(transcribeDeps([]));
    await client.request('settings.set', { key: 'transcribe_cleanup', value: false });
    const media = path.join(dataDir, 'empty.m4a');
    await fs.writeFile(media, new Uint8Array([9]));
    await addMediaBook('e1', media);
    const seen: ChangeMessage[] = [];
    client.onChange(m => seen.push(m));
    await client.request('transcribe.start', { bookId: 'e1' });
    await svc.transcribe.idle();
    await new Promise(r => setTimeout(r, 0));
    // 识别出 0 句 → 失败
    expect(jobsOf(seen).at(-1)).toMatchObject({ phase: 'failed', error: expect.stringContaining('0 句') });
    expect(await client.request('transcribe.state', { bookId: 'e1' })).toMatchObject({ state: 'failed' });
    expect(cleanupPrompts).toHaveLength(0);
  });

  it('缺百炼 Key、不是音视频、找不到书：不开任务，说明原因', async () => {
    await start({ ...transcribeDeps(['x']), readKey: async () => '' });
    await addMediaBook('k1', path.join(dataDir, 'x.m4a'));
    await sql('INSERT INTO books (id, file_path, title, format, created_at) VALUES (?, ?, ?, ?, ?)', ['b1', '/b.epub', '书', 'epub', 1]);
    expect(await client.request('transcribe.start', { bookId: 'k1' })).toEqual({ started: false, reason: 'missing_key' });
    expect(await client.request('transcribe.start', { bookId: 'b1' })).toEqual({ started: false, reason: 'not_media' });
    expect(await client.request('transcribe.start', { bookId: 'nope' })).toEqual({ started: false, reason: 'not_found' });
  });
});
