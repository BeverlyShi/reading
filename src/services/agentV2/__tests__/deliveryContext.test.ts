/**
 * deliveryContext.test.ts — research/tools/deliveryContext.ts（BEV-368 方案 D，BEV-380 同轮去重，
 * C1 结构组扩展）
 *
 * 覆盖：短书全文附加 + 同批次去重、长书邻接 chunk + 截断、候选/登记簿字段不受影响
 * （buildBookDeliveryContext 只读 NormalizedSearchResult，不做任何 mutation），BEV-380
 * 跨调用共享 TurnDeliveryState 的整轮去重 + 短桩渲染，以及 C1：命中块带 struct_group_id 时
 * 按组取兄弟块（而非机械前后各一段），无组时维持老行为。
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
  STRUCT_GROUP_CONTEXT_MAX_CHARS,
  TOTAL_DELIVERY_BUDGET_CHARS,
} from '../research/tools/deliveryContext';
import { bookRef, type NormalizedSearchResult } from '../protocol';

function makeBookResult(opts: {
  resultRef: string;
  bookId: string;
  bookTitle: string;
  chunkId: string;
  chapterTitle?: string;
  /** RAG 邻接扩展：'structural_neighbor' 表示该候选本身就是某个锚点晋升出来的邻接块 */
  origin?: 'search_anchor' | 'structural_neighbor';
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
      ...(opts.origin ? { origin: opts.origin } : {}),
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
      // C1：自身行查询新增 struct_group_id 列，'chapter_chunk_id, seq FROM' 不再是唯一匹配子串；
      // 改用只有自身行查询才有的 'WHERE id = ?' 定位（邻接/结构组查询都是 WHERE chapter_chunk_id = ?）。
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 1 }];
      }
      // C2：邻接查询新增 id 列（跨命中去重按 id 判定），mock 行须带唯一 id
      return [{ id: 'p0', text: '前一段内容', seq: 0 }, { id: 'p2', text: '后一段内容', seq: 2 }];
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
      // C1：自身行查询新增 struct_group_id 列，'chapter_chunk_id, seq FROM' 不再是唯一匹配子串；
      // 改用只有自身行查询才有的 'WHERE id = ?' 定位（邻接/结构组查询都是 WHERE chapter_chunk_id = ?）。
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 5 }];
      }
      return [{ id: 'p4', text: overLong, seq: 4 }, { id: 'p6', text: '后段', seq: 6 }];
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

describe('buildBookDeliveryContext：C1 结构组扩展', () => {
  it('命中块带 struct_group_id → 取同组全部兄弟块（排除自身，按 seq 升序），而非机械前后各一段', async () => {
    contentRawMock.getContentRawText.mockResolvedValue(''); // 按长书处理
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 3, struct_group_id: 'cc1_g0' }];
      }
      // 组扩展查询：同 chapter_chunk_id + 同 struct_group_id，排除自身
      expect(sql).toContain('struct_group_id = ?');
      expect(sql).toContain('id != ?');
      return [{ id: 'g1', text: '条目一' }, { id: 'g3', text: '条目三' }];
    });

    const results = [
      makeBookResult({ resultRef: 'r1', bookId: 'bookGroup', bookTitle: '清单书', chunkId: 'c3' }),
    ];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    expect(contextText).toContain('条目一');
    expect(contextText).toContain('条目三');
  });

  it('结构组扩展文本按 STRUCT_GROUP_CONTEXT_MAX_CHARS（4000）截断，而非老的 2000 上限', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('');
    const overAdjacentButUnderGroup = 'z'.repeat(ADJACENT_CONTEXT_MAX_CHARS + 500);
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 1, struct_group_id: 'cc1_g0' }];
      }
      return [{ id: 'g-long', text: overAdjacentButUnderGroup }];
    });

    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookGroup2', bookTitle: '长清单书', chunkId: 'c1' })];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    // 超过老的 2000 上限也完整保留（未被老截断逻辑砍掉）
    expect(contextText!.length).toBeGreaterThan(ADJACENT_CONTEXT_MAX_CHARS);

    const bodyMatch = contextText!.match(/【邻接上下文[^】]*】\n([\s\S]*)/);
    expect(bodyMatch).toBeTruthy();
    expect(bodyMatch![1].length).toBeLessThanOrEqual(STRUCT_GROUP_CONTEXT_MAX_CHARS);
  });

  it('无 struct_group_id（老数据/未被结构切分）：维持老行为，取前后各一段', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('');
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 2, struct_group_id: null }];
      }
      expect(sql).not.toContain('struct_group_id = ?');
      return [{ id: 'p1', text: '前段', seq: 1 }, { id: 'p3', text: '后段', seq: 3 }];
    });

    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookNoGroup', bookTitle: '普通书', chunkId: 'c2' })];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toContain('前段');
    expect(contextText).toContain('后段');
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

