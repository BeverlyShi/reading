/**
 * deepseek/pdfOcr — 扫描版 PDF 整本交给 DeepSeek 识字，回逐页文字（给 tools/bookText 的 ScannedPdfOcr 用）。
 *
 * 两个宿主都用这里：app 主进程（导入扫描版 PDF 后在后台识，≤ OCR_AUTO_MAX_PAGES 页）和内置助手
 * （读到还没文字版的扫描版时识，超过 OCR_AUTO_MAX_PAGES 页先问用户）。要不要识、Key 从哪来由宿主定，
 * 这里只管：超限先拦（> 1000 页或 > 100 MiB 识不了）、读文件、上传、清标记、按页码对齐。
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { bookPagesStatements, type BookPage, type BookPageInput, type BookPagesStatement } from '../bookPages.js';
import type { OcrPage } from '../tools/bookText.js';
import { pick } from '../tools/lang.js';
import type { McpUiLanguage } from '../tools/types.js';
import {
  cleanOcrText,
  deepseekOcr,
  DEEPSEEK_OCR_MAX_BYTES,
  DEEPSEEK_OCR_MAX_PAGES,
  type DeepseekCallOptions,
} from './index.js';

/** 不问用户就识的页数上限：导入时自动识、助手读到时直接识；超过的导入时不识、助手先问 */
export const OCR_AUTO_MAX_PAGES = 100;

/** DeepSeek 识字的价格：$0.225 / 千页（官方定价页，2026-11 核实） */
export const OCR_USD_PER_1K_PAGES = 0.225;
/** 折成人民币用的汇率（2026-11 取的近似值，只用来给用户一个大概的数） */
export const USD_TO_CNY = 7.2;

/** 大约多少钱（人民币，向上取到角，最少一角） */
export function ocrCostCny(pageCount: number): number {
  const cny = (Math.max(0, pageCount) * OCR_USD_PER_1K_PAGES / 1000) * USD_TO_CNY;
  return Math.max(0.1, Math.ceil(cny * 10 - 1e-9) / 10);
}

/** 「约 ¥0.5」 */
export function formatOcrCost(pageCount: number, lang: McpUiLanguage): string {
  const v = ocrCostCny(pageCount).toFixed(1);
  return pick(lang, { zh: `约 ¥${v}`, en: `about ¥${v}` });
}

/** 识不了的原因（> 1000 页或 > 100 MiB）；识得了返回 null */
export function ocrLimitReason(title: string, pageCount: number, bytes: number, lang: McpUiLanguage): string | null {
  if (pageCount > DEEPSEEK_OCR_MAX_PAGES) {
    return pick(lang, {
      zh: `《${title}》有 ${pageCount} 页，DeepSeek 识字一次最多 ${DEEPSEEK_OCR_MAX_PAGES} 页，识不了。`,
      en: `"${title}" has ${pageCount} pages; DeepSeek OCR takes at most ${DEEPSEEK_OCR_MAX_PAGES} pages, so it cannot be recognized.`,
    });
  }
  if (bytes > DEEPSEEK_OCR_MAX_BYTES) {
    const mib = (bytes / 1024 / 1024).toFixed(0);
    return pick(lang, {
      zh: `《${title}》有 ${mib} MiB，DeepSeek 识字最多 100 MiB，识不了。`,
      en: `"${title}" is ${mib} MiB; DeepSeek OCR takes at most 100 MiB, so it cannot be recognized.`,
    });
  }
  return null;
}

/** 文件大小；读不到抛错 */
export async function pdfFileSize(file: string): Promise<number> {
  return (await fs.stat(file)).size;
}

/** 整本识字：读文件 → 上传 → 逐页清标记（index 从 0 起，页码 = index + 1）。失败抛 DeepseekToolError */
export async function ocrPdfFile(file: string, opts: DeepseekCallOptions): Promise<OcrPage[]> {
  const data = await fs.readFile(file);
  const result = await deepseekOcr({ data, name: path.basename(file) || 'document.pdf' }, { ...opts, purpose: 'text_recognition' });
  return result.pages
    .map(page => ({ page: page.index + 1, text: cleanOcrText(page.text), truncated: page.finishReason === 'length' }))
    .sort((a, b) => a.page - b.page);
}

/** 识字结果并进原来的逐页行（book_pages 整本重写用）：识出来的页换成识字文字，没覆盖到的页照旧 */
export function mergeOcrIntoPages(pages: readonly BookPage[], ocr: readonly OcrPage[]): BookPageInput[] {
  const byPage = new Map(ocr.map(page => [page.page, page.text]));
  const out: BookPageInput[] = pages.map(page => ({ page: page.page, text: byPage.get(page.page) ?? page.text }));
  for (const page of ocr) if (!pages.some(p => p.page === page.page)) out.push({ page: page.page, text: page.text });
  return out.sort((a, b) => a.page - b.page);
}

/** 识字结果回写 book_pages 的语句（整本重写，has_text 按有没有字算） */
export function ocrBookPagesStatements(bookId: string, pages: readonly BookPage[], ocr: readonly OcrPage[]): BookPagesStatement[] {
  return bookPagesStatements(bookId, mergeOcrIntoPages(pages, ocr));
}
