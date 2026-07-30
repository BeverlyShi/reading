/**
 * coverageBooks.ts — coverage 书内检索的代码侧 bootstrap。
 *
 * 不新增模型工具：研究开始前由 loopDriver 把现有 search_books 调用标为 coverage，
 * 本模块内部读取 TOC 和精确章节。后续语义 query 只能在模型看过 bootstrap 结果后产生。
 */
import type { TocItem } from '@/types/book';
import { getDb } from '../../../db';
import { readSection, type ReadSectionResult } from '../../../readSectionService';
import { normalizeHref } from '@/utils/hrefUtils';
import {
  chapterRef,
  parseRef,
  type NormalizedSearchResult,
  type TaskContract,
} from '../../protocol';
import { bookResultRef } from './resultRef';

const INTRO_PATTERN = /^(?:introduction|intro|preface|foreword|序|序言|前言|引言|导言)\b/i;
const NON_CONTENT_PATTERN =
  /^(?:praise|appendix|bibliography|references|acknowledg(?:e)?ments?|copyright|index)\b/i;
const NUMBERED_CHAPTER_PATTERN = /^\s*(?:chapter\s+)?\d+(?:\s*[:.\-–—]|\s|$)/i;
const COVERAGE_MAX_CHARS = 12_000;
const STRUCTURAL_SECTION_CHARS = 1_800;
const MAX_STRUCTURE_SAMPLES = Math.max(1, Math.floor(COVERAGE_MAX_CHARS / STRUCTURAL_SECTION_CHARS));

interface BookStructure {
  bookId: string;
  title: string;
  toc: TocItem[];
  chapters: Array<{
    id: string;
    href: string;
    title: string | null;
    charCount: number;
    order: number;
  }>;
}

export interface CoverageBooksDeps {
  loadStructure(bookId: string): Promise<BookStructure | null>;
  readChapter(bookId: string, chapterId: string, maxChars: number): Promise<ReadSectionResult>;
}

export interface CoverageBooksResult {
  results: NormalizedSearchResult[];
  contextText: string;
}

function flattenToc(items: TocItem[]): TocItem[] {
  const out: TocItem[] = [];
  for (const item of items) {
    out.push(item);
    out.push(...flattenToc(item.subitems ?? []));
  }
  return out;
}

function chineseNumber(value: string): number | null {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
    六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (value === '十') return 10;
  const [left, right] = value.split('十');
  if (value.includes('十')) {
    return (left ? digits[left] : 1) * 10 + (right ? digits[right] : 0);
  }
  return digits[value] ?? null;
}

function requestedChapterNumber(question: string): number | null {
  const zh = /第\s*([零一二两三四五六七八九十\d]+)\s*章/.exec(question);
  if (zh) return chineseNumber(zh[1]);
  const en = /\bchapter\s+(\d+)\b/i.exec(question);
  return en ? Number(en[1]) : null;
}

/** 按 TOC 标签匹配章节编号，不按数组下标计数。 */
export function matchTocChapter(question: string, toc: TocItem[]): TocItem | null {
  const flat = flattenToc(toc);
  const number = requestedChapterNumber(question);
  if (number !== null) {
    const labelPattern = new RegExp(`^\\s*(?:chapter\\s+)?${number}(?:\\s*[:.\\-–—]|\\s|$)`, 'i');
    const numbered = flat.find(item => labelPattern.test(item.label.trim()));
    if (numbered) return numbered;
  }
  const lowered = question.toLocaleLowerCase();
  return flat.find(item => {
    const label = item.label.trim();
    return label.length >= 4 && lowered.includes(label.toLocaleLowerCase());
  }) ?? null;
}

export async function resolveCoverageScope(
  contract: TaskContract,
  deps: Pick<CoverageBooksDeps, 'loadStructure'> = { loadStructure },
): Promise<TaskContract> {
  if ((contract.evidenceGoal ?? 'relevance') !== 'coverage') return contract;
  if (contract.resolvedScope.status !== 'resolved' || contract.resolvedScope.targets.length !== 1) {
    return contract;
  }
  const target = contract.resolvedScope.targets[0];
  const parsed = parseRef(target.ref);
  if (parsed?.kind !== 'book' || !contract.resolvedQuestion) return contract;
  const structure = await deps.loadStructure(parsed.id);
  const chapter = structure ? matchTocChapter(contract.resolvedQuestion, structure.toc) : null;
  if (!chapter) return contract;
  return {
    ...contract,
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: [{
        type: 'chapter',
        ref: chapterRef(parsed.id, chapter.href),
        label: chapter.label,
      }],
    },
  };
}

function hrefMatches(left: string, right: string): boolean {
  return normalizeHref(left) === normalizeHref(right);
}

function tocText(structure: BookStructure): string {
  const lines = flattenToc(structure.toc).map(item => `- ${item.label} (${item.href})`);
  return lines.length > 0 ? `目录：\n${lines.join('\n')}` : '目录：未提供';
}

function selectedChapters(structure: BookStructure): BookStructure['chapters'] {
  if (structure.chapters.reduce((sum, chapter) => sum + chapter.charCount, 0) <= COVERAGE_MAX_CHARS) {
    return structure.chapters;
  }
  const flat = flattenToc(structure.toc);
  const intros = flat.filter(item => INTRO_PATTERN.test(item.label.trim()));
  const sections = structure.toc
    .filter(item => item.subitems?.length > 0 && !NON_CONTENT_PATTERN.test(item.label.trim()))
    .map(firstContentDescendant)
    .filter((item): item is TocItem => item !== null);
  const numbered = flat.filter(item =>
    NUMBERED_CHAPTER_PATTERN.test(item.label) && !NON_CONTENT_PATTERN.test(item.label.trim()));
  const primary = sections.length > 0 ? sections : numbered;
  const introSlots = Math.min(intros.length, 2, MAX_STRUCTURE_SAMPLES);
  const chosen = [
    ...intros.slice(0, introSlots),
    ...uniformSample(primary, MAX_STRUCTURE_SAMPLES - introSlots),
  ];
  const hrefs = new Set(chosen.map(item => normalizeHref(item.href)));
  return structure.chapters.filter(chapter => hrefs.has(normalizeHref(chapter.href)));
}

