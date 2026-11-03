/**
 * chapterExtractor.ts
 * 章节抽象层：将 PDF / Article 转为统一的 ChapterUnit[]，供深度解析 pipeline 使用。
 * EPUB 路径继续沿用 sentenceExtractor.ts 的 annotateAllChapters（不变）。
 */

import * as pdfjsLib from 'pdfjs-dist';
import i18n from '@/i18n';
import { getDb } from '../db';
import type { Book } from '../../types/book';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export interface ChapterUnit {
  href: string;
  title: string;
  text: string;
  charCount: number;
  /** 位置引用：PDF → "page:N-M"；Article → "article" */
  positionRef: string;
  /** PDF 专用：保留 section 内每页文本，使句子位置可精确到 page:N */
  pageTexts?: { pageNum: number; text: string }[];
}

const PDF_SECTION_MAX_CHARS = 15_000;
type PdfPageText = { pageNum: number; text: string };
type PdfOutlineItem = { title?: string; dest?: unknown; items?: PdfOutlineItem[] };

export async function extractChapters(book: Book): Promise<ChapterUnit[]> {
  if (book.format === 'pdf') return extractChaptersFromPdf(resolveBookPath(book, useWikiStore.getState().root));
  if (book.format === 'article') return extractChaptersFromArticle(book.id);
  return [];
}

// ── PDF ───────────────────────────────────────────────────────────────────────

async function extractChaptersFromPdf(filePath: string): Promise<ChapterUnit[]> {
  const { readFile } = await import('@/platform');
  const bytes = await readFile(filePath);
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;

  const loadingTask = pdfjsLib.getDocument({ data: buffer });
  const pdfDoc = await loadingTask.promise;
  const numPages = pdfDoc.numPages;

  const pageTexts: { pageNum: number; text: string }[] = [];
  for (let i = 1; i <= numPages; i++) {
    try {
      const page = await pdfDoc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? (item as { str: string }).str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      page.cleanup();
      if (text) pageTexts.push({ pageNum: i, text });
    } catch {
      // skip unreadable pages
    }
  }

  if (pageTexts.length === 0) {
    await loadingTask.destroy();
    console.warn('[chapterExtractor] PDF has no extractable text, probably scanned');
    throw new Error(i18n.t('import:parser.pdfNoText'));
  }

  const outlineUnits = await buildPdfUnitsFromOutline(pdfDoc, pageTexts, numPages);
  await loadingTask.destroy();
  if (outlineUnits.length > 0) return outlineUnits;

  return buildPdfUnitsByCharBudget(pageTexts);
}

async function buildPdfUnitsFromOutline(
  pdfDoc: any,
  pageTexts: PdfPageText[],
  numPages: number,
): Promise<ChapterUnit[]> {
  let outline: PdfOutlineItem[] | null = null;
  try {
    outline = typeof pdfDoc.getOutline === 'function' ? await pdfDoc.getOutline() : null;
  } catch {
    outline = null;
  }
  if (!outline || outline.length === 0) return [];

  const entries: { title: string; pageNum: number }[] = [];
  for (const item of flattenOutline(outline)) {
    const pageNum = await resolveOutlinePage(pdfDoc, item.dest, numPages);
    if (!pageNum) continue;
    const title = item.title?.trim();
    if (!title) continue;
    entries.push({ title, pageNum });
  }

  const sorted = entries
    .sort((a, b) => a.pageNum - b.pageNum)
    .filter((entry, idx, arr) => idx === 0 || entry.pageNum !== arr[idx - 1].pageNum);
  if (sorted.length === 0) return [];

  const units: ChapterUnit[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const startPage = sorted[i].pageNum;
    const endPage = i + 1 < sorted.length ? sorted[i + 1].pageNum - 1 : numPages;
    if (endPage < startPage) continue;
    const pages = pageTexts.filter((page) => page.pageNum >= startPage && page.pageNum <= endPage);
    if (pages.length === 0) continue;
    units.push(buildPdfUnit(pages, i, `pdf-outline-${i}`, sorted[i].title));
  }

  return units;
}

