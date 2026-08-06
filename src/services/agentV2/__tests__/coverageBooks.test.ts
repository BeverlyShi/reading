import { describe, expect, it, vi } from 'vitest';

const dbMock = vi.hoisted(() => ({
  select: vi.fn(async (_sql: string, _params: unknown[] = []) => [] as unknown[]),
}));
vi.mock('../../db', () => ({ getDb: async () => dbMock }));

import {
  COVERAGE_MAX_CHARS,
  matchTocChapter,
  resolveCoverageScope,
  searchCoverageBooks,
  skeletonInformative,
  type ChapterFirstParagraph,
} from '../research/tools/coverageBooks';
import { DIRECT_READ_MAX_CHARS } from '../../retrieval/constants';
import {
  AGENT_V2_SCHEMA_VERSION,
  bookRef,
  chapterRef,
  type TaskContract,
} from '../protocol';
import type { TocItem } from '@/types/book';

const toc: TocItem[] = [
  { id: 'cover', label: 'Cover', href: 'cover.xhtml', subitems: [] },
  { id: 'praise', label: 'Praise for the Book', href: 'praise.xhtml', subitems: [] },
  { id: 'intro', label: 'Introduction', href: 'intro.xhtml', subitems: [] },
  { id: '1', label: '1: Foundations', href: '1.xhtml', subitems: [] },
  { id: '2', label: '2: The Busy Brain', href: '2.xhtml', subitems: [] },
  { id: '3', label: '3: Busy Brain Cure—One Size Does Not Fit All', href: '3.xhtml', subitems: [] },
];

function contract(question: string): TaskContract {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: question,
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{ type: 'current_book', ref: bookRef('b1'), label: 'Busy Brain Cure' }],
    },
    sourceConstraint: { mode: 'book_only' },
    answerRequirements: [],
    evidenceGoal: 'coverage',
  };
}

describe('coverage bootstrap · TOC 精确章节解析', () => {
  it('英文书 + 中文“第三章”按 TOC 标签 3: 匹配，不受封面/Praise/Introduction 偏移', async () => {
    expect(matchTocChapter('请概述第三章', toc)?.href).toBe('3.xhtml');
    const resolved = await resolveCoverageScope(contract('请概述第三章'), {
      loadStructure: async () => ({
        bookId: 'b1',
        title: 'Busy Brain Cure',
        toc,
        chapters: [],
      }),
    });
    expect(resolved.resolvedScope).toMatchObject({
      status: 'resolved',
      targets: [{
        type: 'chapter',
        ref: chapterRef('b1', '3.xhtml'),
        label: '3: Busy Brain Cure—One Size Does Not Fit All',
      }],
    });
  });

  it('coverage 章节读取只读精确 href 对应 chapter_chunks，不跨章', async () => {
    const readChapter = vi.fn(async (_bookId: string, chapterId: string, _maxChars: number) => ({
      bookId: 'b1',
      chapterId,
      chapterTitle: chapterId,
      segments: [{
        paragraphId: `${chapterId}-p1`,
        seq: 0,
        text: `正文-${chapterId}`,
        cfiStart: `epubcfi(${chapterId})`,
        cfiEnd: null,
      }],
      truncated: false,
    }));
    const output = await searchCoverageBooks(
      { actionId: 'a1', targetRef: chapterRef('b1', '3.xhtml') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: 'Busy Brain Cure',
          toc,
          chapters: [
            { id: 'ch2', href: '2.xhtml', title: '2', charCount: 100, order: 2 },
            { id: 'ch3', href: 'OPS/3.xhtml#start', title: '3', charCount: 100, order: 3 },
          ],
        }),
        readChapter,
      },
    );
    expect(readChapter).toHaveBeenCalledTimes(1);
    expect(readChapter).toHaveBeenCalledWith('b1', 'ch3', expect.any(Number));
    expect(output.results.map(result => result.book?.chunkId)).toEqual(['ch3-p1']);
    expect(output.results[0].sourceCoverage).toEqual({
      sourceRef: chapterRef('b1', '3.xhtml'),
      coverage: 'complete',
      reason: 'chapter_fully_read',
    });
  });
});

