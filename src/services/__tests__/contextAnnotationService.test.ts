// @vitest-environment node
/**
 * contextAnnotationService.test.ts — BEV-377 第三步：上下文注释
 *
 * 覆盖：
 *  - 同章多 chunk 的 system 消息（书名+章题+全文）逐字节一致，命中 DeepSeek 前缀缓存。
 *  - 空输出 / 超长输出（异常）计 fail，不落库。
 *  - NoApiKeyError（DeepSeek 无 key）→ 整体静默返回 null，且不写库（update_chunk_contexts_batch
 *    从未被调用）。
 *  - 混合状态：章内部分 chunk 已有 context_text 时，章全文仍含全部 chunk，
 *    但只对 context_text IS NULL 的 chunk 发起 LLM 调用。
 *  - 章间并行调度（章节定位缺失-实施方案 第二节）：章内严格串行、章间受全局并发池
 *    （ANNOTATE_CHAPTER_CONCURRENCY=3）约束、无 key 中止不靠 Promise.all reject 做控制流。
 *  - C3/C4（docs/C2-C4-实施方案.md）：system 消息开头不再写书名；books.language='en' 走
 *    英文模板（含英文任务说明/输出要求），NULL/其他值按中文处理；英文书 MAX_CONTEXT_LEN
 *    放宽到 800。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { selectMock, invokeMock, chatCompleteMock, getSiliconflowKeyMock, embedChapterChunksMock } = vi.hoisted(() => ({
  selectMock: vi.fn(),
  invokeMock: vi.fn().mockResolvedValue(undefined),
  chatCompleteMock: vi.fn(),
  getSiliconflowKeyMock: vi.fn().mockResolvedValue(''),
  embedChapterChunksMock: vi.fn().mockResolvedValue({ ok: 0, fail: 0 }),
}));

vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue({ select: selectMock }) }));
vi.mock('../embeddingService', async () => {
  const actual = await vi.importActual<typeof import('../embeddingService')>('../embeddingService');
  return {
    createLimiter: actual.createLimiter,
    getSiliconflowKey: (...args: unknown[]) => getSiliconflowKeyMock(...args),
    embedChapterChunks: (...args: unknown[]) => embedChapterChunksMock(...args),
  };
});
vi.mock('../llm/llmClient', () => ({ chatComplete: (...args: unknown[]) => chatCompleteMock(...args) }));

import { NoApiKeyError } from '../llm/types';
import { annotateBookChunks } from '../contextAnnotationService';

const BOOK_ID = 'book-1';
const CHAPTER_ID = 'cc1';

function chatResult(content: string) {
  return { content, finishReason: 'stop' };
}

interface ChapterFixture {
  title: string | null;
  fullTexts: string[];
}

/** 路由 db.select：按 SQL 关键字 + 参数（chapterChunkId）分派到对应的测试夹具，支持多章并发场景。 */
function routeMultiSelect(
  pendingRows: Array<{ id: string; chapter_chunk_id: string; text: string; seq: number }>,
  chapters: Record<string, ChapterFixture>,
  bookTitle = '测试书',
  bookLanguage: string | null = 'zh',
) {
  selectMock.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('context_text IS NULL')) return pendingRows;
    if (sql.includes('SELECT title, language FROM books')) return [{ title: bookTitle, language: bookLanguage }];
    if (sql.includes('SELECT chapter_title FROM chapter_chunks')) {
      const id = params?.[0] as string;
      return [{ chapter_title: chapters[id]?.title ?? null }];
    }
    if (sql.includes('SELECT text FROM paragraph_chunks WHERE chapter_chunk_id')) {
      const id = params?.[0] as string;
      return (chapters[id]?.fullTexts ?? []).map((text) => ({ text }));
    }
    // 重嵌入时取全量 chunk（含 context_text 列）：测试里 embedChapterChunks 已被 mock，
    // 内容不影响断言，返回空数组即可。
    return [];
  });
}

/** 单章场景的便捷封装，等价于原先的 routeSelect。 */
function routeSelect(
  pendingRows: Array<{ id: string; chapter_chunk_id: string; text: string; seq: number }>,
  allChapterTexts: string[],
  chapterTitle: string | null = '第一章',
  bookLanguage: string | null = 'zh',
) {
  routeMultiSelect(pendingRows, { [CHAPTER_ID]: { title: chapterTitle, fullTexts: allChapterTexts } }, '测试书', bookLanguage);
}

