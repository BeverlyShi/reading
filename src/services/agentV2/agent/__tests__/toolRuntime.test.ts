/**
 * toolRuntime.test.ts — agent 工具层：政策过滤 / 证据登记 / 文案型失败（硬切阶段 1）
 *
 * 全部依赖走桩（searchBooks / webSearch / readWebpage / 登记簿写入），不碰 DB、不读 .env：
 * 这一层的正确性只关乎「执行 → 登记 → 说清楚」，登记簿自身的别名分配另有单测覆盖。
 */
import { describe, it, expect, vi } from 'vitest';

import { createAgentGuards } from '../guards';
import { agentToolNames, buildAgentTools } from '../tools';
import { createToolRuntime, matchBooks, type ToolRuntimeDeps, type ToolRuntimeInput } from '../toolRuntime';
import type { NormalizedSearchResult, SearchCandidateRecord } from '../../protocol';
import type { WebSearchResult } from '../../../webSearchService';
import type { ChatImportOutcome } from '../../../chatImportService';

function toolNames(tools: object[]): string[] {
  return tools.map(t => (t as { function: { name: string } }).function.name);
}

function bookParams(tools: object[]): Record<string, unknown> {
  const book = tools.find(t => (t as { function: { name: string } }).function.name === 'search_book');
  return (book as { function: { parameters: { properties: Record<string, unknown> } } })
    .function.parameters.properties;
}

function bookHit(over: Partial<NormalizedSearchResult> = {}): NormalizedSearchResult {
  return {
    resultRef: 'book:b1#c1',
    actionId: 'a1',
    questionId: 'agent',
    source: 'book',
    title: '《活着》 · 第三章',
    snippet: '福贵把牛牵回了家。',
    citable: true,
    book: {
      bookRef: 'book:b1',
      bookTitle: '活着',
      chapterTitle: '第三章',
      chunkId: 'c1',
      text: '福贵把牛牵回了家。整段原文。',
      cfiStart: '/6/4!/4/2',
      cfiEnd: '/6/4!/4/8',
      contextNote: '本段讲福贵买牛',
      origin: 'search_anchor',
    },
    ...over,
  };
}

function webHit(over: Partial<WebSearchResult> = {}): WebSearchResult {
  return {
    title: '特斯拉收盘价',
    url: 'https://example.com/tsla',
    snippet: '特斯拉周五收于 300 美元。',
    siteName: 'Example News',
    publishedAt: '2026-08-08',
    provider: 'tavily',
    ...over,
  };
}

interface Harness {
  runtime: ReturnType<typeof createToolRuntime>;
  deps: ToolRuntimeDeps;
  attempts: Parameters<ToolRuntimeDeps['insertAttempt']>[0][];
  registered: Parameters<ToolRuntimeDeps['registerCandidate']>[0][];
}

function makeHarness(over: {
  input?: Partial<ToolRuntimeInput>;
  deps?: Partial<ToolRuntimeDeps>;
} = {}): Harness {
  const attempts: Parameters<ToolRuntimeDeps['insertAttempt']>[0][] = [];
  const registered: Parameters<ToolRuntimeDeps['registerCandidate']>[0][] = [];
  // 登记簿的别名分配语义：按会话内 MAX(alias_ordinal)+1，同 candidateRef 重放回原别名
  const byRef = new Map<string, SearchCandidateRecord>();
  const deps: ToolRuntimeDeps = {
    searchBooks: vi.fn(async () => [] as NormalizedSearchResult[]),
    webSearch: vi.fn(async () => ({ results: [] as WebSearchResult[], isWeakHit: false, unavailable: false })),
    readWebpage: vi.fn(async () => null),
    insertAttempt: vi.fn(async record => {
      attempts.push(record);
      return true;
    }),
    registerCandidate: vi.fn(async record => {
      registered.push(record);
      const existing = byRef.get(record.candidateRef);
      if (existing) return existing;
      const created: SearchCandidateRecord = { ...record, aliasOrdinal: byRef.size + 1 };
      byRef.set(record.candidateRef, created);
      return created;
    }),
    // 升级语义同库里：只换 snippet/sourceFacts/origin，alias 与 actionId 不动；无此候选返回 null
    upgradeCandidateSnapshot: vi.fn(async (_sessionId, candidateRef, snapshot) => {
      const existing = byRef.get(candidateRef);
      if (!existing) return null;
      const upgraded: SearchCandidateRecord = { ...existing, ...snapshot };
      byRef.set(candidateRef, upgraded);
      return upgraded;
    }),
    ...over.deps,
  };
  const input: ToolRuntimeInput = {
    researchSessionId: 'rs-1',
    currentTurnIndex: () => 0,
    searchableBookIds: ['b1'],
    bookTitles: new Map([['b1', '活着']]),
    policy: { webAllowed: true, multiBook: true, importAllowed: true, outlineAllowed: false, extractionTurn: false },
    // 导入来源白名单。这一组用例关心的是「结局怎么翻成给模型看的话」，白名单本身有独立的
    // describe，所以默认放行这些 fixture 用到的来源
    importGrant: {
      filePaths: ['u1', 'u2', 'u3', '/x/系统架构设计.pdf', '/tmp/a.pdf'],
      urls: ['https://x.com/a', 'https://a.com/x', 'https://a.com/'],
    },
    ...over.input,
  };
  return { runtime: createToolRuntime(input, deps), deps, attempts, registered };
}