describe('coverage bootstrap · 整本书三层确定性阶梯', () => {
  it('DIRECT_READ_MAX_CHARS ≤ COVERAGE_MAX_CHARS：短文档必落进第 1 层，不会被误判进骨架/降级', () => {
    expect(DIRECT_READ_MAX_CHARS).toBeLessThanOrEqual(COVERAGE_MAX_CHARS);
  });

  it('短书（总字数 ≤ DIRECT_READ_MAX_CHARS）仍完整读取全部章节，不生成骨架', async () => {
    const readChapter = vi.fn(async (_bookId: string, chapterId: string) => ({
      bookId: 'b1',
      chapterId,
      chapterTitle: chapterId,
      segments: [{
        paragraphId: `${chapterId}-p`,
        seq: 0,
        text: `正文-${chapterId}`,
        cfiStart: `epubcfi(${chapterId})`,
        cfiEnd: null,
      }],
      truncated: false,
    }));
    const output = await searchCoverageBooks(
      { actionId: 'a1', targetRef: bookRef('b1') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: '短文',
          toc: [
            { id: '1', label: '第一节', href: '1.xhtml', subitems: [] },
            { id: '2', label: '第二节', href: '2.xhtml', subitems: [] },
          ],
          chapters: [
            { id: '1', href: '1.xhtml', title: '第一节', charCount: 2_000, order: 0 },
            { id: '2', href: '2.xhtml', title: '第二节', charCount: 2_000, order: 1 },
          ],
        }),
        readChapter,
      },
    );
    expect(readChapter.mock.calls.map(call => call[1])).toEqual(['1', '2']);
    expect(output.results).toHaveLength(2);
    expect(output.results.every(result =>
      result.sourceCoverage?.coverage === 'complete'
      && result.sourceCoverage.reason === 'chapter_fully_read'
    )).toBe(true);
  });

  it('中等文档（DIRECT_READ_MAX_CHARS < 总字数 ≤ COVERAGE_MAX_CHARS）同样全章完整读，不落骨架', async () => {
    const readChapter = vi.fn(async (_bookId: string, chapterId: string) => ({
      bookId: 'b1',
      chapterId,
      chapterTitle: chapterId,
      segments: [{
        paragraphId: `${chapterId}-p`,
        seq: 0,
        text: `正文-${chapterId}`,
        cfiStart: `epubcfi(${chapterId})`,
        cfiEnd: null,
      }],
      truncated: false,
    }));
    expect(DIRECT_READ_MAX_CHARS).toBeLessThan(4 * 2_000);
    expect(4 * 2_000).toBeLessThanOrEqual(COVERAGE_MAX_CHARS);
    const output = await searchCoverageBooks(
      { actionId: 'a1', targetRef: bookRef('b1') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: '中篇',
          toc: Array.from({ length: 4 }, (_, i): TocItem => ({
            id: String(i + 1), label: `第${i + 1}节`, href: `${i + 1}.xhtml`, subitems: [],
          })),
          chapters: Array.from({ length: 4 }, (_, i) => ({
            id: String(i + 1), href: `${i + 1}.xhtml`, title: `第${i + 1}节`, charCount: 2_000, order: i,
          })),
        }),
        readChapter,
      },
    );
    expect(readChapter).toHaveBeenCalledTimes(4);
    expect(output.results.every(result => result.sourceCoverage?.coverage === 'complete')).toBe(true);
  });

  it('长书 + 目录信息量高 → 交出逐章骨架（含 Introduction 视作正文章节）', async () => {
    const structuredToc: TocItem[] = [
      { id: 'praise', label: 'Praise for the Book', href: 'praise.xhtml', subitems: [] },
      { id: 'intro', label: 'Introduction', href: 'intro.xhtml', subitems: [] },
      {
        id: 'part1', label: 'Part I: Understand', href: 'part1.xhtml', subitems: [
          { id: '1', label: '1: Foundations', href: '1.xhtml', subitems: [] },
          { id: '2', label: '2: The Busy Brain', href: '2.xhtml', subitems: [] },
        ],
      },
      {
        id: 'part2', label: 'Part II: Cure', href: 'part2.xhtml', subitems: [
          { id: '3', label: '3: One Size Does Not Fit All', href: '3.xhtml', subitems: [] },
          { id: '4', label: '4: Your Plan', href: '4.xhtml', subitems: [] },
        ],
      },
      { id: 'bib', label: 'Bibliography', href: 'bib.xhtml', subitems: [] },
    ];
    const chapterIds = ['praise', 'intro', '1', '2', '3', '4', 'bib'];
    const readChapter = vi.fn();
    const firstParagraphs: ChapterFirstParagraph[] = chapterIds.map((id, index) => ({
      chapterId: id,
      chapterTitle: id,
      chapterHref: `${id}.xhtml`,
      summaryOrder: index,
      firstParagraph: {
        id: `${id}-p`,
        text: `首段正文-${id}，足够长以验证截断行为不会把标题挤没`,
        // 第 4 章故意缺 CFI：验证 citable=false 分支
        cfiStart: id === '4' ? null : `epubcfi(${id})`,
        cfiEnd: null,
      },
    }));
    const loadChapterFirstParagraphs = vi.fn(async () => firstParagraphs);
    const output = await searchCoverageBooks(
      { actionId: 'a1', targetRef: bookRef('b1') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: 'Busy Brain Cure',
          toc: structuredToc,
          chapters: chapterIds.map((id, order) => ({
            id,
            href: `${id}.xhtml`,
            title: id === 'praise' ? 'Praise' : id === 'bib' ? 'Bibliography'
              : structuredToc.flatMap(item => [item, ...item.subitems]).find(item => item.id === id)?.label ?? id,
            charCount: 3_000,
            order,
          })),
        }),
        readChapter,
        loadChapterFirstParagraphs,
      },
    );
    // 非正文章节（Praise/Bibliography）被 NON_CONTENT_PATTERN 过滤，不进骨架候选
    expect(output.results).toHaveLength(5);
    expect(output.results.map(r => r.book?.chapterTitle)).toEqual([
      'Introduction', '1: Foundations', '2: The Busy Brain',
      '3: One Size Does Not Fit All', '4: Your Plan',
    ]);
    // 按 summary_order 有序；reason 用 skeleton_first_paragraph 与 resultsFromRead 的
    // structural_sample（真实正文截断读取）区分，systemForcedSubmit 只过滤前者
    expect(output.results.map(r => r.sourceCoverage)).toEqual(
      output.results.map(() => ({
        sourceRef: bookRef('b1'), coverage: 'partial', reason: 'skeleton_first_paragraph',
      })),
    );
    // citable = 首段有 CFI；第 4 章缺 CFI → citable:false
    expect(output.results.map(r => r.citable)).toEqual([true, true, true, true, false]);
    // snippet 只含章节标题，不再拼接首段截断（P0-1：骨架去噪）
    expect(output.results[0].snippet).toBe('Introduction');
    expect(output.results[4].snippet).toBe('4: Your Plan');
    expect(output.results.every(r => !r.snippet.includes('首段正文'))).toBe(true);
    // book.text（验真语料 + 随 Evidence 送到终端审查器的材料）前置章节头行，
    // 让审查器能看到章节标题、不只看到轶事开头的首段正文；标题原文直接用，不合成序号
    // （避免与标题自带编号，如"4: Your Plan"，打架导致审查器判 citation_mismatch）
    expect(output.results[0].book?.text).toBe(
      '【章节：Introduction】\n首段正文-intro，足够长以验证截断行为不会把标题挤没',
    );
    expect((output.results[4].book?.text ?? '').startsWith('【章节：4: Your Plan】\n')).toBe(true);
    // 未走章节完整读取路径
    expect(readChapter).not.toHaveBeenCalled();
    // contextText 含完整目录（含被过滤的 Praise/Bibliography）+ 概览回答形态指引
    expect(output.contextText).toContain('Praise for the Book');
    expect(output.contextText).toContain('Bibliography');
    expect(output.contextText).toContain('综合概括');
    expect(output.contextText).toContain('至多 1-2 轮并发检索（预算仅 4 次）');
    // 指引必须排在目录之前：enforceCallBudget 超预算时从头部截断固定长度，30 章规模的
    // 骨架候选常把预算压到地板值，指引若排在目录之后会被整体裁没（宁可牺牲目录尾部）。
    expect(output.contextText.indexOf('综合概括')).toBeLessThan(output.contextText.indexOf('目录：'));
  });

  it('长书 + 正文章节 > 30 → 骨架候选截断到前 30 章，contextText 目录仍完整', async () => {
    const total = 35;
    const chapterIds = Array.from({ length: total }, (_, i) => String(i + 1));
    const label = (n: number) => `第${n}章 相关主题详解`;
    const firstParagraphs: ChapterFirstParagraph[] = chapterIds.map((id, index) => ({
      chapterId: id,
      chapterTitle: label(index + 1),
      chapterHref: `${id}.xhtml`,
      summaryOrder: index,
      firstParagraph: {
        id: `${id}-p`,
        text: `首段正文-${id}`,
        cfiStart: `epubcfi(${id})`,
        cfiEnd: null,
      },
    }));
    const output = await searchCoverageBooks(
      { actionId: 'a1', targetRef: bookRef('b1') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: '长书',
          toc: chapterIds.map((id, i): TocItem => ({
            id, label: label(i + 1), href: `${id}.xhtml`, subitems: [],
          })),
          chapters: chapterIds.map((id, order) => ({
            id, href: `${id}.xhtml`, title: label(order + 1), charCount: 3_000, order,
          })),
        }),
        readChapter: vi.fn(),
        loadChapterFirstParagraphs: async () => firstParagraphs,
      },
    );
    expect(output.results).toHaveLength(30);
    expect(output.results[0].book?.chapterTitle).toBe(label(1));
    expect(output.results[29].book?.chapterTitle).toBe(label(30));
    // book.text 前置章节头行，直接用标题原文（该 fixture 的标题本身自带"第N章"前缀）
    expect(output.results[0].book?.text).toBe(`【章节：${label(1)}】\n首段正文-1`);
    // 第 31~35 章不在骨架结果里，但仍出现在完整目录中
    expect(output.contextText).toContain(label(35));
  });

  it('长书 + 未注入 loadChapterFirstParagraphs → 走默认实现，SQL 按 summary_order LIMIT，不无条件拉全书章节', async () => {
    dbMock.select.mockClear();
    dbMock.select.mockResolvedValueOnce([]); // 本用例只关心发出的 SQL/参数，不关心行内容
    // 章节数远超「骨架上限 + 余量」，用来验证 LIMIT 确实生效、不是无条件拉全书
    const total = 100;
    const chapterIds = Array.from({ length: total }, (_, i) => String(i + 1));
    const label = (n: number) => `第${n}章 相关主题详解`;
    await searchCoverageBooks(
      { actionId: 'a1', targetRef: bookRef('b1') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: '长书',
          toc: chapterIds.map((id, i): TocItem => ({
            id, label: label(i + 1), href: `${id}.xhtml`, subitems: [],
          })),
          chapters: chapterIds.map((id, order) => ({
            id, href: `${id}.xhtml`, title: label(order + 1), charCount: 3_000, order,
          })),
        }),
        readChapter: vi.fn(),
        // 不注入 loadChapterFirstParagraphs → 落到默认实现，真实走 getDb()（已 mock）
      },
    );
    expect(dbMock.select).toHaveBeenCalledTimes(1);
    const [sql, params] = dbMock.select.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('ORDER BY c.summary_order');
    expect(sql).toContain('LIMIT');
    expect(params[0]).toBe('b1');
    // 骨架只消费前 30 章 + 少量余量，LIMIT 必须远小于全书章节数（35），不能无条件拉全书
    expect(params[1] as number).toBeLessThan(total);
  });

  it('长书 + 目录信息量低（纯序数标题）→ 降级为现状引言/首章样本行为 + 降级提示', async () => {
    const numbered = Array.from({ length: 15 }, (_, index): TocItem => ({
      id: String(index + 1),
      label: `第${index + 1}章`,
      href: `${index + 1}.xhtml`,
      subitems: [],
    }));
    const flat = [
      { id: 'praise', label: 'Praise', href: 'praise.xhtml', subitems: [] },
      ...numbered,
      { id: 'bib', label: 'Bibliography', href: 'bib.xhtml', subitems: [] },
    ];
    const readChapter = vi.fn(async (_bookId: string, chapterId: string) => ({
      bookId: 'b1',
      chapterId,
      chapterTitle: chapterId,
      segments: [],
      truncated: true,
    }));
    const output = await searchCoverageBooks(
      { actionId: 'a1', targetRef: bookRef('b1') },
      {
        loadStructure: async () => ({
          bookId: 'b1',
          title: 'Busy Brain Cure',
          toc: flat,
          chapters: flat.map((item, order) => ({
            id: item.id,
            href: item.href,
            title: item.label,
            charCount: 3_000,
            order,
          })),
        }),
        readChapter,
      },
    );
    const ids = readChapter.mock.calls.map(call => call[1]);
    expect(ids).toEqual(['1']);
    expect(readChapter).toHaveBeenCalledWith('b1', '1', 12_000);
    expect(ids).not.toContain('praise');
    expect(ids).not.toContain('bib');
    expect(output.results.every(result => result.sourceCoverage?.reason === 'structural_sample')).toBe(true);
    expect(output.contextText).toContain('目录标题信息量低');
    expect(output.contextText).toContain('已提供样本章');
  });
});