describe('buildBookDeliveryContext：C2 跨命中去重 + 全局预算', () => {
  it('同一邻块被两个命中共享 → 只出现一次', async () => {
    contentRawMock.getContentRawText.mockResolvedValue(''); // 按长书处理
    dbMock.select.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('WHERE id = ?')) {
        const chunkId = params[0];
        if (chunkId === 'cA') return [{ chapter_chunk_id: 'cc1', seq: 5, struct_group_id: null }];
        if (chunkId === 'cB') return [{ chapter_chunk_id: 'cc1', seq: 7, struct_group_id: null }];
        return [];
      }
      // 邻接查询：WHERE chapter_chunk_id = ? AND seq IN (?, ?)
      const [, seqLo, seqHi] = params as [string, number, number];
      if (seqLo === 4 && seqHi === 6) {
        return [{ id: 'p4', text: '四段', seq: 4 }, { id: 'p6', text: '共享六段', seq: 6 }];
      }
      if (seqLo === 6 && seqHi === 8) {
        return [{ id: 'p6', text: '共享六段', seq: 6 }, { id: 'p8', text: '八段', seq: 8 }];
      }
      return [];
    });

    // cA（seq5）的后邻是 p6，cB（seq7）的前邻也是 p6——同一个中间块被两个命中共享
    const results = [
      makeBookResult({ resultRef: 'r1', bookId: 'bookShared', bookTitle: '共享书', chunkId: 'cA' }),
      makeBookResult({ resultRef: 'r2', bookId: 'bookShared', bookTitle: '共享书', chunkId: 'cB' }),
    ];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    const occurrences = (contextText!.match(/共享六段/g) ?? []).length;
    expect(occurrences).toBe(1);
    expect(contextText).toContain('四段');
    expect(contextText).toContain('八段');
  });

  it('6 个命中总量超预算 → 排名靠后的候选无邻接区块', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('');
    const blockText = (i: number) => `候选${i}正文` + 'x'.repeat(1900);
    dbMock.select.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('WHERE id = ?')) {
        const chunkId = params[0] as string;
        const idx = Number(chunkId.replace('c', ''));
        return [{ chapter_chunk_id: `cc${idx}`, seq: 1, struct_group_id: null }];
      }
      const chapterChunkId = params[0] as string;
      const idx = Number(chapterChunkId.replace('cc', ''));
      return [{ id: `p${idx}`, text: blockText(idx), seq: 0 }];
    });

    // 6 个不同书的命中，检索排名顺序 = results 数组顺序；每块 ~1900 字，4 块左右即耗尽 8000 预算
    const results = Array.from({ length: 6 }, (_, i) =>
      makeBookResult({ resultRef: `r${i}`, bookId: `book${i}`, bookTitle: `书${i}`, chunkId: `c${i}` }),
    );
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    // 排名靠前的候选（预算耗尽前）仍有邻接区块
    expect(contextText).toContain('候选0正文');
    // 排名最靠后的候选（预算耗尽后）没有邻接区块
    expect(contextText).not.toContain('候选5正文');
    // 总产出受预算节制，不会无限增长（允许最后一次追加把预算推过线，但不应远超）
    expect(contextText!.length).toBeLessThan(TOTAL_DELIVERY_BUDGET_CHARS + 2500);
  });

  it('加时判：单个结构组区块超出剩余额度 → 按剩余额度截断，总产出不越预算（B1-c）', async () => {
    contentRawMock.getContentRawText.mockResolvedValue(''); // 按长书处理
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 1, struct_group_id: 'g1' }];
      }
      // 结构组分支单候选上限 4000 > 预算 3500，旧的「加之前判」会让这一整块超出预算
      return [{ id: 'sib', text: '组内正文' + 'z'.repeat(STRUCT_GROUP_CONTEXT_MAX_CHARS) }];
    });

    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookLong', bookTitle: '长书', chunkId: 'cA' })];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toBeDefined();
    expect(contextText!.length).toBe(TOTAL_DELIVERY_BUDGET_CHARS);
  });

  it('短书全文入预算门：额度不足时不附全文，也不登记 deliveredAliasesByBook（B1-c）', async () => {
    contentRawMock.getContentRawText.mockImplementation(async (id: string) =>
      id === 'bookShort' ? '<p>' + '短书正文。'.repeat(100) + '</p>' : '',
    );
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 1, struct_group_id: 'g1' }];
      }
      return [{ id: 'sib', text: '先来的长书正文' + 'z'.repeat(STRUCT_GROUP_CONTEXT_MAX_CHARS) }];
    });

    // 排名靠前的长书结构组把预算吃到只剩零头，随后的短书命中不该再附全文
    const turnState = createTurnDeliveryState();
    const results = [
      makeBookResult({ resultRef: 'r1', bookId: 'bookLong', bookTitle: '长书', chunkId: 'cA' }),
      makeBookResult({ resultRef: 'r2', bookId: 'bookShort', bookTitle: '短书乙', chunkId: 'cB' }),
    ];
    const contextText = await buildBookDeliveryContext(results, new Map([['r2', 'src_2']]), turnState);

    expect(contextText).toContain('先来的长书正文');
    expect(contextText).not.toContain('短书正文');
    // 关键：没交付就不能登记，否则后续调用会渲染出指向「其实没给过全文」的短桩
    expect(turnState.deliveredAliasesByBook.has('bookShort')).toBe(false);
  });

  it('短书装不下整本：改标「正文节选」表头，且不登记全量别名（悬空短桩修复）', async () => {
    // 4000 字的短书（< SHORT_BOOK_CHAR_THRESHOLD），但只给 1200 字额度 → 必然截断
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '短书正文'.repeat(1000) + '</p>');
    const turnState = createTurnDeliveryState();
    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookShort', bookTitle: '短书甲', chunkId: 'cA' })];

    const contextText = await buildBookDeliveryContext(results, new Map([['r1', 'src_1']]), turnState, 1200);

    expect(contextText).toContain('正文节选');
    expect(contextText).not.toContain('全文，供组织答案时理解上下文');
    // 表头计入预算：连表头在内不越额度
    expect(contextText!.length).toBeLessThanOrEqual(1200);
    // 关键：截断交付不算「已全量返回」，不登记别名——否则后续调用会渲染悬空短桩
    expect(turnState.deliveredAliasesByBook.has('bookShort')).toBe(false);
  });

  it('短书整本装得下：仍标「全文」表头并登记别名，表头一并计入预算', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '短书正文'.repeat(50) + '</p>');
    const turnState = createTurnDeliveryState();
    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookShort', bookTitle: '短书甲', chunkId: 'cA' })];

    const contextText = await buildBookDeliveryContext(results, new Map([['r1', 'src_1']]), turnState);

    expect(contextText).toContain('全文，供组织答案时理解上下文');
    expect(contextText).not.toContain('正文节选');
    expect(turnState.deliveredAliasesByBook.get('bookShort')).toEqual(['src_1']);
  });

  it('budgetChars 收紧额度：调用方传入的更小额度生效（预算前移到装配时点）', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('');
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) return [{ chapter_chunk_id: 'cc1', seq: 1, struct_group_id: 'g1' }];
      return [{ id: 'sib', text: '组内正文' + 'z'.repeat(STRUCT_GROUP_CONTEXT_MAX_CHARS) }];
    });

    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookLong', bookTitle: '长书', chunkId: 'cA' })];
    const contextText = await buildBookDeliveryContext(results, new Map(), createTurnDeliveryState(), 900);

    expect(contextText!.length).toBe(900);
  });

  it('按预算截断走码点安全，绝不切开代理对（emoji 短书）', async () => {
    // 星形平面字符（每个占 2 个 UTF-16 码元）铺满，裸 slice 必然在某处切出孤立高位代理
    contentRawMock.getContentRawText.mockResolvedValue('<p>' + '\u{1F600}'.repeat(1000) + '</p>');
    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookEmoji', bookTitle: '绘本', chunkId: 'cA' })];

    // 额度取奇数，逼出「正好落在代理对中间」的截断点
    const contextText = await buildBookDeliveryContext(results, new Map(), createTurnDeliveryState(), 777);

    expect(contextText).toBeDefined();
    const lastUnit = contextText!.charCodeAt(contextText!.length - 1);
    expect(lastUnit >= 0xd800 && lastUnit <= 0xdbff).toBe(false);
    expect(contextText).not.toContain('�');
  });

  it('无 turnState 跨调用共享时，dedup/预算仍在单次调用内正确生效（既有行为不受影响）', async () => {
    contentRawMock.getContentRawText.mockResolvedValue('');
    dbMock.select.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('WHERE id = ?')) {
        return [{ chapter_chunk_id: 'cc1', seq: 2, struct_group_id: null }];
      }
      const [, seqLo, seqHi] = params as [string, number, number];
      if (seqLo === 1 && seqHi === 3) return [{ id: 'pm', text: '中间段', seq: 2 }];
      return [];
    });

    const results = [makeBookResult({ resultRef: 'r1', bookId: 'bookSingle', bookTitle: '单命中书', chunkId: 'cM' })];
    const contextText = await buildBookDeliveryContext(results);
    expect(contextText).toContain('中间段');
  });
});