describe('buildAgentTools 政策过滤', () => {
  it('webAllowed=false 时只留 search_book（会话回查与导入不受来源政策管辖）', () => {
    expect(toolNames(buildAgentTools({ webAllowed: false, multiBook: true, importAllowed: true, outlineAllowed: false })))
      .toEqual(['search_book', 'find_books', 'read_conversation', 'import_to_bookshelf']);
  });

  it('webAllowed=true 时联网两件齐全', () => {
    expect(toolNames(buildAgentTools({ webAllowed: true, multiBook: false, importAllowed: true, outlineAllowed: false })))
      .toEqual(['search_book', 'find_books', 'search_web', 'fetch_url', 'read_conversation', 'import_to_bookshelf']);
  });

  it('单书场景 search_book 不暴露 bookId 参数', () => {
    expect(Object.keys(bookParams(buildAgentTools(
      { webAllowed: true, multiBook: false, importAllowed: true, outlineAllowed: false },
    )))).toEqual(['query']);
  });

  it('多书场景 search_book 暴露 bookId 参数', () => {
    expect(Object.keys(bookParams(buildAgentTools(
      { webAllowed: true, multiBook: true, importAllowed: true, outlineAllowed: false },
    )))).toEqual(['query', 'bookId']);
  });

  it('agentToolNames 与 buildAgentTools 判据一致（兜底文案照它生成，不能漂移）', () => {
    for (const webAllowed of [true, false]) {
      for (const readEvidence of [true, false]) {
        // importAllowed 也是下发判据的一维：两处判据一旦分叉，兜底文案就会报一件本轮
        // 没下发的工具（或漏报一件在下发的），模型据此空调一轮
        for (const importAllowed of [true, false]) {
          // outlineAllowed 同理：大纲两件工具的下发判据也必须两处一致
          for (const outlineAllowed of [true, false]) {
            const policy = { webAllowed, multiBook: true, importAllowed, outlineAllowed };
            expect(agentToolNames(policy, { readEvidence }))
              .toEqual(toolNames(buildAgentTools(policy, { readEvidence })));
          }
        }
      }
    }
  });
});

