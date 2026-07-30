import { describe, expect, it, vi } from 'vitest';
import {
  matchTocChapter,
  resolveCoverageScope,
  searchCoverageBooks,
} from '../research/tools/coverageBooks';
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

  it('长书有 Introduction 时只连续读取 intro，不再抽取各 Part 首章', async () => {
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
    const readChapter = vi.fn(async (_bookId: string, chapterId: string, _maxChars: number) => ({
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
          title: 'Busy Brain Cure',
          toc: structuredToc,
          chapters: [
            { id: 'praise', label: 'Praise', href: 'praise.xhtml', subitems: [] },
            { id: 'intro', label: 'Introduction', href: 'intro.xhtml', subitems: [] },
            { id: '1', label: '1', href: '1.xhtml', subitems: [] },
            { id: '2', label: '2', href: '2.xhtml', subitems: [] },
            { id: '3', label: '3', href: '3.xhtml', subitems: [] },
            { id: '4', label: '4', href: '4.xhtml', subitems: [] },
            { id: 'bib', label: 'Bibliography', href: 'bib.xhtml', subitems: [] },
          ].map((item, order) => ({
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
    expect(output.contextText).toContain('Introduction');
    expect(output.contextText).toContain('Part II: Cure');
    expect(output.contextText).toContain('只针对明确缺口继续检索');
    expect(readChapter.mock.calls.map(call => call[1])).toEqual(['intro']);
    expect(readChapter.mock.calls.map(call => call[1])).not.toContain('praise');
    expect(readChapter.mock.calls.map(call => call[1])).not.toContain('bib');
    expect(readChapter).toHaveBeenCalledTimes(1);
    expect(readChapter).toHaveBeenCalledWith('b1', 'intro', 12_000);
    expect(output.results.map(result => result.book?.chunkId)).toEqual(['intro-p']);
    expect(output.results.every(result => result.sourceCoverage?.reason === 'structural_sample')).toBe(true);
  });

  it('长书无 intro 时确定性回退到首个正文章节', async () => {
    const numbered = Array.from({ length: 15 }, (_, index): TocItem => ({
      id: String(index + 1),
      label: `${index + 1}: Chapter ${index + 1}`,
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
    await searchCoverageBooks(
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
  });

  it('短书仍完整读取全部章节', async () => {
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
});