function flattenOutline(items: PdfOutlineItem[]): PdfOutlineItem[] {
  const result: PdfOutlineItem[] = [];
  for (const item of items) {
    result.push(item);
    if (item.items?.length) result.push(...flattenOutline(item.items));
  }
  return result;
}

async function resolveOutlinePage(
  pdfDoc: any,
  dest: unknown,
  numPages: number,
): Promise<number | null> {
  try {
    const resolvedDest = typeof dest === 'string'
      ? await pdfDoc.getDestination?.(dest)
      : dest;
    const pageRef = Array.isArray(resolvedDest) ? resolvedDest[0] : resolvedDest;
    if (pageRef == null) return null;
    const pageIndex = typeof pageRef === 'number'
      ? pageRef
      : await pdfDoc.getPageIndex?.(pageRef);
    if (typeof pageIndex !== 'number') return null;
    const pageNum = pageIndex + 1;
    return pageNum >= 1 && pageNum <= numPages ? pageNum : null;
  } catch {
    return null;
  }
}

function buildPdfUnitsByCharBudget(pageTexts: PdfPageText[]): ChapterUnit[] {
  // Group pages into sections by max char count
  const units: ChapterUnit[] = [];
  let currentPages: typeof pageTexts = [];
  let currentChars = 0;
  let sectionIdx = 0;

  for (const page of pageTexts) {
    if (currentChars + page.text.length > PDF_SECTION_MAX_CHARS && currentPages.length > 0) {
      units.push(buildPdfUnit(currentPages, sectionIdx));
      sectionIdx++;
      currentPages = [];
      currentChars = 0;
    }
    currentPages.push(page);
    currentChars += page.text.length;
  }
  if (currentPages.length > 0) {
    units.push(buildPdfUnit(currentPages, sectionIdx));
  }

  return units;
}

function buildPdfUnit(
  pages: PdfPageText[],
  idx: number,
  href = `pdf-sec-${idx}`,
  title?: string,
): ChapterUnit {
  const text = pages.map((p) => p.text).join('\n\n');
  const startPage = pages[0].pageNum;
  const endPage = pages[pages.length - 1].pageNum;
  const positionRef =
    startPage === endPage ? `page:${startPage}` : `page:${startPage}-${endPage}`;
  return {
    href,
    // i18n-exception: 章节单元标题落库（深度解析结果），不随界面语言变
    title: title ?? (startPage === endPage ? `第 ${startPage} 页` : `第 ${startPage}–${endPage} 页`),
    text,
    charCount: text.replace(/\s+/g, '').length,
    positionRef,
    pageTexts: pages,
  };
}

// ── Article ───────────────────────────────────────────────────────────────────

async function extractChaptersFromArticle(bookId: string): Promise<ChapterUnit[]> {
  const db = await getDb();
  const rows = await db.select<{ raw_text: string }[]>(
    'SELECT raw_text FROM content_raw WHERE book_id = $1',
    [bookId],
  );
  const rawContent = rows[0]?.raw_text ?? '';
  if (!rawContent.trim()) return [];

  // For HTML articles, extract text per block element using the same selector as
  // ArticleReader's IntersectionObserver, so para:N indices align with data-para-index
  let rawText: string;
  if (rawContent.startsWith('<')) {
    // 用 DOMParser 代替 innerHTML：避免网络请求和其他副作用
    const doc = new DOMParser().parseFromString(rawContent, 'text/html');
    const blocks = Array.from(
      doc.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, blockquote'),
    );
    rawText = blocks
      .map(el => el.textContent?.trim() ?? '')
      .filter(t => t.length > 0)
      .join('\n\n');
  } else {
    rawText = rawContent;
  }

  if (!rawText.trim()) return [];

  return [
    {
      href: 'article',
      title: '全文', // i18n-exception: 章节单元标题落库（深度解析结果），不随界面语言变
      text: rawText,
      charCount: rawText.replace(/\s+/g, '').length,
      positionRef: 'article',
    },
  ];
}