describe('search_book', () => {
  it('src_N 取登记簿分配的 alias_ordinal，book sourceFacts 带全定位事实', async () => {
    const h = makeHarness({
      deps: { searchBooks: vi.fn(async () => [bookHit(), bookHit({ resultRef: 'book:b1#c2' })]) },
    });
    const outcome = await h.runtime.executeTool('search_book', JSON.stringify({ query: '福贵的牛' }));

    expect(outcome.evidence.map(e => e.alias)).toEqual(['src_1', 'src_2']);
    expect(outcome.toolMessageContent).toContain('[src_1] 《《活着》 · 第三章》');
    expect(outcome.toolMessageContent).toContain('福贵把牛牵回了家。');

    const first = h.registered[0];
    expect(first.sourceType).toBe('book');
    expect(first.citable).toBe(true);
    expect(first.actionId).toBe(h.attempts[0].actionId);
    expect(first.sourceFacts).toMatchObject({
      bookRef: 'book:b1',
      bookTitle: '活着',
      chapterTitle: '第三章',
      cfiStart: '/6/4!/4/2',
      cfiEnd: '/6/4!/4/8',
      chunkId: 'c1',
      text: '福贵把牛牵回了家。整段原文。',
    });
    // contextNote 走独立列，不混进可引用来源事实
    expect(first.sourceFacts).not.toHaveProperty('contextNote');
    expect(first.contextNote).toBe('本段讲福贵买牛');
  });

  it('先 insertAttempt 再 registerCandidate，attempt 落 completed 且带目标范围', async () => {
    const h = makeHarness({ deps: { searchBooks: vi.fn(async () => [bookHit()]) } });
    await h.runtime.executeTool('search_book', JSON.stringify({ query: '福贵的牛' }));

    expect(h.attempts).toHaveLength(1);
    expect(h.attempts[0]).toMatchObject({
      researchSessionId: 'rs-1',
      turnIndex: 0,
      tool: 'search_books',
      query: '福贵的牛',
      targetRefs: ['book:b1'],
      status: 'completed',
    });
    const order = (h.deps.insertAttempt as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const registerOrder = (h.deps.registerCandidate as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(order).toBeLessThan(registerOrder);
  });

  it('bookId 收窄检索范围', async () => {
    const searchBooks = vi.fn<ToolRuntimeDeps['searchBooks']>(async () => [bookHit()]);
    const h = makeHarness({
      input: { searchableBookIds: ['b1', 'b2'], bookTitles: new Map([['b1', '活着'], ['b2', '许三观']]) },
      deps: { searchBooks },
    });
    await h.runtime.executeTool('search_book', JSON.stringify({ query: 'x', bookId: 'b2' }));

    expect(searchBooks.mock.calls[0][0].searchableBookIds).toEqual(['b2']);
    expect(h.attempts[0].targetRefs).toEqual(['book:b2']);
  });

  it('bookId 越界返回 scope_denied 文案且不执行检索', async () => {
    const searchBooks = vi.fn(async () => [bookHit()]);
    const h = makeHarness({ deps: { searchBooks } });
    const outcome = await h.runtime.executeTool('search_book', JSON.stringify({ query: 'x', bookId: 'b9' }));

    expect(outcome.evidence).toEqual([]);
    expect(outcome.toolMessageContent).toContain('scope_denied');
    expect(outcome.toolMessageContent).toContain('bookId「b9」不在本轮检索范围内');
    expect(outcome.toolMessageContent).toContain('b1（活着）');
    expect(searchBooks).not.toHaveBeenCalled();
    expect(h.attempts).toHaveLength(0);
  });

  // 检索沙箱（方案 §4.3）：searchableBookIds 就是本轮 RetrievalGrant.allowedBookIds，
  // 白名单校验即沙箱强制——prompt 拦不住幻觉，这一层拦得住。
  it('沙箱外的书被拒，回执带得出本轮可搜的范围，模型能据此换一本', async () => {
    const searchBooks = vi.fn<ToolRuntimeDeps['searchBooks']>(async () => [bookHit()]);
    const h = makeHarness({
      input: {
        searchableBookIds: ['a1', 'a2'],
        bookTitles: new Map([['a1', '主题A的书一'], ['a2', '主题A的书二'], ['c1', '主题C的书']]),
      },
      deps: { searchBooks },
    });

    const denied = await h.runtime.executeTool('search_book', JSON.stringify({ query: 'x', bookId: 'c1' }));
    expect(denied.toolMessageContent).toContain('scope_denied');
    expect(denied.toolMessageContent).toContain('a1（主题A的书一）');
    expect(denied.toolMessageContent).toContain('a2（主题A的书二）');
    expect(searchBooks).not.toHaveBeenCalled();

    // 换一本沙箱内的书就放行
    await h.runtime.executeTool('search_book', JSON.stringify({ query: 'x', bookId: 'a2' }));
    expect(searchBooks.mock.calls[0][0].searchableBookIds).toEqual(['a2']);
  });

  it('不传 bookId 时检索集合就是沙箱，不是全书架', async () => {
    const searchBooks = vi.fn<ToolRuntimeDeps['searchBooks']>(async () => [bookHit()]);
    const h = makeHarness({
      input: { searchableBookIds: ['a1', 'a2'], bookTitles: new Map([['a1', '书一'], ['a2', '书二']]) },
      deps: { searchBooks },
    });
    await h.runtime.executeTool('search_book', JSON.stringify({ query: 'x' }));

    expect(searchBooks.mock.calls[0][0].searchableBookIds).toEqual(['a1', 'a2']);
    expect(h.attempts[0].targetRefs).toEqual(['book:a1', 'book:a2']);
  });

  it('缺 query / 无命中都返回文案，不登记证据', async () => {
    const h = makeHarness();
    const missing = await h.runtime.executeTool('search_book', '{}');
    expect(missing.toolMessageContent).toContain('缺少 query 参数');
    const empty = await h.runtime.executeTool('search_book', JSON.stringify({ query: '不存在' }));
    expect(empty.toolMessageContent).toContain('未检索到相关书内片段');
    expect(h.registered).toHaveLength(0);
  });
});

describe('search_web', () => {
  it('web sourceFacts 带 url/title/publisher/publishedAt/fetchedAt/origin', async () => {
    const h = makeHarness({
      deps: { webSearch: vi.fn(async () => ({ results: [webHit()], isWeakHit: false, unavailable: false })) },
    });
    const outcome = await h.runtime.executeTool('search_web', JSON.stringify({ query: 'tsla', topic: 'finance' }));

    expect(outcome.evidence[0].alias).toBe('src_1');
    expect(outcome.toolMessageContent).toContain('[src_1] 特斯拉收盘价（https://example.com/tsla） · 发布于 2026-08-08');
    const facts = h.registered[0].sourceFacts as Record<string, unknown>;
    expect(facts).toMatchObject({
      url: 'https://example.com/tsla',
      title: '特斯拉收盘价',
      publisher: 'Example News',
      publishedAt: '2026-08-08',
      origin: 'search',
    });
    expect(typeof facts.fetchedAt).toBe('string');
    expect(h.registered[0].origin).toBe('search');
    expect(h.attempts[0]).toMatchObject({ tool: 'search_web', query: 'tsla', status: 'completed' });
  });

  it('透传 topic/freshness，非法枚举当没传', async () => {
    const webSearch = vi.fn<ToolRuntimeDeps['webSearch']>(
      async () => ({ results: [webHit()], isWeakHit: false, unavailable: false }),
    );
    const h = makeHarness({ deps: { webSearch } });
    await h.runtime.executeTool('search_web', JSON.stringify({ query: 'q', topic: 'news', freshness: 'week' }));
    expect(webSearch.mock.calls[0][1]).toEqual({ topic: 'news', freshness: 'week' });

    await h.runtime.executeTool('search_web', JSON.stringify({ query: 'q2', topic: 'sports' }));
    expect(webSearch.mock.calls[1][1]).toEqual({});
  });

  it('无发布日期时明说无日期', async () => {
    const h = makeHarness({
      deps: {
        webSearch: vi.fn(async () => ({
          results: [webHit({ publishedAt: undefined })], isWeakHit: false, unavailable: false,
        })),
      },
    });
    const outcome = await h.runtime.executeTool('search_web', JSON.stringify({ query: 'q' }));
    expect(outcome.toolMessageContent).toContain('· 无发布日期');
  });

  it('unavailable 时如实告知且不登记', async () => {
    const h = makeHarness({
      deps: { webSearch: vi.fn(async () => ({ results: [], isWeakHit: true, unavailable: true })) },
    });
    const outcome = await h.runtime.executeTool('search_web', JSON.stringify({ query: 'q' }));
    expect(outcome.toolMessageContent).toContain('联网搜索不可用');
    expect(outcome.evidence).toEqual([]);
    expect(h.attempts).toHaveLength(0);
  });
});

describe('fetch_url', () => {
  it('登记全文并在截断时如实告知', async () => {
    const h = makeHarness({
      deps: {
        readWebpage: vi.fn(async () => ({ content: '页面正文。', title: '标题', truncated: true })),
      },
    });
    const outcome = await h.runtime.executeTool('fetch_url', JSON.stringify({ url: 'https://example.com/a' }));

    expect(outcome.evidence[0].alias).toBe('src_1');
    expect(outcome.toolMessageContent).toContain('页面过长，正文已截断');
    expect(outcome.toolMessageContent).toContain('页面正文。');
    expect(h.registered[0]).toMatchObject({ sourceType: 'web', citable: true, origin: 'read_page' });
    expect(h.registered[0].sourceFacts).toMatchObject({
      url: 'https://example.com/a', title: '标题', origin: 'read_page',
    });
    expect(h.attempts[0]).toMatchObject({ tool: 'read_page', query: 'https://example.com/a', status: 'completed' });
  });

  it('未截断时不带截断提示', async () => {
    const h = makeHarness({
      deps: { readWebpage: vi.fn(async () => ({ content: '短正文', truncated: false })) },
    });
    const outcome = await h.runtime.executeTool('fetch_url', JSON.stringify({ url: 'https://example.com/b' }));
    expect(outcome.toolMessageContent).not.toContain('已截断');
  });

  // P0：search_web 先登记了这个 URL（摘要），fetch_url 展开原文时若走幂等短路，全文会被丢掉
  it('展开已被搜索登记的 URL：alias 不变、快照升级成全文', async () => {
    const h = makeHarness({
      deps: {
        webSearch: vi.fn(async () => ({ results: [webHit()], isWeakHit: false, unavailable: false })),
        readWebpage: vi.fn(async () => ({
          content: '特斯拉周五收于 300 美元，全天成交额创年内新高，分析师普遍上调目标价。',
          title: '特斯拉收盘价',
          truncated: false,
        })),
      },
    });
    const searched = await h.runtime.executeTool('search_web', JSON.stringify({ query: 'tsla' }));
    expect(searched.evidence[0].alias).toBe('src_1');

    const fetched = await h.runtime.executeTool(
      'fetch_url',
      JSON.stringify({ url: 'https://example.com/tsla' }),
    );

    // 模型可能已经引用过 src_1，编号不能漂
    expect(fetched.evidence[0].alias).toBe('src_1');
    expect(fetched.evidence[0].snippet).toContain('分析师普遍上调目标价');
    expect(fetched.evidence[0].sourceFacts).toMatchObject({ origin: 'read_page' });
    // 回给模型的是全文，不是那条搜索摘要
    expect(fetched.toolMessageContent).toContain('分析师普遍上调目标价');

    // 旧摘要那条也一并换成全文：exitCheck 按别名取第一条当验真语料
    expect(h.runtime.evidenceList().map(e => e.snippet)).toEqual([
      fetched.evidence[0].snippet,
      fetched.evidence[0].snippet,
    ]);

    // 走的是升级而不是二次登记：候选只登记过一次
    const upgrade = h.deps.upgradeCandidateSnapshot as ReturnType<typeof vi.fn>;
    expect(upgrade.mock.calls[0][2]).toMatchObject({ origin: 'read_page' });
    expect(h.registered).toHaveLength(1);
    // 读页自己认领了一条 attempt（预算照扣），只是没有再分配新别名
    expect(h.attempts.map(a => a.tool)).toEqual(['search_web', 'read_page']);
  });

  it('抓取失败 / 空正文 / 缺 url 一律文案型结果', async () => {
    const h = makeHarness();
    const failed = await h.runtime.executeTool('fetch_url', JSON.stringify({ url: 'https://example.com/c' }));
    expect(failed.toolMessageContent).toContain('抓取失败');
    expect(failed.evidence).toEqual([]);

    const empty = makeHarness({
      deps: { readWebpage: vi.fn(async () => ({ content: '   ', truncated: false })) },
    });
    const emptyOutcome = await empty.runtime.executeTool('fetch_url', JSON.stringify({ url: 'https://example.com/d' }));
    expect(emptyOutcome.toolMessageContent).toContain('正文为空');

    const missing = await h.runtime.executeTool('fetch_url', '{}');
    expect(missing.toolMessageContent).toContain('缺少 url 参数');
    expect(h.attempts).toHaveLength(0);
  });
});

// P2：schema 裁剪只挡住「模型能看见什么」，挡不住模型幻觉硬报一个没下发的工具
describe('webAllowed=false 的执行拦截', () => {
  function bookOnlyHarness() {
    return makeHarness({
      input: { policy: { webAllowed: false, multiBook: false, importAllowed: true, outlineAllowed: false, extractionTurn: false } },
      deps: {
        webSearch: vi.fn(async () => ({ results: [webHit()], isWeakHit: false, unavailable: false })),
        readWebpage: vi.fn(async () => ({ content: '页面正文。', truncated: false })),
      },
    });
  }

  it('search_web 不发请求、不登记证据，回文案说明', async () => {
    const h = bookOnlyHarness();
    const outcome = await h.runtime.executeTool('search_web', JSON.stringify({ query: 'q' }));

    expect(outcome.toolMessageContent).toContain('本次会话仅限书内资料');
    expect(outcome.evidence).toEqual([]);
    expect(h.deps.webSearch).not.toHaveBeenCalled();
    expect(h.attempts).toHaveLength(0);
    expect(h.registered).toHaveLength(0);
  });

  it('fetch_url 同样被拦在执行之前', async () => {
    const h = bookOnlyHarness();
    const outcome = await h.runtime.executeTool('fetch_url', JSON.stringify({ url: 'https://example.com/a' }));

    expect(outcome.toolMessageContent).toContain('联网工具不可用');
    expect(h.deps.readWebpage).not.toHaveBeenCalled();
    expect(h.registered).toHaveLength(0);
  });

  it('书内检索不受影响', async () => {
    const h = makeHarness({
      input: { policy: { webAllowed: false, multiBook: false, importAllowed: true, outlineAllowed: false, extractionTurn: false } },
      deps: { searchBooks: vi.fn(async () => [bookHit()]) },
    });
    const outcome = await h.runtime.executeTool('search_book', JSON.stringify({ query: '福贵' }));
    expect(outcome.evidence[0].alias).toBe('src_1');
  });
});

describe('协议错误与证据表', () => {
  it('非法 JSON / 非对象参数 / 未知工具都返回纠错文案，不抛错', async () => {
    const h = makeHarness();
    const badJson = await h.runtime.executeTool('search_book', '{query:');
    expect(badJson.toolMessageContent).toContain('不是合法 JSON');

    const notObject = await h.runtime.executeTool('search_book', '"query"');
    expect(notObject.toolMessageContent).toContain('必须是 JSON 对象');

    const unknown = await h.runtime.executeTool('search_novel', '{}');
    expect(unknown.toolMessageContent).toContain('未知工具「search_novel」');
    expect(h.attempts).toHaveLength(0);
  });

  /**
   * 兜底文案写死「只能调用 search_book / search_web / fetch_url」时，压缩之后模型把
   * read_evidence 的名字写歪一点（readEvidence 之类）就会读到「这三件才是全部合法工具」，
   * 于是判定回读不可用、转头重新检索一遍。
   */
  it('未知工具的兜底文案报的是本轮真实可用的工具', async () => {
    const withReadback = makeHarness({ deps: { loadToolTrace: vi.fn(async () => null) } });
    const listed = (await withReadback.runtime.executeTool('readEvidence', '{}')).toolMessageContent;
    expect(listed).toContain('read_evidence');
    expect(listed).toContain('search_web');

    // 没有回读依赖（Lab 观测壳 / 无缓存装配）时不许把 read_evidence 说成可用
    const noReadback = makeHarness();
    expect((await noReadback.runtime.executeTool('readEvidence', '{}')).toolMessageContent)
      .not.toContain('read_evidence');

    // 政策关掉联网时联网工具也不该出现在清单里
    const bookOnly = makeHarness({ input: { policy: { webAllowed: false, multiBook: true, importAllowed: true, outlineAllowed: false, extractionTurn: false } } });
    const bookOnlyText = (await bookOnly.runtime.executeTool('search_novel', '{}')).toolMessageContent;
    expect(bookOnlyText).toContain('search_book');
    expect(bookOnlyText).not.toContain('search_web');
  });

  /**
   * 生产装配里回读依赖恒注入，而 read_evidence 只在本轮压过之后才下发：光看 loadToolTrace
   * 会在压缩发生前把它报成可用，模型照着抄一次就白丢一轮。接线层给的 readEvidenceListed
   * 才是真值。
   */
  it('注入 readEvidenceListed 时兜底文案跟着实际下发走', async () => {
    let compacted = false;
    const h = makeHarness({
      deps: { loadToolTrace: vi.fn(async () => null), readEvidenceListed: () => compacted },
    });

    expect((await h.runtime.executeTool('readEvidence', '{}')).toolMessageContent)
      .not.toContain('read_evidence');

    compacted = true;
    expect((await h.runtime.executeTool('readEvidence', '{}')).toolMessageContent)
      .toContain('read_evidence');
  });

  it('evidenceList 按登记顺序累计，同一材料复搜复用原别名', async () => {
    const h = makeHarness({
      deps: {
        searchBooks: vi.fn(async () => [bookHit()]),
        webSearch: vi.fn(async () => ({ results: [webHit()], isWeakHit: false, unavailable: false })),
      },
    });
    await h.runtime.executeTool('search_book', JSON.stringify({ query: 'q1' }));
    await h.runtime.executeTool('search_web', JSON.stringify({ query: 'q2' }));
    const again = await h.runtime.executeTool('search_book', JSON.stringify({ query: 'q3' }));

    expect(again.evidence[0].alias).toBe('src_1');
    expect(h.runtime.evidenceList().map(e => e.alias)).toEqual(['src_1', 'src_2', 'src_1']);
  });
});

/**
 * read_evidence（上下文架构 阶段 5，方案 §4.5）：把被压成回执的旧结果取回原文。
 * 它不是新检索，只是把自己刚拿到的东西再看一眼，所以既不登记证据也不占检索预算。
 */
describe('read_evidence 回读', () => {
  it('命中缓存时返回原文，且不新登记证据', async () => {
    const loadToolTrace = vi.fn(async () => ({ toolName: 'search_book', result: '[src_1] 福贵把牛牵回了家。' }));
    const h = makeHarness({ deps: { loadToolTrace } });
    const outcome = await h.runtime.executeTool('read_evidence', JSON.stringify({ toolCallId: 'tc_1' }));

    // 回读带上本次研究会话：缓存按 toolCallId 存，跨会话串线全靠这个参数拦
    expect(loadToolTrace).toHaveBeenCalledWith('tc_1', 'rs-1');
    expect(outcome.toolMessageContent).toContain('[src_1] 福贵把牛牵回了家。');
    expect(outcome.toolMessageContent).toContain('tc_1');
    expect(outcome.evidence).toEqual([]);
    expect(h.attempts).toHaveLength(0);
    expect(h.runtime.evidenceList()).toEqual([]);
  });

  it('未命中 / 缺参 / 没有缓存依赖时返回明确说明而不抛错', async () => {
    const missing = makeHarness({ deps: { loadToolTrace: vi.fn(async () => null) } });
    const expired = await missing.runtime.executeTool('read_evidence', JSON.stringify({ toolCallId: 'tc_9' }));
    expect(expired.toolMessageContent).toContain('evidence_unavailable');
    expect(expired.toolMessageContent).toContain('tc_9');

    const noArg = await missing.runtime.executeTool('read_evidence', '{}');
    expect(noArg.toolMessageContent).toContain('evidence_unavailable');

    const noDep = makeHarness();
    const unavailable = await noDep.runtime.executeTool('read_evidence', JSON.stringify({ toolCallId: 'tc_1' }));
    expect(unavailable.toolMessageContent).toContain('evidence_unavailable');
  });

  it('不消耗检索预算：登记一次回读后 searchCalls / pageReads 都不动', () => {
    const guards = createAgentGuards({ maxRounds: 8, maxSearchCalls: 12, maxPageReads: 6, tokenHardCap: 1000 });
    guards.recordCall('read_evidence', JSON.stringify({ toolCallId: 'tc_1' }), []);
    expect(guards.snapshot()).toMatchObject({ searchCalls: 0, pageReads: 0 });

    guards.recordCall('search_book', JSON.stringify({ query: 'q' }), ['src_1']);
    expect(guards.snapshot().searchCalls).toBe(1);
  });
});

/**
 * read_conversation：回查本会话更早的对话。近期窗口只有寥寥几轮，「我这次问过哪些问题」
 * 这类元问题光靠窗口答不了；同 read_evidence 的定位——读自己的记录，不登记证据、不占预算。
 */
describe('read_conversation 历史回查', () => {
  function turn(id: string, role: 'user' | 'assistant', content: string) {
    return { messageId: id, role, content, createdAt: '2026-08-14T00:00:00.000Z' };
  }

  it('倒序列出消息，带 id/role/created_at，并按会话 id 查库', async () => {
    const loadConversationPage = vi.fn(async () => ({
      turns: [turn('m3', 'assistant', '回答二'), turn('m2', 'user', '问题二')],
      hasMore: false,
    }));
    const h = makeHarness({
      input: { conversationId: 'conv-1' },
      deps: { loadConversationPage },
    });
    const outcome = await h.runtime.executeTool('read_conversation', '{}');

    expect(loadConversationPage).toHaveBeenCalledWith('conv-1', { limit: 20 });
    expect(outcome.toolMessageContent).toContain('id=m3');
    expect(outcome.toolMessageContent).toContain('role=user');
    expect(outcome.toolMessageContent).toContain('created_at=2026-08-14T00:00:00.000Z');
    expect(outcome.toolMessageContent.indexOf('m3')).toBeLessThan(outcome.toolMessageContent.indexOf('m2'));
    expect(outcome.toolMessageContent).toContain('has_more: false');
    // 不是检索：既不登记证据也不认领 attempt
    expect(outcome.evidence).toEqual([]);
    expect(h.attempts).toHaveLength(0);
    expect(h.runtime.evidenceList()).toEqual([]);
  });

  it('还有更早消息时给出 has_more 与下一页游标', async () => {
    const h = makeHarness({
      input: { conversationId: 'conv-1' },
      deps: {
        loadConversationPage: vi.fn(async () => ({
          turns: [turn('m9', 'user', '问题九')],
          hasMore: true,
          nextCursor: 'm9',
        })),
      },
    });
    const outcome = await h.runtime.executeTool('read_conversation', '{}');
    expect(outcome.toolMessageContent).toContain('has_more: true');
    expect(outcome.toolMessageContent).toContain('before=m9');
  });

  it('before 透传，limit 越界夹回上限 50、缺省 20', async () => {
    const loadConversationPage = vi.fn(async () => ({ turns: [turn('m1', 'user', 'x')], hasMore: false }));
    const h = makeHarness({ input: { conversationId: 'conv-1' }, deps: { loadConversationPage } });

    await h.runtime.executeTool('read_conversation', JSON.stringify({ before: 'm5', limit: 500 }));
    expect(loadConversationPage).toHaveBeenLastCalledWith('conv-1', { before: 'm5', limit: 50 });

    await h.runtime.executeTool('read_conversation', JSON.stringify({ limit: '不是数字' }));
    expect(loadConversationPage).toHaveBeenLastCalledWith('conv-1', { limit: 20 });
  });

  it('超长正文截断并明说，避免一次翻页把整段历史灌回上下文', async () => {
    const long = '很长的回答内容。'.repeat(200);
    const h = makeHarness({
      input: { conversationId: 'conv-1' },
      deps: {
        loadConversationPage: vi.fn(async () => ({
          turns: [turn('m1', 'assistant', long)],
          hasMore: false,
        })),
      },
    });
    const outcome = await h.runtime.executeTool('read_conversation', '{}');
    expect(outcome.toolMessageContent).toContain('（已截断）');
    expect(outcome.toolMessageContent.length).toBeLessThan(long.length);
  });

  it('空结果 / 没有会话 id 时返回明确说明而不抛错', async () => {
    const empty = makeHarness({
      input: { conversationId: 'conv-1' },
      deps: { loadConversationPage: vi.fn(async () => ({ turns: [], hasMore: false })) },
    });
    const noEarlier = await empty.runtime.executeTool(
      'read_conversation',
      JSON.stringify({ before: 'm-x' }),
    );
    expect(noEarlier.toolMessageContent).toContain('m-x');

    const noConversation = makeHarness({
      deps: { loadConversationPage: vi.fn(async () => ({ turns: [], hasMore: false })) },
    });
    const unavailable = await noConversation.runtime.executeTool('read_conversation', '{}');
    expect(unavailable.toolMessageContent).toContain('conversation_unavailable');
  });

  it('不消耗检索预算', () => {
    const guards = createAgentGuards({ maxRounds: 8, maxSearchCalls: 12, maxPageReads: 6, tokenHardCap: 1000 });
    guards.recordCall('read_conversation', '{}', []);
    expect(guards.snapshot()).toMatchObject({ searchCalls: 0, pageReads: 0 });
  });
});

/**
 * find_books：书架清单进 prompt 时是截断过的，清单之外的书对模型完全隐形。这一组钉的是
 * 「查得到 + 拿得到真 id + 查空了知道该怎么办」，匹配规则本身另有纯函数用例。
 */
describe('find_books 查书架', () => {
  const library = [
    { bookId: 'b1', title: '活着', author: '余华' },
    { bookId: 'b2', title: '许三观卖血记', author: '余华' },
    { bookId: 'b3', title: '人类简史', author: '尤瓦尔·赫拉利' },
  ];

  it('命中时每行给出 bookId 与书名作者，模型据此就能调 search_book', async () => {
    const h = makeHarness({ input: { libraryIndex: library } });
    const outcome = await h.runtime.executeTool('find_books', JSON.stringify({ query: '余华' }));

    expect(outcome.toolMessageContent).toContain('共命中 2 本');
    expect(outcome.toolMessageContent).toContain('b1 | 《活着》（余华）');
    expect(outcome.toolMessageContent).toContain('b2 | 《许三观卖血记》（余华）');
    expect(outcome.toolMessageContent).not.toContain('人类简史');
    // 不是检索：既不登记证据也不认领 attempt
    expect(outcome.evidence).toEqual([]);
    expect(h.attempts).toHaveLength(0);
  });

  it('查空不报错，直说换个词重试；缺 query 也只是一句说明', async () => {
    const h = makeHarness({ input: { libraryIndex: library } });
    const miss = await h.runtime.executeTool('find_books', JSON.stringify({ query: '博尔赫斯' }));
    expect(miss.toolMessageContent).toContain('没有匹配的书');
    expect(miss.toolMessageContent).toContain('换书名关键词或更短的词重试');

    const noQuery = await h.runtime.executeTool('find_books', '{}');
    expect(noQuery.toolMessageContent).toContain('缺少 query 参数');
  });

  it('没有全量书目（未接线）时按查空处理，不抛错', async () => {
    const h = makeHarness();
    const outcome = await h.runtime.executeTool('find_books', JSON.stringify({ query: '活着' }));
    expect(outcome.toolMessageContent).toContain('没有匹配的书');
  });

  it('不消耗检索预算', () => {
    const guards = createAgentGuards({ maxRounds: 8, maxSearchCalls: 12, maxPageReads: 6, tokenHardCap: 1000 });
    guards.recordCall('find_books', JSON.stringify({ query: '余华' }), []);
    expect(guards.snapshot()).toMatchObject({ searchCalls: 0, pageReads: 0 });
  });

  // 查得到却搜不动是最坏的结局：模型会认定工具坏了转去编答案。沙箱由全量书目索引派生，
  // 展示清单之外那本书的 id 必须照样搜得动，回执里也要报得出它的书名
  it('展示清单之外的书：查到 id 直接 search_book 不吃 scope_denied', async () => {
    const h = makeHarness({
      input: {
        libraryIndex: library,
        searchableBookIds: library.map(book => book.bookId),
        bookTitles: new Map(library.map(book => [book.bookId, book.title])),
      },
      deps: { searchBooks: vi.fn(async () => [bookHit()]) },
    });
    const found = await h.runtime.executeTool('find_books', JSON.stringify({ query: '人类简史' }));
    expect(found.toolMessageContent).toContain('b3 | 《人类简史》');

    const searched = await h.runtime.executeTool(
      'search_book',
      JSON.stringify({ query: '农业革命', bookId: 'b3' }),
    );
    expect(searched.toolMessageContent).not.toContain('scope_denied');
    expect(h.deps.searchBooks).toHaveBeenCalledWith(
      expect.objectContaining({ searchableBookIds: ['b3'] }),
    );
  });
});

/**
 * matchBooks：模型多半把记得的整串抄进来（「余华 活着」），全词命中最准；一个词写错就整体
 * 落空，所以还要有降级——查书目查空是最难自救的失败，它只能凭空猜书名。
 */
describe('matchBooks 书目匹配', () => {
  const library = [
    { bookId: 'b1', title: '活着', author: '余华' },
    { bookId: 'b2', title: '许三观卖血记', author: '余华' },
    { bookId: 'b3', title: 'Sapiens: A Brief History', author: 'Harari' },
  ];

  it('多词按 AND 命中：书名 + 作者拼起来都包含才算', () => {
    expect(matchBooks('余华 活着', library).map(b => b.bookId)).toEqual(['b1']);
  });

  it('大小写不敏感', () => {
    expect(matchBooks('SAPIENS harari', library).map(b => b.bookId)).toEqual(['b3']);
  });

  it('AND 落空时降级为任一词命中，不让模型对着空结果猜书名', () => {
    expect(matchBooks('余华 人类简史', library).map(b => b.bookId)).toEqual(['b1', 'b2']);
  });

  it('最多 10 条，按原始顺序截断', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ bookId: `b${i}`, title: `投资笔记${i}` }));
    const hits = matchBooks('投资', many);
    expect(hits).toHaveLength(10);
    expect(hits[0].bookId).toBe('b0');
    expect(hits[9].bookId).toBe('b9');
  });

  it('零命中与空 query 都返回空列表', () => {
    expect(matchBooks('博尔赫斯', library)).toEqual([]);
    expect(matchBooks('   ', library)).toEqual([]);
  });
});

