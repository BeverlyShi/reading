/**
 * chapterExtractor.ts
 * 章节抽象层：将 PDF / Article 转为统一的 ChapterUnit[]，供深度解析 pipeline 使用。
 * EPUB 路径继续沿用 sentenceExtractor.ts 的 annotateAllChapters（不变）。
 */

import * as pdfjsLib from 'pdfjs-dist';
import { getDb } from '../db';
import type { Book } from '../../types/book';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export interface ChapterUnit {
  href: string;
  title: string;
  text: string;
  charCount: number;
  /** 位置引用：PDF → "page:N-M"；Article → "article" */
  positionRef: string;
}

const PDF_SECTION_MAX_CHARS = 15_000;

export async function extractChapters(book: Book): Promise<ChapterUnit[]> {
  if (book.format === 'pdf') return extractChaptersFromPdf(book.filePath);
  if (book.format === 'article') return extractChaptersFromArticle(book.id);
  return [];
}

// ── PDF ───────────────────────────────────────────────────────────────────────

async function extractChaptersFromPdf(filePath: string): Promise<ChapterUnit[]> {
  const { readFile } = await import('@tauri-apps/plugin-fs');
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

  await loadingTask.destroy();
  if (pageTexts.length === 0) return [];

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
  pages: { pageNum: number; text: string }[],
  idx: number,
): ChapterUnit {
  const text = pages.map((p) => p.text).join('\n\n');
  const startPage = pages[0].pageNum;
  const endPage = pages[pages.length - 1].pageNum;
  const positionRef =
    startPage === endPage ? `page:${startPage}` : `page:${startPage}-${endPage}`;
  return {
    href: `pdf-sec-${idx}`,
    title: startPage === endPage ? `第 ${startPage} 页` : `第 ${startPage}–${endPage} 页`,
    text,
    charCount: text.replace(/\s+/g, '').length,
    positionRef,
  };
}

// ── Article ───────────────────────────────────────────────────────────────────

async function extractChaptersFromArticle(bookId: string): Promise<ChapterUnit[]> {
  const db = await getDb();
  const rows = await db.select<{ raw_text: string }[]>(
    'SELECT raw_text FROM content_raw WHERE book_id = $1',
    [bookId],
  );
  const rawText = rows[0]?.raw_text ?? '';
  if (!rawText.trim()) return [];

  return [
    {
      href: 'article',
      title: '全文',
      text: rawText,
      charCount: rawText.replace(/\s+/g, '').length,
      positionRef: 'article',
    },
  ];
}