function firstContentDescendant(item: TocItem): TocItem | null {
  for (const child of item.subitems ?? []) {
    if (NON_CONTENT_PATTERN.test(child.label.trim())) continue;
    return child.subitems?.length > 0 ? firstContentDescendant(child) ?? child : child;
  }
  return null;
}

function uniformSample<T>(items: T[], limit: number): T[] {
  if (limit <= 0 || items.length === 0) return [];
  if (items.length <= limit) return items;
  if (limit === 1) return [items[0]];
  const indexes = new Set<number>();
  for (let i = 0; i < limit; i += 1) {
    indexes.add(Math.round(i * (items.length - 1) / (limit - 1)));
  }
  return [...indexes].map(index => items[index]);
}

function resultsFromRead(
  actionId: string,
  structure: BookStructure,
  read: ReadSectionResult,
  sourceRef: string,
  coverage: 'partial' | 'complete',
  reason: 'chapter_fully_read' | 'structural_sample',
): NormalizedSearchResult[] {
  return read.segments.map(segment => ({
    resultRef: bookResultRef(structure.bookId, segment.paragraphId),
    actionId,
    questionId: 'loop',
    source: 'book',
    title: read.chapterTitle ? `${structure.title} · ${read.chapterTitle}` : structure.title,
    snippet: segment.text.slice(0, 800),
    citable: Boolean(segment.cfiStart),
    book: {
      bookRef: `book:${structure.bookId}`,
      bookTitle: structure.title,
      ...(read.chapterTitle ? { chapterTitle: read.chapterTitle } : {}),
      chunkId: segment.paragraphId,
      text: segment.text,
      ...(segment.cfiStart ? { cfiStart: segment.cfiStart } : {}),
      ...(segment.cfiEnd ? { cfiEnd: segment.cfiEnd } : {}),
    },
    sourceCoverage: { sourceRef, coverage, reason },
  }));
}

export async function searchCoverageBooks(
  input: { actionId: string; targetRef: string },
  deps: Partial<CoverageBooksDeps> = {},
): Promise<CoverageBooksResult> {
  const parsed = parseRef(input.targetRef);
  if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) {
    return { results: [], contextText: '' };
  }
  const structure = await (deps.loadStructure ?? loadStructure)(parsed.id);
  if (!structure) return { results: [], contextText: '' };
  const readChapter = deps.readChapter ?? readChapterDefault;

  if (parsed.kind === 'chapter' && parsed.extra) {
    const chapters = structure.chapters.filter(chapter => hrefMatches(chapter.href, parsed.extra!));
    const reads = await Promise.all(
      chapters.map(chapter => readChapter(parsed.id, chapter.id, COVERAGE_MAX_CHARS)),
    );
    const complete = reads.length > 0 && reads.every(read => !read.truncated);
    return {
      results: reads.flatMap(read => resultsFromRead(
        input.actionId,
        structure,
        read,
        input.targetRef,
        complete ? 'complete' : 'partial',
        complete ? 'chapter_fully_read' : 'structural_sample',
      )),
      contextText: `${tocText(structure)}\n\n精确章节：${input.targetRef}`,
    };
  }

  const chapters = selectedChapters(structure);
  const totalChars = structure.chapters.reduce((sum, chapter) => sum + chapter.charCount, 0);
  const complete = totalChars > 0 && totalChars <= COVERAGE_MAX_CHARS;
  const reads = await Promise.all(chapters.map(chapter => readChapter(
    parsed.id,
    chapter.id,
    complete ? COVERAGE_MAX_CHARS : STRUCTURAL_SECTION_CHARS,
  )));
  return {
    results: reads.flatMap(read => resultsFromRead(
      input.actionId,
      structure,
      read,
      input.targetRef,
      complete ? 'complete' : 'partial',
      complete ? 'chapter_fully_read' : 'structural_sample',
    )),
    contextText: tocText(structure),
  };
}

async function loadStructure(bookId: string): Promise<BookStructure | null> {
  const db = await getDb();
  const [books, chapters] = await Promise.all([
    db.select<Array<{ title: string; toc: string | null }>>(
      'SELECT title, toc FROM books WHERE id = $1',
      [bookId],
    ),
    db.select<Array<{
      id: string;
      chapter_href: string;
      chapter_title: string | null;
      char_count: number;
      summary_order: number;
    }>>(
      `SELECT id, chapter_href, chapter_title, char_count, summary_order
         FROM chapter_chunks WHERE book_id = $1 ORDER BY summary_order`,
      [bookId],
    ),
  ]);
  if (!books[0]) return null;
  let toc: TocItem[] = [];
  try {
    const parsed = JSON.parse(books[0].toc ?? '[]');
    if (Array.isArray(parsed)) toc = parsed as TocItem[];
  } catch {
    toc = [];
  }
  return {
    bookId,
    title: books[0].title,
    toc,
    chapters: chapters.map(chapter => ({
      id: chapter.id,
      href: chapter.chapter_href,
      title: chapter.chapter_title,
      charCount: chapter.char_count,
      order: chapter.summary_order,
    })),
  };
}

function readChapterDefault(bookId: string, chapterId: string, maxChars: number): Promise<ReadSectionResult> {
  return readSection({ bookId, chapterId, maxChars });
}