describe('import_to_bookshelf（对话内导入）', () => {
  const okOutcome: ChatImportOutcome = {
    source: 'https://x.com/a',
    status: 'imported',
    title: '注意力经济的终局',
    bookId: 'b9',
    format: 'article',
    topicName: '注意力与专注',
    topicIsNew: true,
  };

  it('把结构化结局翻成模型能照说的话，并带出书卡片', async () => {
    const importToBookshelf = vi.fn(async (): Promise<ChatImportOutcome[]> => [okOutcome]);
    const h = makeHarness({ deps: { importToBookshelf } });
    const outcome = await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ kind: 'url', value: 'https://x.com/a' }] }),
    );
    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/a' }]);
    expect(outcome.toolMessageContent).toContain('《注意力经济的终局》');
    expect(outcome.toolMessageContent).toContain('主题「注意力与专注」');
    expect(outcome.toolMessageContent).toContain('本次新建的主题');
    expect(outcome.importedBooks).toEqual([{
      bookId: 'b9',
      title: '注意力经济的终局',
      format: 'article',
      status: 'imported',
      topicName: '注意力与专注',
      topicIsNew: true,
    }]);
    // 导入不产证据，不该往登记簿里塞东西
    expect(outcome.evidence).toEqual([]);
    expect(h.registered).toHaveLength(0);
  });

  it('重复 / 转写中 / 失败各说各的话，失败还引导去书架手动导', async () => {
    const h = makeHarness({
      deps: {
        importToBookshelf: vi.fn(async (): Promise<ChatImportOutcome[]> => [
          { source: 'u1', status: 'duplicate', title: '深度工作', bookId: 'b1', topicName: '专注', importedAgo: '3 天前导入' },
          { source: 'u2', status: 'transcribing', title: '第 42 期', bookId: 'b2', format: 'transcript' },
          { source: 'u3', status: 'failed', title: 'zhihu.com', errorCode: 'ZHIHU_LOGIN_REQUIRED', reason: '该知乎回答需要登录才能查看，暂时无法导入' },
        ]),
      },
    });
    const outcome = await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ value: 'u1' }, { value: 'u2' }, { value: 'u3' }] }),
    );
    expect(outcome.toolMessageContent).toContain('已经在书架里了（3 天前导入，在主题「专注」下）');
    expect(outcome.toolMessageContent).toContain('正在转写中');
    expect(outcome.toolMessageContent).toContain('ZHIHU_LOGIN_REQUIRED');
    expect(outcome.toolMessageContent).toContain('书架的「导入内容」');
    // 失败的那条点不开，不出卡片；重复与转写中的出
    expect(outcome.importedBooks?.map(b => b.bookId)).toEqual(['b1', 'b2']);
  });

  it('转后台的条目明说没导完，且不出卡片', async () => {
    const h = makeHarness({
      deps: {
        importToBookshelf: vi.fn(async (): Promise<ChatImportOutcome[]> => [
          { source: 'f1', status: 'background', title: '系统架构设计' },
        ]),
      },
    });
    const outcome = await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ kind: 'file', value: '/x/系统架构设计.pdf' }] }),
    );
    expect(outcome.toolMessageContent).toContain('转入后台继续导入');
    expect(outcome.importedBooks).toBeUndefined();
  });

  it('kind 缺失时按 value 长相判，不为一个标签退回让模型重来', async () => {
    const importToBookshelf = vi.fn(async (): Promise<ChatImportOutcome[]> => []);
    const h = makeHarness({ deps: { importToBookshelf } });
    await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ value: 'https://a.com/x' }, { value: '/tmp/a.pdf', name: 'a.pdf' }] }),
    );
    expect(importToBookshelf).toHaveBeenCalledWith([
      { kind: 'url', value: 'https://a.com/x' },
      { kind: 'file', value: '/tmp/a.pdf', name: 'a.pdf' },
    ]);
  });

  it('sources 缺失 / 未接线导入能力时都是文案型拒绝，不抛错', async () => {
    const h = makeHarness({ deps: { importToBookshelf: vi.fn(async (): Promise<ChatImportOutcome[]> => []) } });
    const noSources = await h.runtime.executeTool('import_to_bookshelf', '{}');
    expect(noSources.toolMessageContent).toContain('缺少 sources 参数');

    const noDep = makeHarness();
    const unavailable = await noDep.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ kind: 'url', value: 'https://a.com' }] }),
    );
    expect(unavailable.toolMessageContent).toContain('import_unavailable');
  });

  it('不消耗检索 / 读页预算', () => {
    const guards = createAgentGuards({ maxRounds: 8, maxSearchCalls: 12, maxPageReads: 6, tokenHardCap: 1000 });
    guards.recordCall('import_to_bookshelf', '{}', []);
    expect(guards.snapshot()).toMatchObject({ searchCalls: 0, pageReads: 0 });
  });
});

