// @vitest-environment node
/**
 * BEV-64 验收测试 — 深度解析 Pipeline 多格式适配
 *
 * 覆盖：
 *   1. buildParagraphChunksFromText — 纯文本按长度切分、seqInChunk 回填
 *   2. chapterExtractor.extractChapters (PDF) — 按 15000 字分节、positionRef 格式
 *   3. chapterExtractor.extractChapters (Article) — 从 content_raw 整篇返回
 *   4. annotateChapterUnits — 句子 cfiRange 格式（para:N / page:N）+ invoke 参数结构
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── vi.hoisted：把需要在 vi.mock 工厂中引用的对象提升到文件顶部 ──────────────

const { mockPage, mockPdfDoc, mockLoadingTask, mockDbSelect, mockInvoke } = vi.hoisted(() => {
  const mockPage = {
    getTextContent: vi.fn(),
    cleanup: vi.fn(),
  };
  const mockPdfDoc = {
    numPages: 3,
    getPage: vi.fn().mockResolvedValue(mockPage),
    getOutline: vi.fn().mockResolvedValue(null),
    getDestination: vi.fn(),
    getPageIndex: vi.fn(),
  };
  const mockLoadingTask = {
    get promise() { return Promise.resolve(mockPdfDoc); },
    destroy: vi.fn().mockResolvedValue(undefined),
  };
  const mockDbSelect = vi.fn();
  const mockInvoke = vi.fn().mockResolvedValue(undefined);
  return { mockPage, mockPdfDoc, mockLoadingTask, mockDbSelect, mockInvoke };
});

// ── 模块 mock ──────────────────────────────────────────────────────────────────

vi.mock('pdfjs-dist', () => ({
  getDocument: vi.fn().mockReturnValue(mockLoadingTask),
  GlobalWorkerOptions: { workerSrc: '' },
}));

vi.mock('../src/services/db', () => ({
  getDb: vi.fn().mockResolvedValue({ select: (...args: unknown[]) => mockDbSelect(...args) }),
}));

vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  readFile: vi.fn().mockResolvedValue(new Uint8Array(0)),
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('../src/services/env', () => ({
  isDesktop: () => true,
}));

// ── 真实模块导入（mock 已就位）────────────────────────────────────────────────

import { buildParagraphChunksFromText, CHUNK_CONFIG } from '../src/services/chunkingService';
import { extractChapters } from '../src/services/deepParse/chapterExtractor';
import { annotateChapterUnits, extractSentencesFromText } from '../src/services/sentenceExtractor';
import type { Sentence } from '../src/types/mindmap';
import type { Book } from '../src/types/book';
import type { ChapterUnit } from '../src/services/deepParse/chapterExtractor';

// ── 测试辅助 ──────────────────────────────────────────────────────────────────

function makeSentence(ordinal: number, text: string, cfiRange = `cfi/${ordinal}`): Sentence {
  return {
    id: `s${ordinal}`,
    bookId: 'book-1',
    chapterHref: 'ch1.xhtml',
    ordinal,
    text,
    cfiRange,
    createdAt: Date.now(),
    chunkId: null,
    seqInChunk: null,
  };
}

function makeBook(format: 'epub' | 'pdf' | 'article', extra: Partial<Book> = {}): Book {
  return {
    id: 'book-1',
    filePath: '/tmp/test.pdf',
    title: 'Test',
    author: 'Author',
    language: 'zh',
    format,
    createdAt: Date.now(),
    ...extra,
  };
}

function longText(chars: number): string {
  return 'A'.repeat(chars) + '。';
}

// ── 1. buildParagraphChunksFromText ──────────────────────────────────────────

describe('buildParagraphChunksFromText', () => {
  it('空句子列表 → 空 chunks', () => {
    const { paragraphChunks, annotatedSentences } =
      buildParagraphChunksFromText([], 'book-1', 'cc_book1_001');
    expect(paragraphChunks).toHaveLength(0);
    expect(annotatedSentences).toHaveLength(0);
  });

  it('少量句子全部放入单一 chunk', () => {
    const sentences = [
      makeSentence(0, '这是第一句话。'),
      makeSentence(1, '这是第二句话。'),
      makeSentence(2, '这是第三句话。'),
    ];
    const { paragraphChunks, annotatedSentences } =
      buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');

    expect(paragraphChunks).toHaveLength(1);
    expect(annotatedSentences[0].chunkId).toBe(paragraphChunks[0].id);
    expect(annotatedSentences[0].seqInChunk).toBe(1);
    expect(annotatedSentences[2].seqInChunk).toBe(3);
  });

  it('超过 maxChunkChars 时自动切分为多个 chunk', () => {
    const maxChars = CHUNK_CONFIG.maxChunkChars;
    const sentences = [
      makeSentence(0, longText(maxChars / 2 + 10)),
      makeSentence(1, longText(maxChars / 2 + 10)),
      makeSentence(2, longText(maxChars / 2 + 10)),
    ];
    const { paragraphChunks } =
      buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');

    expect(paragraphChunks.length).toBeGreaterThanOrEqual(2);
  });

  // BEV-377：分节边界改由 extractSentencesFromText 在提取阶段精确记录
  // （sectionIndex），buildParagraphChunksFromText 不再接受 rawText 做事后标题探测。
  it('含 Markdown 标题时按标题产生 chunk 边界', () => {
    const sectionOneSentence = '甲'.repeat(200) + '。';
    const sectionTwoSentence = '乙'.repeat(200) + '。';
    const rawText = [
      '## 压力与睡眠',
      sectionOneSentence,
      sectionOneSentence,
      '',
      '## 行为改变策略',
      sectionTwoSentence,
      sectionTwoSentence,
    ].join('\n');

    const sentences = extractSentencesFromText(rawText, 'book-1', 'ch1.xhtml', 'article');
    const { paragraphChunks } = buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');

    expect(paragraphChunks).toHaveLength(2);
    expect(paragraphChunks[0].text).toContain('甲');
    expect(paragraphChunks[0].text).not.toContain('乙');
    expect(paragraphChunks[1].text).toContain('乙');
  });

  it('含中文编号标题和全大写标题时按标题产生 chunk 边界', () => {
    const sectionOneSentence = '甲'.repeat(200) + '。';
    const sectionTwoSentence = '乙'.repeat(200) + '。';
    const rawText = [
      '第一节 压力如何影响身体',
      sectionOneSentence,
      sectionOneSentence,
      '',
      'CONCLUSION',
      sectionTwoSentence,
      sectionTwoSentence,
    ].join('\n');

    const sentences = extractSentencesFromText(rawText, 'book-1', 'ch1.xhtml', 'article');
    const { paragraphChunks } = buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');

    expect(paragraphChunks).toHaveLength(2);
    expect(paragraphChunks[0].text).toContain('甲');
    expect(paragraphChunks[0].text).not.toContain('乙');
    expect(paragraphChunks[1].text).toContain('乙');
  });

  it('无分节信息（sectionIndex 缺省）时保持长度 fallback 行为', () => {
    const sentences = [
      makeSentence(0, '这是第一句话。'),
      makeSentence(1, '这是第二句话。'),
      makeSentence(2, '这是第三句话。'),
    ];
    const { paragraphChunks } = buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');

    expect(paragraphChunks).toHaveLength(1);
  });

  it('seqInChunk 在每个 chunk 内从 1 重新计数', () => {
    const maxChars = CHUNK_CONFIG.maxChunkChars;
    const sentences = [
      makeSentence(0, longText(maxChars - 5)),
      makeSentence(1, longText(maxChars - 5)),
    ];
    const { paragraphChunks, annotatedSentences } =
      buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');

    expect(paragraphChunks).toHaveLength(2);
    expect(annotatedSentences[0].seqInChunk).toBe(1);
    expect(annotatedSentences[1].seqInChunk).toBe(1);
    expect(annotatedSentences[0].chunkId).not.toBe(annotatedSentences[1].chunkId);
  });

  it('不修改原始句子数组（深拷贝）', () => {
    const sentences = [makeSentence(0, '测试句子。')];
    const originalChunkId = sentences[0].chunkId;
    const originalSeq = sentences[0].seqInChunk;
    buildParagraphChunksFromText(sentences, 'book-1', 'cc_book1_001');
    expect(sentences[0].chunkId).toBe(originalChunkId);
    expect(sentences[0].seqInChunk).toBe(originalSeq);
  });
});

// ── 2. extractChapters (PDF) ─────────────────────────────────────────────────

describe('extractChapters (PDF)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPdfDoc.numPages = 3;
    mockLoadingTask.destroy.mockResolvedValue(undefined);
    mockPdfDoc.getPage.mockResolvedValue(mockPage);
    mockPdfDoc.getOutline.mockResolvedValue(null);
    mockPdfDoc.getDestination.mockReset();
    mockPdfDoc.getPageIndex.mockReset();
  });

  it('每页返回文本 → 产出至少一个 ChapterUnit', async () => {
    mockPage.getTextContent.mockResolvedValue({
      items: [{ str: '这是第一页的内容，包含足够多的文字。' }],
    });

    const units = await extractChapters(makeBook('pdf'));
    expect(units.length).toBeGreaterThanOrEqual(1);
    expect(units[0].href).toMatch(/^pdf-sec-\d+$/);
    expect(units[0].positionRef).toMatch(/^page:\d+/);
    expect(units[0].text).toBeTruthy();
  });

  it('单页 PDF → positionRef 格式为 page:N（无范围）', async () => {
    mockPdfDoc.numPages = 1;
    mockPage.getTextContent.mockResolvedValue({
      items: [{ str: '单页内容。' }],
    });

    const units = await extractChapters(makeBook('pdf'));
    expect(units).toHaveLength(1);
    expect(units[0].positionRef).toBe('page:1');
  });

  it('多页超过 15000 字阈值 → 拆为多个 section', async () => {
    mockPdfDoc.numPages = 3;
    mockPage.getTextContent.mockResolvedValue({
      items: [{ str: 'A'.repeat(8000) }],
    });

    const units = await extractChapters(makeBook('pdf'));
    expect(units.length).toBeGreaterThanOrEqual(2);
    expect(units[0].positionRef).toMatch(/^page:/);
    expect(units[1].positionRef).toMatch(/^page:/);
  });

  it('多页 section → positionRef 包含页码范围 page:N-M', async () => {
    mockPdfDoc.numPages = 2;
    mockPage.getTextContent.mockResolvedValue({
      items: [{ str: '页面内容。' }],
    });

    const units = await extractChapters(makeBook('pdf'));
    // 2 页文字少，应合并为一个 section，positionRef = page:1-2
    expect(units).toHaveLength(1);
    expect(units[0].positionRef).toBe('page:1-2');
  });

  it('PDF section 保留每页文本，供句子定位到单页', async () => {
    mockPdfDoc.numPages = 2;
    mockPage.getTextContent
      .mockResolvedValueOnce({ items: [{ str: '第一页内容。' }] })
      .mockResolvedValueOnce({ items: [{ str: '第二页内容。' }] });

    const units = await extractChapters(makeBook('pdf'));
    expect(units).toHaveLength(1);
    expect(units[0].pageTexts).toEqual([
      { pageNum: 1, text: '第一页内容。' },
      { pageNum: 2, text: '第二页内容。' },
    ]);
  });

  it('PDF 有 outline → 优先按目录章节切分', async () => {
    mockPdfDoc.numPages = 5;
    const ref1 = { id: 'p1' };
    const ref3 = { id: 'p3' };
    mockPdfDoc.getOutline.mockResolvedValue([
      { title: '第一章 压力的来源', dest: [ref1] },
      { title: '第二章 身体如何响应压力', dest: [ref3] },
    ]);
    mockPdfDoc.getPageIndex.mockImplementation((ref: { id: string }) => {
      if (ref.id === 'p1') return Promise.resolve(0);
      if (ref.id === 'p3') return Promise.resolve(2);
      return Promise.resolve(0);
    });
    mockPage.getTextContent
      .mockResolvedValueOnce({ items: [{ str: '第一页内容。' }] })
      .mockResolvedValueOnce({ items: [{ str: '第二页内容。' }] })
      .mockResolvedValueOnce({ items: [{ str: '第三页内容。' }] })
      .mockResolvedValueOnce({ items: [{ str: '第四页内容。' }] })
      .mockResolvedValueOnce({ items: [{ str: '第五页内容。' }] });

    const units = await extractChapters(makeBook('pdf'));

    expect(units).toHaveLength(2);
    expect(units[0]).toMatchObject({
      href: 'pdf-outline-0',
      title: '第一章 压力的来源',
      positionRef: 'page:1-2',
    });
    expect(units[0].pageTexts).toEqual([
      { pageNum: 1, text: '第一页内容。' },
      { pageNum: 2, text: '第二页内容。' },
    ]);
    expect(units[1]).toMatchObject({
      href: 'pdf-outline-1',
      title: '第二章 身体如何响应压力',
      positionRef: 'page:3-5',
    });
    expect(units[1].pageTexts).toEqual([
      { pageNum: 3, text: '第三页内容。' },
      { pageNum: 4, text: '第四页内容。' },
      { pageNum: 5, text: '第五页内容。' },
    ]);
  });

  it('所有页均为空文本 → 直接报错', async () => {
    mockPdfDoc.numPages = 2;
    mockPage.getTextContent.mockResolvedValue({ items: [] });

    await expect(extractChapters(makeBook('pdf'))).rejects.toThrow('PDF 无可提取文本');
  });
});

// ── 3. extractChapters (Article) ────────────────────────────────────────────

describe('extractChapters (Article)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('content_raw 有内容 → 返回单个 ChapterUnit', async () => {
    mockDbSelect.mockResolvedValue([{ raw_text: '这是一篇文章的正文内容。' }]);

    const units = await extractChapters(makeBook('article'));
    expect(units).toHaveLength(1);
    expect(units[0].href).toBe('article');
    expect(units[0].positionRef).toBe('article');
    expect(units[0].text).toBe('这是一篇文章的正文内容。');
    expect(units[0].charCount).toBeGreaterThan(0);
    expect(units[0].title).toBe('全文');
  });

  it('content_raw 为空字符串 → 返回空数组', async () => {
    mockDbSelect.mockResolvedValue([{ raw_text: '' }]);

    const units = await extractChapters(makeBook('article'));
    expect(units).toHaveLength(0);
  });

  it('content_raw 无记录 → 返回空数组', async () => {
    mockDbSelect.mockResolvedValue([]);

    const units = await extractChapters(makeBook('article'));
    expect(units).toHaveLength(0);
  });
});

// ── 4. annotateChapterUnits ──────────────────────────────────────────────────

describe('annotateChapterUnits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockResolvedValue(undefined);
  });

  it('Article ChapterUnit → 句子 cfiRange 格式为 para:N', async () => {
    // 两段，每段 600+ 字，总字数超过 minChapterChars(1000)
    const para0 = '这是第一段的内容，足够长度用于触发断句逻辑。'.repeat(30);
    const para1 = '这是第二段的内容，同样足够长度用于确认段落索引。'.repeat(30);
    const articleText = para0 + '\n\n' + para1;
    const unit: ChapterUnit = {
      href: 'article',
      title: '全文',
      text: articleText,
      charCount: articleText.replace(/\s+/g, '').length,
      positionRef: 'article',
    };

    await annotateChapterUnits([unit], 'book-1');

    expect(mockInvoke).toHaveBeenCalledWith('write_chapter_phase1', expect.objectContaining({
      chapterChunk: expect.objectContaining({ chapterHref: 'article' }),
    }));

    const payload = mockInvoke.mock.calls[0][1];
    const sentences: { cfiRange: string }[] = payload.sentences;
    for (const s of sentences) {
      expect(s.cfiRange).toMatch(/^para:\d+$/);
    }
    const refs = sentences.map((s) => s.cfiRange);
    expect(refs).toContain('para:0');
    expect(refs).toContain('para:1');
  });

  it('PDF ChapterUnit → 多页 section 内句子 cfiRange 精确到 page:N', async () => {
    const page3 = '这是PDF第三页的内容，这里有足够长度的句子用于测试正确性。'.repeat(20);
    const page4 = '这是PDF第四页的内容，这里有足够长度的句子用于测试正确性。'.repeat(20);
    const page5 = '这是PDF第五页的内容，这里有足够长度的句子用于测试正确性。'.repeat(20);
    const pdfText = [page3, page4, page5].join('\n\n');
    const unit: ChapterUnit = {
      href: 'pdf-sec-0',
      title: '第 3-5 页',
      text: pdfText,
      charCount: pdfText.replace(/\s+/g, '').length,
      positionRef: 'page:3-5',
      pageTexts: [
        { pageNum: 3, text: page3 },
        { pageNum: 4, text: page4 },
        { pageNum: 5, text: page5 },
      ],
    };

    await annotateChapterUnits([unit], 'book-1');

    const payload = mockInvoke.mock.calls[0][1];
    const sentences: { cfiRange: string }[] = payload.sentences;
    expect(sentences.length).toBeGreaterThan(0);
    const refs = new Set(sentences.map((s) => s.cfiRange));
    expect(refs).toEqual(new Set(['page:3', 'page:4', 'page:5']));
    expect(refs.has('page:3-5')).toBe(false);
  });

  it('章节字数低于最小阈值 → 跳过，不调用 invoke', async () => {
    const unit: ChapterUnit = {
      href: 'pdf-sec-0',
      title: '短页',
      text: '太短。',
      charCount: 3,
      positionRef: 'page:1',
    };

    await annotateChapterUnits([unit], 'book-1');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('invoke 失败 → 不中断其余章节处理', async () => {
    const goodText = '这是一个足够长的句子，用来测试章节处理流程是否正确。'.repeat(50);
    const units: ChapterUnit[] = [
      { href: 'pdf-sec-0', title: '第一节', text: goodText, charCount: goodText.length, positionRef: 'page:1' },
      { href: 'pdf-sec-1', title: '第二节', text: goodText, charCount: goodText.length, positionRef: 'page:2' },
    ];

    mockInvoke
      .mockRejectedValueOnce(new Error('DB write failed'))
      .mockResolvedValueOnce(undefined);

    const result = await annotateChapterUnits(units, 'book-1');
    expect(result).toHaveLength(1);
    expect(result[0]).toBe('pdf-sec-1');
  });

  it('返回成功写入的 href 列表', async () => {
    const text = '这是一个足够长的句子，用来测试章节处理流程是否正确。'.repeat(50);
    const units: ChapterUnit[] = [
      { href: 'pdf-sec-0', title: 'A', text, charCount: text.length, positionRef: 'page:1' },
      { href: 'pdf-sec-1', title: 'B', text, charCount: text.length, positionRef: 'page:2' },
    ];

    const result = await annotateChapterUnits(units, 'book-1');
    expect(result).toEqual(['pdf-sec-0', 'pdf-sec-1']);
  });

  it('write_chapter_phase1 payload 结构完整', async () => {
    const text = '这是文章正文，包含足够数量的有效句子内容，确保测试结果可靠。'.repeat(50);
    const unit: ChapterUnit = {
      href: 'article',
      title: '全文',
      text,
      charCount: text.length,
      positionRef: 'article',
    };

    await annotateChapterUnits([unit], 'book-1');

    const [cmd, payload] = mockInvoke.mock.calls[0];
    expect(cmd).toBe('write_chapter_phase1');

    expect(payload.chapterChunk).toMatchObject({
      id: expect.stringMatching(/^cc_/),
      bookId: 'book-1',
      chapterHref: 'article',
      summaryOrder: 0,
    });

    expect(payload.paragraphChunks.length).toBeGreaterThan(0);
    for (const pc of payload.paragraphChunks) {
      expect(pc).toMatchObject({
        id: expect.stringMatching(/^pc_/),
        bookId: 'book-1',
        chapterChunkId: payload.chapterChunk.id,
      });
    }

    expect(payload.sentences.length).toBeGreaterThan(0);
    for (const s of payload.sentences) {
      expect(s).toMatchObject({
        bookId: 'book-1',
        chapterHref: 'article',
        cfiRange: expect.stringMatching(/^para:/),
      });
      expect(s.chunkId).not.toBeNull();
      expect(s.seqInChunk).not.toBeNull();
    }
  });
});
