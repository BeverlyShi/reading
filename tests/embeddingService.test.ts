/**
 * embeddingService 单元测试
 * 覆盖：请求体构造 + 响应解析(index 排序) + 数量不匹配报错 + 429 退避重试
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// mock appFetch（裸 fetch 层）+ invoke（落库），覆盖编排逻辑用得到
const appFetch = vi.fn();
vi.mock('../src/services/httpClient', () => ({
  appFetch: (...args: unknown[]) => appFetch(...args),
}));

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

// mock getDb（仅 backfill 用到 select），避免拉起真实 plugin-sql
const dbSelect = vi.fn();
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ select: (...args: unknown[]) => dbSelect(...args) }),
}));

import {
  embedBatch,
  batchByCharBudget,
  createLimiter,
  embedChapterChunks,
  createEmbeddingMounter,
  backfillBookEmbeddings,
  EMBEDDING_MODEL,
} from '../src/services/embeddingService';
import type { ParagraphChunk } from '../src/types/mindmap';

function chunk(id: string, text: string, bookId = 'b1'): ParagraphChunk {
  return {
    id, bookId, chapterChunkId: 'cc',
    text, charCount: text.length,
    cfiStart: null, cfiEnd: null, seq: 0,
  };
}

// 模拟 findChunksMissingEmbedding 的 DB 行（snake_case）
function missingRow(id: string, chapterChunkId: string) {
  return {
    id, book_id: 'b1', chapter_chunk_id: chapterChunkId,
    text: 'x', char_count: 1, cfi_start: null, cfi_end: null, seq: 0,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  appFetch.mockReset();
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  dbSelect.mockReset();
});

// 按输入长度回显向量的通用 appFetch mock（每个文本回一个一维向量）
function echoEmbeddings() {
  appFetch.mockImplementation(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    const input: string[] = body.input;
    return jsonResponse({ data: input.map((_, i) => ({ index: i, embedding: [i] })) });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('embedBatch', () => {
  it('空输入直接返回空数组，不发请求', async () => {
    const out = await embedBatch([], 'k');
    expect(out).toEqual([]);
    expect(appFetch).not.toHaveBeenCalled();
  });

  it('请求体含 model/input 数组，并带 Authorization 头', async () => {
    appFetch.mockResolvedValueOnce(
      jsonResponse({ data: [{ index: 0, embedding: [1, 2] }, { index: 1, embedding: [3, 4] }] }),
    );

    await embedBatch(['a', 'b'], 'my-key');

    expect(appFetch).toHaveBeenCalledTimes(1);
    const [url, init] = appFetch.mock.calls[0];
    expect(url).toContain('/v1/embeddings');
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer my-key',
    });
    const sent = JSON.parse((init as RequestInit).body as string);
    expect(sent.model).toBe(EMBEDDING_MODEL);
    expect(sent.input).toEqual(['a', 'b']);
  });

  it('按 index 排序对齐，纠正乱序返回', async () => {
    appFetch.mockResolvedValueOnce(
      jsonResponse({
        data: [
          { index: 1, embedding: [3, 4] },
          { index: 0, embedding: [1, 2] },
        ],
      }),
    );

    const out = await embedBatch(['a', 'b'], 'k');
    expect(out).toEqual([[1, 2], [3, 4]]);
  });

  it('返回向量数量与输入不匹配 → 抛错', async () => {
    appFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [1, 2] }] }));
    await expect(embedBatch(['a', 'b'], 'k')).rejects.toThrow(/数量不匹配/);
  });

  it('429 退避重试后成功', async () => {
    vi.useFakeTimers();
    appFetch
      .mockResolvedValueOnce(jsonResponse({ error: 'rate limit' }, 429))
      .mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [9] }] }));

    const p = embedBatch(['a'], 'k');
    await vi.runAllTimersAsync();
    const out = await p;

    expect(out).toEqual([[9]]);
    expect(appFetch).toHaveBeenCalledTimes(2);
  });

  it('4xx（非 429）不重试，直接抛错', async () => {
    appFetch.mockResolvedValueOnce(jsonResponse({ error: 'bad key' }, 401));
    await expect(embedBatch(['a'], 'k')).rejects.toThrow(/siliconflow 401/);
    expect(appFetch).toHaveBeenCalledTimes(1);
  });
});

describe('batchByCharBudget', () => {
  const charOf = (s: string) => s.length;

  it('空输入返回空数组', () => {
    expect(batchByCharBudget([], charOf, 100, 10)).toEqual([]);
  });

  it('按累计字数封顶切分', () => {
    // maxChars=10：'aaaaa'(5)+'bbbbb'(5)=10 满一批；'ccccc'(5) 另起一批
    const out = batchByCharBudget(['aaaaa', 'bbbbb', 'ccccc'], charOf, 10, 100);
    expect(out).toEqual([['aaaaa', 'bbbbb'], ['ccccc']]);
  });

  it('超大单条独立成批，不被丢弃', () => {
    const big = 'x'.repeat(50); // 超过 maxChars=10
    const out = batchByCharBudget(['a', big, 'b'], charOf, 10, 100);
    // 'a' 单独 → big 超限另起且独占 → 'b' 再另起
    expect(out).toEqual([['a'], [big], ['b']]);
  });

  it('条数兜底上限生效（字数没超也按条数切）', () => {
    const out = batchByCharBudget(['a', 'b', 'c'], charOf, 1000, 2);
    expect(out).toEqual([['a', 'b'], ['c']]);
  });

  it('所有元素累计未超限 → 单批', () => {
    const out = batchByCharBudget(['a', 'b', 'c'], charOf, 1000, 100);
    expect(out).toEqual([['a', 'b', 'c']]);
  });
});

describe('createLimiter', () => {
  it('同时运行的任务不超过上限，且全部完成', async () => {
    const limit = createLimiter(2);
    let active = 0;
    let maxActive = 0;
    const done: number[] = [];

    const deferreds = Array.from({ length: 5 }, () => {
      let resolve!: () => void;
      const p = new Promise<void>((r) => { resolve = r; });
      return { p, resolve };
    });

    const tasks = deferreds.map((d, i) =>
      limit(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await d.p;
        active--;
        done.push(i);
      }),
    );

    // limiter 同步启动任务到首个 await：此刻应恰好 2 个在跑、3 个排队
    expect(active).toBe(2);

    deferreds.forEach((d) => d.resolve());
    await Promise.all(tasks);

    expect(maxActive).toBe(2);
    expect(done.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('embedChapterChunks', () => {
  it('全成功 → 落库一次，ok 计数等于 chunk 数', async () => {
    echoEmbeddings();
    const chunks = [chunk('c1', 'aaa'), chunk('c2', 'bbb'), chunk('c3', 'ccc')];

    const res = await embedChapterChunks(chunks, 'k');

    expect(res).toEqual({ ok: 3, fail: 0 });
    expect(invoke).toHaveBeenCalledTimes(1);
    const [cmd, args] = invoke.mock.calls[0];
    expect(cmd).toBe('write_chunk_embeddings_batch');
    expect((args as { embeddings: unknown[] }).embeddings).toHaveLength(3);
  });

  it('部分批次失败 → 失败批计入 fail，成功批仍落库', async () => {
    // 两个 4000 字 chunk → 字数预算(6000)强制切成两批，各 1 条
    const big = (c: string) => c.repeat(4000);
    appFetch
      .mockResolvedValueOnce(jsonResponse({ error: 'bad request' }, 400)) // 第一批 4xx 直接抛
      .mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [9] }] }));

    const res = await embedChapterChunks([chunk('c1', big('a')), chunk('c2', big('b'))], 'k');

    expect(res).toEqual({ ok: 1, fail: 1 });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect((invoke.mock.calls[0][1] as { embeddings: unknown[] }).embeddings).toHaveLength(1);
  });

  it('落库失败 → ok 归零，全部计入 fail', async () => {
    echoEmbeddings();
    invoke.mockRejectedValueOnce(new Error('db locked'));

    const res = await embedChapterChunks([chunk('c1', 'aaa'), chunk('c2', 'bbb')], 'k');

    expect(res).toEqual({ ok: 0, fail: 2 });
  });

  it('空章节 → 不发请求、不落库', async () => {
    const res = await embedChapterChunks([], 'k');
    expect(res).toEqual({ ok: 0, fail: 0 });
    expect(appFetch).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('createEmbeddingMounter', () => {
  it('无 key → 所有章节跳过，不发请求不落库', async () => {
    const mounter = createEmbeddingMounter('');
    mounter.mountChapter([chunk('c1', 'aaa')]);
    const counters = await mounter.finish();

    expect(counters).toEqual({ ok: 0, fail: 0 });
    expect(appFetch).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('空章节跳过，不发请求', async () => {
    const mounter = createEmbeddingMounter('k');
    mounter.mountChapter([]);
    const counters = await mounter.finish();

    expect(counters).toEqual({ ok: 0, fail: 0 });
    expect(appFetch).not.toHaveBeenCalled();
  });

  it('多章并发向量化 → finish 汇总累计计数', async () => {
    echoEmbeddings();
    const mounter = createEmbeddingMounter('k', 2);

    mounter.mountChapter([chunk('a1', 'x'), chunk('a2', 'y')]);
    mounter.mountChapter([chunk('b1', 'z')]);
    const counters = await mounter.finish();

    expect(counters).toEqual({ ok: 3, fail: 0 });
    expect(invoke).toHaveBeenCalledTimes(2); // 每章各落库一次
  });
});

describe('backfillBookEmbeddings', () => {
  it('无 key → 返回 null，不查库', async () => {
    const r = await backfillBookEmbeddings('b1', '');
    expect(r).toBeNull();
    expect(dbSelect).not.toHaveBeenCalled();
  });

  it('无缺失 → 返回 {0,0}，不发请求', async () => {
    dbSelect.mockResolvedValueOnce([]);
    const r = await backfillBookEmbeddings('b1', 'k');
    expect(r).toEqual({ ok: 0, fail: 0 });
    expect(appFetch).not.toHaveBeenCalled();
  });

  it('有缺失 → 按 chapter_chunk_id 分组补跑并逐组落库', async () => {
    echoEmbeddings();
    dbSelect.mockResolvedValueOnce([
      missingRow('c1', 'cc1'),
      missingRow('c2', 'cc1'),
      missingRow('c3', 'cc2'),
    ]);

    const r = await backfillBookEmbeddings('b1', 'k');

    expect(r).toEqual({ ok: 3, fail: 0 });
    expect(invoke).toHaveBeenCalledTimes(2); // cc1 / cc2 各落库一次
  });
});