describe('buildBookDeliveryContext：已晋升的结构邻接候选（RAG 可引用邻接扩展 P0/P1）', () => {
  /** 长书 + 前后各一段的常规邻接查询桩 */
  function stubAdjacent(rows: Array<{ id: string; text: string; seq: number }>) {
    contentRawMock.getContentRawText.mockResolvedValue('');
    dbMock.select.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE id = ?')) return [{ chapter_chunk_id: 'cc1', seq: 5, struct_group_id: null }];
      return rows;
    });
  }

  it('邻接块已晋升为正式候选 → 不再作为 non-citable 邻接正文重复输出（且与候选顺序无关）', async () => {
    stubAdjacent([{ id: 'p4', text: '未晋升的前一段', seq: 4 }, { id: 'p6', text: '已晋升的后一段', seq: 6 }]);

    // 候选顺序：锚点 c5 在前、它的邻接候选 p6 在后——旧的「边遍历边登记」在这个顺序下
    // 会先查 c5 的邻接、把 p6 正文当新内容拼进来，正是预置去重要消灭的顺序依赖。
    const results = [
      makeBookResult({ resultRef: 'r1', bookId: 'bookLong', bookTitle: '长书', chunkId: 'c5' }),
      makeBookResult({
        resultRef: 'r2', bookId: 'bookLong', bookTitle: '长书', chunkId: 'p6',
        origin: 'structural_neighbor',
      }),
    ];
    const contextText = await buildBookDeliveryContext(results);

    expect(contextText).toContain('未晋升的前一段'); // 未晋升的邻居仍走 contextText 兜底
    expect(contextText).not.toContain('已晋升的后一段');
  });

  it('structural_neighbor 候选自身不再触发邻接查询（不扩「邻居的邻居」）', async () => {
    stubAdjacent([{ id: 'p4', text: '邻居的邻居', seq: 4 }]);

    const results = [makeBookResult({
      resultRef: 'r1', bookId: 'bookLong', bookTitle: '长书', chunkId: 'n1',
      origin: 'structural_neighbor',
    })];
    const contextText = await buildBookDeliveryContext(results);

    expect(contextText).toBeUndefined();
    expect(dbMock.select).not.toHaveBeenCalled();
  });
});
