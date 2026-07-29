/**
 * deliveryContext.test.ts — research/tools/deliveryContext.ts（BEV-368 方案 D，BEV-380 同轮去重）
 *
 * 覆盖：短书全文附加 + 同批次去重、长书邻接 chunk + 截断、候选/登记簿字段不受影响
 * （buildBookDeliveryContext 只读 NormalizedSearchResult，不做任何 mutation），以及 BEV-380
 * 跨调用共享 TurnDeliveryState 的整轮去重 + 短桩渲染。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const contentRawMock = vi.hoisted(() => ({ getContentRawText: vi.fn(async (_id: string) => '') }));
const envMock = vi.hoisted(() => ({ isTauri: vi.fn(() => true) }));
const dbMock = vi.hoisted(() => ({
  select: vi.fn(async (_sql: string, _params: unknown[] = []) => [] as unknown[]),
}));

vi.mock('../../contentRawService', () => ({
  getContentRawText: contentRawMock.getContentRawText,
}));
vi.mock('../../env', () => ({ isTauri: envMock.isTauri }));
vi.mock('../../db', () => ({ getDb: async () => dbMock }));

import {
  buildBookDeliveryContext,
  createTurnDeliveryState,
  SHORT_BOOK_CHAR_THRESHOLD,
  ADJACENT_CONTEXT_MAX_CHARS,
} from '../research/tools/deliveryContext';
import { bookRef, type NormalizedSearchResult } from '../protocol';

function makeBookResult(opts: {
  resultRef: string;
  bookId: string;
  bookTitle: string;
  chunkId: string;
  chapterTitle?: string;
}): NormalizedSearchResult {
  return {
    resultRef: opts.resultRef,
    actionId: 'a1',
    questionId: 'loop',
    source: 'book',
    title: opts.bookTitle,
    snippet: '片段摘要',
    citable: true,
    book: {
      bookRef: bookRef(opts.bookId),
      bookTitle: opts.bookTitle,
      ...(opts.chapterTitle ? { chapterTitle: opts.chapterTitle } : {}),
      chunkId: opts.chunkId,
      text: '命中 chunk 原文',
      cfiStart: 'epubcfi(/fake)',
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  envMock.isTauri.mockReturnValue(true);
  dbMock.select.mockResolvedValue([]);
  contentRawMock.getContentRawText.mockResolvedValue('');
});

describe('buildBookDeliveryContext：短书全文', () => {
  it('短书（剥 HTML 后 < 阈值）附全文，同批次同一本书只附一次', async () => {
    const shortText = '<p>' + '短书全文内容。'.repeat(50) + '</p>'; // 剥标签后远小于阈值
    contentRawMock.getContentRawText.mockImplementation(async (id: string) =>
      id === 'bookA' ? shortText : '',
    );

    const results = [
      makeBookResult({ resultRef: 'r1', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c1' }),
      makeBookResult({ resultRef: 'r2', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c2' }),
    ];

    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    expect(contextText).toContain('短书甲');
    expect(contextText).toContain('全文');
    expect(contextText).toContain('短书全文内容');
    // 同批次内同一本书只附一次：全文标记只出现一次
    const occurrences = (contextText!.match(/短书甲》全文/g) ?? []).length;
    expect(occurrences).toBe(1);
    // 长书路径（DB 查询）不应被触发
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it('无 content_raw（如 EPUB）按长书处理，不静默丢弃增强', async () => {
    contentRawMock.getContentRawText.mockResolvedValue(''); // 模拟 EPUB 无 content_raw
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('chapter_chunk_id, seq FROM')) {
        return [{ chapter_chunk_id: 'cc1', seq: 1 }];
      }
      return [{ text: '前一段内容', seq: 0 }, { text: '后一段内容', seq: 2 }];
    });

    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookEpub', bookTitle: '无摘要书', chunkId: 'c1' })];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toContain('前一段内容');
    expect(contextText).toContain('后一段内容');
  });
});

describe('buildBookDeliveryContext：长书邻接 chunk', () => {
  it('长书附邻接 chunk（前一个/后一个），并按上限截断', async () => {
    const longText = '<p>' + 'x'.repeat(SHORT_BOOK_CHAR_THRESHOLD + 100) + '</p>';
    contentRawMock.getContentRawText.mockResolvedValue(longText);

    const overLong = 'y'.repeat(ADJACENT_CONTEXT_MAX_CHARS + 500);
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('chapter_chunk_id, seq FROM')) {
        return [{ chapter_chunk_id: 'cc1', seq: 5 }];
      }
      return [{ text: overLong, seq: 4 }, { text: '后段', seq: 6 }];
    });

    const results = [
      makeBookResult({ resultRef: 'r1', bookId: 'bookLong', bookTitle: '长书乙', chunkId: 'c5', chapterTitle: '第三章' }),
    ];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    expect(contextText).toContain('长书乙');
    expect(contextText).toContain('第三章');
    // 截断生效：整段长度不超过上限（加上前缀说明文字，只校验正文部分被截断）
    const bodyMatch = contextText!.match(/【邻接上下文[^】]*】\n([\s\S]*)/);
    expect(bodyMatch).toBeTruthy();
    expect(bodyMatch![1].length).toBeLessThanOrEqual(ADJACENT_CONTEXT_MAX_CHARS);
  });

  it('无候选/无书籍命中返回 undefined', async () => {
    const contextText = await buildBookDeliveryContext([]);
    expect(contextText).toBeUndefined();
  });

  it('无邻接 chunk（DB 查不到）该候选不产出区块', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('');
    dbMock.select.mockResolvedValue([]); // 自身 chunk 都查不到
    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookX', bookTitle: '未知书', chunkId: 'missing' })];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeUndefined();
  });
});

describe('buildBookDeliveryContext：不影响候选/登记簿字段', () => {
  it('只读 NormalizedSearchResult，不 mutate 输入', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('<p>短文全文内容。</p>');
    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookA', bookTitle: '书甲', chunkId: 'c1' })];
    const snapshot = JSON.parse(JSON.stringify(results));
    await buildBookDeliveryContext(results);
    expect(results).toEqual(snapshot);
  });
});

describe('buildBookDeliveryContext：整轮共享去重（BEV-380）', () => {
  it('同轮两次调用命中同一短书：第一次附全文，第二次渲染短桩而非再附一次全文', async () => {
    const shortText = '<p>' + '短书全文内容。'.repeat(50) + '</p>';
    contentRawMock.getContentRawText.mockImplementation(async (id: string) =>
      id === 'bookA' ? shortText : '',
    );
    const turnState = createTurnDeliveryState();

    // 第一次调用：命中 bookA 的 chunk c1，候选别名 src_1
    const firstCallResults = [makeBookResult({ resultRef: 'r1', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c1' })];
    const firstContext = await buildBookDeliveryContext(
      firstCallResults,
      new Map([['r1', 'src_1']]),
      turnState,
    );
    expect(firstContext).toContain('短书甲》全文');
    expect(firstContext).toContain('短书全文内容');

    // 第二次调用（同轮）：命中 bookA 的另一个 chunk c2，候选别名 src_2
    const secondCallResults = [makeBookResult({ resultRef: 'r2', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c2' })];
    const secondContext = await buildBookDeliveryContext(
      secondCallResults,
      new Map([['r2', 'src_2']]),
      turnState,
    );
    expect(secondContext).toBeDefined();
    // 短桩不再重复全文正文
    expect(secondContext).not.toContain('短书全文内容');
    expect(secondContext).not.toContain('以下为《短书甲》全文');
    // 短桩引用本轮已交付全文的别名，且指明本次调用无新增内容
    expect(secondContext).toContain('短书甲');
    expect(secondContext).toContain('src_1');
    expect(secondContext).toContain('本次调用无新增内容');
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it('同轮同一 chunk 被两次调用各自命中：不重复渲染全文/短桩堆叠（渲染确定性）', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('<p>短文内容。</p>');
    const turnState = createTurnDeliveryState();

    const first = await buildBookDeliveryContext(
      [makeBookResult({ resultRef: 'r1', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c1' })],
      new Map([['r1', 'src_1']]),
      turnState,
    );
    // 第二次调用命中的仍是同一 resultRef r1（同一 chunk，复用同一别名 src_1）
    const second = await buildBookDeliveryContext(
      [makeBookResult({ resultRef: 'r1', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c1' })],
      new Map([['r1', 'src_1']]),
      turnState,
    );
    expect(first).toContain('全文');
    expect(second).toContain('src_1');
    expect(second).not.toContain('短文内容');
  });

  it('不传 turnState 时退化为单次调用内去重（向后兼容旧行为）', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('<p>短文内容。</p>');
    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookA', bookTitle: '短书甲', chunkId: 'c1' })];
    const first = await buildBookDeliveryContext(results);
    const second = await buildBookDeliveryContext(results);
    // 两次都是独立的全新 turnState（未传参数），各自都附一次全文，互不影响
    expect(first).toContain('短文内容');
    expect(second).toContain('短文内容');
  });
});