describe('import_to_bookshelf 的来源沙箱（import_denied）', () => {
  const GRANT = { filePaths: ['/Users/x/深度工作.pdf'], urls: ['https://example.com/a'] };

  function gated(over: Partial<ToolRuntimeDeps> = {}) {
    const importToBookshelf = vi.fn(async (): Promise<ChatImportOutcome[]> => [
      { source: 's', status: 'imported', title: '深度工作', bookId: 'b1' },
    ]);
    const h = makeHarness({
      input: { importGrant: GRANT },
      deps: { importToBookshelf, ...over },
    });
    return { h, importToBookshelf };
  }

  it('模型编出来的文件路径直接拒掉，导入服务一次都不调', async () => {
    const { h, importToBookshelf } = gated();
    const outcome = await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ kind: 'file', value: '/Users/x/Documents/劳动合同.pdf' }] }),
    );
    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(outcome.toolMessageContent).toContain('import_denied');
    expect(outcome.importedBooks).toBeUndefined();
  });

  it('合法与非法混在一次调用里：合法的照导，非法的单列出来，不许说成导好了', async () => {
    const { h, importToBookshelf } = gated();
    const outcome = await h.runtime.executeTool('import_to_bookshelf', JSON.stringify({
      sources: [
        { kind: 'file', value: '/Users/x/深度工作.pdf' },
        { kind: 'file', value: '/Users/x/私密合同.pdf' },
      ],
    }));
    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'file', value: '/Users/x/深度工作.pdf' }]);
    expect(outcome.toolMessageContent).toContain('《深度工作》');
    expect(outcome.toolMessageContent).toContain('未通过校验、未执行导入');
    expect(outcome.toolMessageContent).toContain('私密合同.pdf');
  });

  it('本轮 search_web 搜到的地址允许导入——「搜到再导入」不能被自己的护栏封死', async () => {
    const { h, importToBookshelf } = gated({
      webSearch: vi.fn(async () => ({
        results: [{ url: 'https://news.site/report', title: '年度报告', snippet: '正文片段' }] as WebSearchResult[],
        isWeakHit: false,
        unavailable: false,
      })),
    });
    await h.runtime.executeTool('search_web', JSON.stringify({ query: '年度报告' }));
    await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ kind: 'url', value: 'https://news.site/report' }] }),
    );
    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://news.site/report' }]);
  });

  it('没搜过的地址仍然要拒：url 放宽一档，不是不设防', async () => {
    const { h, importToBookshelf } = gated();
    const outcome = await h.runtime.executeTool(
      'import_to_bookshelf',
      JSON.stringify({ sources: [{ kind: 'url', value: 'https://news.site/report' }] }),
    );
    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(outcome.toolMessageContent).toContain('import_denied');
  });

  it('单次条数超上限时拦在执行前，不截断后默默导前几条', async () => {
    const { h, importToBookshelf } = gated();
    const values = Array.from({ length: 11 }, (_, i) => `/Users/x/${i}.pdf`);
    const outcome = await h.runtime.executeTool('import_to_bookshelf', JSON.stringify({
      sources: values.map(value => ({ kind: 'file', value })),
    }));
    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(outcome.toolMessageContent).toContain('超过单次上限');
    expect(outcome.toolMessageContent).toContain('导入内容');
  });

  it('空沙箱下未知工具兜底文案不再报导入工具（它本轮没下发）', async () => {
    const h = makeHarness({ input: { importGrant: { filePaths: [], urls: [] }, policy: undefined } });
    const outcome = await h.runtime.executeTool('delete_book', '{}');
    expect(outcome.toolMessageContent).not.toContain('import_to_bookshelf');
  });
});