describe('annotateBookChunks', () => {
  beforeEach(() => {
    selectMock.mockReset();
    invokeMock.mockClear();
    chatCompleteMock.mockReset();
    getSiliconflowKeyMock.mockResolvedValue('');
    embedChapterChunksMock.mockClear();
  });

  it('无待注释 chunk 时返回 {ok:0, fail:0}，不调用 LLM', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('context_text IS NULL')) return [];
      return [];
    });
    const result = await annotateBookChunks(BOOK_ID);
    expect(result).toEqual({ ok: 0, fail: 0 });
    expect(chatCompleteMock).not.toHaveBeenCalled();
  });

  it('同章多 chunk 的 system 消息逐字节一致（前缀缓存命中的前提）', async () => {
    routeSelect(
      [
        { id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段正文', seq: 0 },
        { id: 'p2', chapter_chunk_id: CHAPTER_ID, text: '第二段正文', seq: 1 },
      ],
      ['第一段正文', '第二段正文'],
    );
    chatCompleteMock.mockResolvedValue(chatResult('本段出自《测试书》第一章，讨论……'));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 2, fail: 0 });
    expect(chatCompleteMock).toHaveBeenCalledTimes(2);

    const systemMsg1 = chatCompleteMock.mock.calls[0][1][0].content;
    const systemMsg2 = chatCompleteMock.mock.calls[1][1][0].content;
    expect(systemMsg1).toBe(systemMsg2);
    expect(systemMsg1).toContain('测试书');
    expect(systemMsg1).toContain('第一章');
    // 章名必须要求「原样照抄」：否则模型会在同一章内混用「第5章」/「第五章」，
    // 而 BM25 是字面匹配，章节定位型提问的召回会被砍半（实测中段几章接近 50/50）。
    // C4：写进输出的约束里不出现书名（书名在同书内恒定重复，对检索无区分度，是纯底噪）。
    expect(systemMsg1).toContain('章节标题必须原样照抄');
    expect(systemMsg1).not.toContain('本段出自');
    // 固定开场句式已废除（同书恒定重复，稀释有信息量的词）
    expect(systemMsg1).toContain('不要使用固定的开场句式');

    // user 消息各自为对应 chunk 原文
    expect(chatCompleteMock.mock.calls[0][1][1].content).toBe('第一段正文');
    expect(chatCompleteMock.mock.calls[1][1][1].content).toBe('第二段正文');

    // 落库调用一次，两条 item 都在
    expect(invokeMock).toHaveBeenCalledWith('update_chunk_contexts_batch', {
      items: [
        { chunkId: 'p1', bookId: BOOK_ID, contextText: '本段出自《测试书》第一章，讨论……' },
        { chunkId: 'p2', bookId: BOOK_ID, contextText: '本段出自《测试书》第一章，讨论……' },
      ],
    });
  });

  it('空输出 / 超长输出计 fail，不计入落库 items', async () => {
    routeSelect(
      [
        { id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 },
        { id: 'p2', chapter_chunk_id: CHAPTER_ID, text: '第二段', seq: 1 },
      ],
      ['第一段', '第二段'],
    );
    chatCompleteMock
      .mockResolvedValueOnce(chatResult('   ')) // 空输出（trim 后为空）
      .mockResolvedValueOnce(chatResult('长'.repeat(501))); // 超长异常输出

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 0, fail: 2 });
    expect(invokeMock).not.toHaveBeenCalled(); // items 为空，跳过落库
  });

  it('超时预算 120s 且超时不重试（整章全文 prompt 实测正常返回要 29.6~96s）', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 }],
      ['第一段'],
    );
    chatCompleteMock.mockResolvedValueOnce(chatResult('注释'));

    await annotateBookChunks(BOOK_ID);

    // 原值 30s 压在正常耗时下沿，服务端稍慢即整条判失败（341 块的书 10 分钟只落 9 条）
    const opts = chatCompleteMock.mock.calls[0][2];
    expect(opts.timeoutMs).toBe(120_000);
    // 大 prompt 超时重发只是把耗时和 token 成倍烧掉；失败的 chunk 下轮触发会重试
    expect(opts.retryOnTimeout).toBe(false);
  });

  it('NoApiKeyError（DeepSeek 无 key）→ 整体静默返回 null，不写库', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 }],
      ['第一段'],
    );
    chatCompleteMock.mockRejectedValue(new NoApiKeyError('DeepSeek'));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('embedKey 为空时打印明确日志（不与"注释完成"混在一起），不调用重嵌入', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 }],
      ['第一段'],
    );
    chatCompleteMock.mockResolvedValue(chatResult('本段出自《测试书》第一章，讨论……'));
    getSiliconflowKeyMock.mockResolvedValue('');
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 1, fail: 0 });
    expect(embedChapterChunksMock).not.toHaveBeenCalled();
    expect(infoSpy.mock.calls.some((args) => String(args[0]).includes('无 siliconflow key，本次仅写注释不重嵌入'))).toBe(true);
    infoSpy.mockRestore();
  });

  it('章级重嵌入返回 fail>0 时计入 embedFail 并 warn，不再被完全吞掉', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 }],
      ['第一段'],
    );
    chatCompleteMock.mockResolvedValue(chatResult('本段出自《测试书》第一章，讨论……'));
    getSiliconflowKeyMock.mockResolvedValue('sk-test');
    embedChapterChunksMock.mockResolvedValue({ ok: 0, fail: 1 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await annotateBookChunks(BOOK_ID);

    // 注释本身成功，embed 失败不影响 annotate 计数，但需在日志中体现
    expect(result).toEqual({ ok: 1, fail: 0 });
    expect(embedChapterChunksMock).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls.some((args) => String(args[0]).includes('重嵌入部分失败'))).toBe(true);
    expect(warnSpy.mock.calls.some((args) => String(args[0]).includes('重嵌入完成：成功 0 / 失败 1'))).toBe(true);
    warnSpy.mockRestore();
  });

  it('混合状态：章全文含全部 chunk，仅对 context_text IS NULL 的 chunk 调用 LLM', async () => {
    // 章内 3 个 chunk：seq1 已注释（不在 pending 里），seq0/seq2 待注释
    routeSelect(
      [
        { id: 'p0', chapter_chunk_id: CHAPTER_ID, text: '开头段落', seq: 0 },
        { id: 'p2', chapter_chunk_id: CHAPTER_ID, text: '结尾段落', seq: 2 },
      ],
      ['开头段落', '中间段落（已注释）', '结尾段落'],
    );
    chatCompleteMock.mockResolvedValue(chatResult('本段出自《测试书》第一章，讨论……'));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 2, fail: 0 });
    // 只对待注释的两个 chunk 发起调用（中间已注释的不出现在 user 消息里）
    expect(chatCompleteMock).toHaveBeenCalledTimes(2);
    const userTexts = chatCompleteMock.mock.calls.map((c) => c[1][1].content);
    expect(userTexts).toEqual(['开头段落', '结尾段落']);

    // 但 system 消息（章全文）包含全部三段，包括已注释的那段
    const systemMsg = chatCompleteMock.mock.calls[0][1][0].content;
    expect(systemMsg).toContain('开头段落');
    expect(systemMsg).toContain('中间段落（已注释）');
    expect(systemMsg).toContain('结尾段落');
  });

  // ── 章间并行调度 ─────────────────────────────────────────────────────────

  it('章内严格串行：第二个 chunk 的调用在第一个完全 resolve 之后才发起', async () => {
    routeSelect(
      [
        { id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 },
        { id: 'p2', chapter_chunk_id: CHAPTER_ID, text: '第二段', seq: 1 },
      ],
      ['第一段', '第二段'],
    );

    const timeline: string[] = [];
    chatCompleteMock.mockImplementation(async (_task: string, messages: Array<{ content: string }>) => {
      const chunkText = messages[1].content;
      timeline.push(`start:${chunkText}`);
      // 第一段人为延迟，若实现是并发的，"start:第二段" 会在这段延迟内插入进来
      await new Promise((r) => setTimeout(r, chunkText === '第一段' ? 15 : 0));
      timeline.push(`end:${chunkText}`);
      return chatResult(`${chunkText}结果`);
    });

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 2, fail: 0 });
    expect(timeline).toEqual(['start:第一段', 'end:第一段', 'start:第二段', 'end:第二段']);
  });

  it('章间并行：3 章的书存在"两章同时在飞"的时刻', async () => {
    const chapterIds = ['cc1', 'cc2', 'cc3'];
    routeMultiSelect(
      chapterIds.map((id, i) => ({ id: `p${i}`, chapter_chunk_id: id, text: `段落${i}`, seq: 0 })),
      Object.fromEntries(chapterIds.map((id, i) => [id, { title: `第${i}章`, fullTexts: [`段落${i}`] }])),
    );

    let active = 0;
    let maxActive = 0;
    const resolvers: Array<() => void> = [];
    chatCompleteMock.mockImplementation(() => {
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise((resolve) => {
        resolvers.push(() => {
          active--;
          resolve(chatResult('结果'));
        });
      });
    });

    const resultPromise = annotateBookChunks(BOOK_ID);

    await vi.waitFor(() => expect(chatCompleteMock).toHaveBeenCalledTimes(3));
    expect(maxActive).toBeGreaterThan(1); // 至少两章同时在飞

    resolvers.forEach((r) => r());
    const result = await resultPromise;
    expect(result).toEqual({ ok: 3, fail: 0 });
  });

  it('并发上限：5 章排队，同时在飞的章数 ≤ 3（ANNOTATE_CHAPTER_CONCURRENCY）', async () => {
    const chapterIds = ['cc1', 'cc2', 'cc3', 'cc4', 'cc5'];
    routeMultiSelect(
      chapterIds.map((id, i) => ({ id: `p${i}`, chapter_chunk_id: id, text: `段落${i}`, seq: 0 })),
      Object.fromEntries(chapterIds.map((id, i) => [id, { title: `第${i}章`, fullTexts: [`段落${i}`] }])),
    );

    const resolvers: Array<() => void> = [];
    chatCompleteMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve(chatResult('结果')));
        }),
    );

    const resultPromise = annotateBookChunks(BOOK_ID);

    await vi.waitFor(() => expect(chatCompleteMock).toHaveBeenCalledTimes(3));
    // 多轮微任务后仍只有 3 个在飞，第 4 章未被调度
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(chatCompleteMock).toHaveBeenCalledTimes(3);

    resolvers[0]();
    await vi.waitFor(() => expect(chatCompleteMock).toHaveBeenCalledTimes(4));
    resolvers[1]();
    resolvers[2]();
    await vi.waitFor(() => expect(chatCompleteMock).toHaveBeenCalledTimes(5));

    resolvers.slice(3).forEach((r) => r());
    const result = await resultPromise;
    expect(result).toEqual({ ok: 5, fail: 0 });
  });

  it('无 key 中止：并发中多章命中 NoApiKeyError，整本书返回 null，不写库（不靠 Promise.all reject）', async () => {
    const chapterIds = ['cc1', 'cc2', 'cc3'];
    routeMultiSelect(
      chapterIds.map((id, i) => ({ id: `p${i}`, chapter_chunk_id: id, text: `段落${i}`, seq: 0 })),
      Object.fromEntries(chapterIds.map((id, i) => [id, { title: `第${i}章`, fullTexts: [`段落${i}`] }])),
    );
    chatCompleteMock.mockRejectedValue(new NoApiKeyError('DeepSeek'));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('单章任务拒绝（如 db.select 抛错）不拖垮其余章：整章计 fail，其余章正常完成', async () => {
    // code review 回归：原先用 Promise.all，任一章拒绝会让本函数提前返回并释放同书锁，
    // 而其余章仍在并发池里继续写库——锁提前释放后第二轮标注会重复调 LLM（重复付费）。
    // 改 allSettled 后，必须等所有章落定才返回，且拒绝的章按其 chunk 数计 fail。
    const chapterIds = ['cc1', 'cc2', 'cc3'];
    routeMultiSelect(
      chapterIds.map((id, i) => ({ id: `p${i}`, chapter_chunk_id: id, text: `段落${i}`, seq: 0 })),
      Object.fromEntries(chapterIds.map((id, i) => [id, { title: `第${i}章`, fullTexts: [`段落${i}`] }])),
    );
    // 让 cc2 取章标题时抛错，模拟 SQLite busy
    const baseImpl = selectMock.getMockImplementation()!;
    selectMock.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT chapter_title FROM chapter_chunks') && params?.[0] === 'cc2') {
        throw new Error('database is locked');
      }
      return baseImpl(sql, params);
    });
    chatCompleteMock.mockResolvedValue(chatResult('注释'));

    const result = await annotateBookChunks(BOOK_ID);

    // cc1 / cc3 成功各 1 条；cc2 在准备阶段读库失败 → 返回全 0 且**不计 fail**。
    // 不计 fail 是有意的：该章一个 LLM 调用都没发，chunk 仍是 context_text IS NULL，
    // 下次触发原样重试。若计成 fail，调用方会误判"注释已尽力"，让 runBackfill 把它
    // 当成"注释跳过"用裸文本嵌入并标 done，实测正是这条路径把 339 段打成只成 2 段。
    expect(result).toEqual({ ok: 2, fail: 0 });
    // 成功的两章都已落库，说明拒绝章没有中断其余章
    expect(invokeMock).toHaveBeenCalledTimes(2);
    // 返回时全部章节已落定：此后不应再有新的 LLM 调用
    const callsAtReturn = chatCompleteMock.mock.calls.length;
    await new Promise((r) => setTimeout(r, 10));
    expect(chatCompleteMock.mock.calls.length).toBe(callsAtReturn);
  });

  it('无章题时退回宽松措辞，不强行编造章节标签', async () => {
    routeSelect([{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '正文', seq: 0 }], ['正文'], null);
    chatCompleteMock.mockResolvedValue(chatResult('本段…'));

    await annotateBookChunks(BOOK_ID);

    const systemMsg = chatCompleteMock.mock.calls[0][1][0].content;
    expect(systemMsg).toContain('本章没有标题，用自己的话说明本章讲的是什么');
    expect(systemMsg).not.toContain('原样照抄');
    // 未命名章节只出现在"章节全文"抬头里，不进章名约束
    expect(systemMsg).not.toContain('「未命名章节」必须原样照抄');
  });

  // ── C3/C4：语言跟书走 + 去掉书名 ─────────────────────────────────────────

  it('英文书（books.language="en"）：system 消息全英文，开头不写书名', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: 'Paragraph one', seq: 0 }],
      ['Paragraph one'],
      'Chapter One',
      'en',
    );
    chatCompleteMock.mockResolvedValue(chatResult('This passage is from "Chapter One", it discusses…'));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 1, fail: 0 });
    const systemMsg = chatCompleteMock.mock.calls[0][1][0].content;
    expect(systemMsg).toContain('The chapter title must be copied verbatim');
    expect(systemMsg).not.toContain('本段出自');
    // C4：写进输出的约束里不写书名——书名只出现在背景框架句「from "书名"」里
    expect(systemMsg).not.toContain('Write a retrieval context of about 50 words for the passage from "测试书"');
    expect(systemMsg).toContain('do not use a fixed opening phrase');
    expect(systemMsg).toContain('Respond in English');
    // 全英文：不应残留中文任务说明措辞
    expect(systemMsg).not.toContain('你的任务');
  });

  it('英文书无章题：退回英文宽松措辞，不写书名', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: 'Paragraph one', seq: 0 }],
      ['Paragraph one'],
      null,
      'en',
    );
    chatCompleteMock.mockResolvedValue(chatResult('This passage discusses…'));

    await annotateBookChunks(BOOK_ID);

    const systemMsg = chatCompleteMock.mock.calls[0][1][0].content;
    expect(systemMsg).toContain('No chapter title is available');
    expect(systemMsg).not.toContain('do not rewrite it');
  });

  it('books.language 为 NULL 时按中文处理（沿用改动前的默认行为）', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: '第一段', seq: 0 }],
      ['第一段'],
      '第一章',
      null,
    );
    chatCompleteMock.mockResolvedValue(chatResult('本段出自「第一章」，讨论……'));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 1, fail: 0 });
    const systemMsg = chatCompleteMock.mock.calls[0][1][0].content;
    expect(systemMsg).toContain('你的任务：为用户给出的片段写一段约 50 字的检索上下文');
  });

  it('英文书 MAX_CONTEXT_LEN 放宽到 800：中文阈值下会失败的长度在英文书视为成功', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: 'Paragraph one', seq: 0 }],
      ['Paragraph one'],
      'Chapter One',
      'en',
    );
    // 600 字符：超过中文阈值 500，但在英文阈值 800 以内
    chatCompleteMock.mockResolvedValue(chatResult('a'.repeat(600)));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 1, fail: 0 });
  });

  it('英文书超过 800 字符仍判失败', async () => {
    routeSelect(
      [{ id: 'p1', chapter_chunk_id: CHAPTER_ID, text: 'Paragraph one', seq: 0 }],
      ['Paragraph one'],
      'Chapter One',
      'en',
    );
    chatCompleteMock.mockResolvedValue(chatResult('a'.repeat(801)));

    const result = await annotateBookChunks(BOOK_ID);

    expect(result).toEqual({ ok: 0, fail: 1 });
  });
});
