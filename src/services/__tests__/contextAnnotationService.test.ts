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
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { selectMock, invokeMock, chatCompleteMock, getSiliconflowKeyMock, embedChapterChunksMock } = vi.hoisted(() => ({
  selectMock: vi.fn(),
  invokeMock: vi.fn().mockResolvedValue(undefined),
  chatCompleteMock: vi.fn(),
  getSiliconflowKeyMock: vi.fn().mockResolvedValue(''),
  embedChapterChunksMock: vi.fn().mockResolvedValue({ ok: 0, fail: 0 }),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue({ select: selectMock }) }));
vi.mock('../embeddingService', () => ({
  getSiliconflowKey: (...args: unknown[]) => getSiliconflowKeyMock(...args),
  embedChapterChunks: (...args: unknown[]) => embedChapterChunksMock(...args),
}));
vi.mock('../llm/llmClient', () => ({ chatComplete: (...args: unknown[]) => chatCompleteMock(...args) }));

import { NoApiKeyError } from '../llm/types';
import { annotateBookChunks } from '../contextAnnotationService';

const BOOK_ID = 'book-1';
const CHAPTER_ID = 'cc1';

function chatResult(content: string) {
  return { content, finishReason: 'stop' };
}

/** 路由 db.select：按 SQL 关键字分派到对应的测试夹具。 */
function routeSelect(
  pendingRows: Array<{ id: string; chapter_chunk_id: string; text: string; seq: number }>,
  allChapterTexts: string[],
) {
  selectMock.mockImplementation(async (sql: string) => {
    if (sql.includes('context_text IS NULL')) return pendingRows;
    if (sql.includes('SELECT title FROM books')) return [{ title: '测试书' }];
    if (sql.includes('SELECT chapter_title FROM chapter_chunks')) return [{ chapter_title: '第一章' }];
    if (sql.includes('SELECT text FROM paragraph_chunks WHERE chapter_chunk_id')) {
      return allChapterTexts.map((text) => ({ text }));
    }
    if (sql.includes('context_text\n             FROM paragraph_chunks') || sql.includes('p.context_text') || sql.includes(', context_text')) {
      return [];
    }
    return [];
  });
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
});