describe('skeletonInformative · 低信息量目录降级启发式', () => {
  it('工具书长标题 → 通过（判定骨架有信息量）', () => {
    expect(skeletonInformative([
      { title: '1 数据结构与算法导论' },
      { title: '2 网络协议基础详解' },
      { title: '3 操作系统原理精讲' },
      { title: '4 数据库系统实现方法' },
    ])).toBe(true);
  });

  it('“第一章/第二章”纯序数标题 → 不通过', () => {
    expect(skeletonInformative([
      { title: '第一章' },
      { title: '第二章' },
      { title: '第三章' },
    ])).toBe(false);
  });

  it('“春/夏/秋”意象短标题 → 不通过', () => {
    expect(skeletonInformative([
      { title: '春' },
      { title: '夏' },
      { title: '秋' },
      { title: '冬' },
    ])).toBe(false);
  });

  it('标题高度重复 → 不通过', () => {
    expect(skeletonInformative([
      { title: '引言概述' },
      { title: '引言概述' },
      { title: '引言概述' },
      { title: '结语总结' },
    ])).toBe(false);
  });

  it('正文章节数 < 3 → 不通过', () => {
    expect(skeletonInformative([
      { title: '一段很长很有信息量的标题' },
      { title: '另一段很长很有信息量的标题' },
    ])).toBe(false);
  });
});
