/**
 * bookTextRead.ts — read 碰到 wiki 里的 PDF / EPUB / 音视频时，换成读它的文字版（`.reading/texts/<id>.md`）。
 *
 * 这几种文件是二进制（或文字稿在库里），Pi 的 read 原样读出来没用。按路径找到资料记录（bookByPath，
 * 和 transcribe_media 同一套认法：PDF / EPUB 就是 relPath 本身，音视频按「同一文件夹同名 .md」认），
 * 把要读的路径换成文字版文件，交回 Pi 原来的 read——offset / limit 分页照常生效。
 *
 * 还没有文字版时当场生成一次再读（PDF 逐页文字、转写句都在库里）；生成不了就如实说为什么：
 * 扫描版 PDF、逐页文字还没抽好、EPUB 要等 app 解析、音视频还没转写。图片和别的文件不归这里管。
 *
 * 扫描版 PDF（给了 ocr 时）：用 DeepSeek 识字再读，识出来的同时回写逐页文字表。≤ OCR_AUTO_MAX_PAGES 页直接识；
 * 更多页先问用户（写明页数和大约费用），没人能确认的会话（后台、评测）不识；> 1000 页或 > 100 MiB 识不了。
 */

import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';

import { formatOcrCost, mergeOcrIntoPages, OCR_AUTO_MAX_PAGES, OCR_USD_PER_1K_PAGES, ocrLimitReason, ocrPdfFile, pdfFileSize } from '@reading/core/deepseek/pdfOcr';
import { bookTextOutcome, bookTextSourceFromDeps, type BookTextSkip, type ScannedPdfOcr } from '@reading/core/tools/bookText';
import { pick } from '@reading/core/tools/lang';
import { bookByPath } from '@reading/core/tools/transcribeMedia';
import { transcriptPendingNote, transcriptStatus, withTranscribeStates } from '@reading/core/tools/transcript';
import type { McpBook, McpToolDeps, McpUiLanguage } from '@reading/core/tools';
import { bookTextPath, bookTextRel, hasBookText, writeBookText } from '@reading/core/wiki';

import { isInside, realPathLoose } from '../extensions/guard.js';

export type BookTextReadDeps = Pick<
  McpToolDeps,
  'listBooks' | 'getBookRawText' | 'listBookPages' | 'listBookChapters' | 'listTranscriptSegments' | 'getTranscribeState' | 'saveBookPages'
>;

/** 扫描版 PDF 的识字 */
export interface BookTextOcrOptions {
  /** DeepSeek Key（与对话同一把）；拿不到就不识，说明让用户去设置里填 */
  getKey: () => Promise<string | undefined>;
  /**
   * 超过 OCR_AUTO_MAX_PAGES 页时问用户（command 是一行短标题，note 是给用户看的说明），同意返回 true。
   * 不给 = 没人能确认（后台、评测），超过的一律不识
   */
  confirm?: (command: string, note: string, signal?: AbortSignal) => Promise<boolean>;
  /** 测试注入 */
  fetcher?: typeof fetch;
}

/** 换成读文字版（path 是文字版的绝对路径，note 放在返回最前面），或者直接回一句话 */
export type BookTextRedirect =
  | { kind: 'text'; path: string; note: string }
  | { kind: 'message'; text: string };

export interface BookTextReader {
  /** 绝对路径是 wiki 里的 PDF / EPUB / 音视频就给出该怎么读；其余文件返回 null（照旧交给 Pi 的 read） */
  resolve(absolutePath: string, signal?: AbortSignal): Promise<BookTextRedirect | null>;
}

const MEDIA_EXTS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'm4a', 'mp3', 'wav', 'aac', 'flac', 'ogg'];

/** 扩展名 → 对得上的资料格式 */
function formatOfExt(path: string): string | null {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'epub') return 'epub';
  return MEDIA_EXTS.includes(ext) ? 'transcript' : null;
}

function textNote(book: McpBook, lang: McpUiLanguage): string {
  const rel = bookTextRel(book.id);
  return pick(lang, {
    zh: `这是《${book.title}》的文字版，文件在 ${rel}，要搜内容可以 grep 这个文件。`,
    en: `This is the text version of "${book.title}", stored at ${rel}; grep that file to search its content.`,
  });
}

/** 文字版开头带没带目录（看前 4 KB 里有没有目录标题，中英文两种） */
async function hasOutline(path: string): Promise<boolean> {
  try {
    const head = (await readFile(path, 'utf8')).slice(0, 4096);
    return head.includes('目录（每章在本文件第几行') || head.includes('Contents (the line each chapter starts on');
  } catch {
    return false;
  }
}

function notRegistered(rel: string, lang: McpUiLanguage): string {
  return pick(lang, {
    zh: `「${rel}」不是库里登记过的资料，没有文字版，读不到它的文字。`,
    en: `"${rel}" is not a source registered in the library, so it has no text version and its text cannot be read.`,
  });
}

async function skipMessage(book: McpBook, skip: BookTextSkip, deps: BookTextReadDeps, lang: McpUiLanguage): Promise<string> {
  const title = book.title;
  switch (skip) {
    case 'scanned':
      return pick(lang, {
        zh: `这是扫描版 PDF（《${title}》），还没有文字版：它没有文字层，读不到正文。如实告诉用户，不要编内容。`,
        en: `"${title}" is a scanned PDF with no text version yet: it has no text layer, so its text cannot be read. `
          + 'Tell the user plainly; do not make up content.',
      });
    case 'no_pages':
      return pick(lang, {
        zh: `《${title}》的逐页文字还没抽好（app 会在后台补上），现在还没有文字版，稍后再读。`,
        en: `The page text of "${title}" has not been extracted yet (the app does it in the background), so there is no `
          + 'text version yet; try again later.',
      });
    case 'no_chapters':
      return pick(lang, {
        zh: `《${title}》的文字版还没生成（EPUB 要由 app 解析，app 开着时会在后台补上），现在读不到正文，稍后再读。`,
        en: `The text version of "${title}" has not been generated yet (the app parses EPUBs and fills it in the background `
          + 'while it is open), so its text cannot be read right now; try again later.',
      });
    case 'no_transcript': {
      const [withState] = await withTranscribeStates([book], deps as McpToolDeps);
      const status = transcriptStatus(withState);
      if (status && status !== 'ready') return transcriptPendingNote(status, lang);
      break;
    }
    default:
      break;
  }
  return pick(lang, {
    zh: `《${title}》生成不了文字版，读不到正文。`,
    en: `No text version can be generated for "${title}", so its text cannot be read.`,
  });
}

/**
 * 识字的钩子：识不了、没识的原因记进 stop（读的时候回给模型），识出来的回写逐页文字表（写不进不拦读）
 */
function ocrHook(
  file: string,
  ocr: BookTextOcrOptions,
  deps: BookTextReadDeps,
  lang: McpUiLanguage,
  stop: { reason: string | null },
  signal?: AbortSignal,
): ScannedPdfOcr {
  return async (book, pages) => {
    const title = book.title;
    const n = pages.length;
    let bytes: number;
    try {
      bytes = await pdfFileSize(file);
    } catch (err) {
      stop.reason = pick(lang, {
        zh: `《${title}》是扫描版 PDF，要识字但读不到文件：${(err as Error).message}`,
        en: `"${title}" is a scanned PDF; it needs OCR but the file could not be read: ${(err as Error).message}`,
      });
      return null;
    }
    const limit = ocrLimitReason(title, n, bytes, lang);
    if (limit) {
      stop.reason = limit;
      return null;
    }
    const apiKey = await ocr.getKey();
    if (!apiKey) {
      stop.reason = pick(lang, {
        zh: `《${title}》是扫描版 PDF，要用 DeepSeek 识字，但还没有填 DeepSeek API Key：请用户在设置里填写。`,
        en: `"${title}" is a scanned PDF that needs DeepSeek OCR, but no DeepSeek API key is set; ask the user to add one in Settings.`,
      });
      return null;
    }
    if (n > OCR_AUTO_MAX_PAGES) {
      if (!ocr.confirm) {
        stop.reason = pick(lang, {
          zh: `《${title}》是扫描版 PDF，有 ${n} 页，超过 ${OCR_AUTO_MAX_PAGES} 页的识字要先经用户同意，这个会话里没人能确认，所以没有识字，读不到正文。`,
          en: `"${title}" is a scanned PDF with ${n} pages; OCR over ${OCR_AUTO_MAX_PAGES} pages needs the user's approval and nobody can approve in this session, so it was not recognized and its text cannot be read.`,
        });
        return null;
      }
      const cost = formatOcrCost(n, lang);
      const command = pick(lang, { zh: `识字：《${title}》（${n} 页）`, en: `OCR: "${title}" (${n} pages)` });
      const note = pick(lang, {
        zh: `《${title}》是扫描版 PDF，没有文字层。要用 DeepSeek 识字吗？共 ${n} 页，费用${cost}（按 $${OCR_USD_PER_1K_PAGES} / 千页计），从你的 DeepSeek 账户扣。`,
        en: `"${title}" is a scanned PDF with no text layer. Run DeepSeek OCR on it? ${n} pages, cost ${cost} (at $${OCR_USD_PER_1K_PAGES} per 1,000 pages), charged to your DeepSeek account.`,
      });
      if (!(await ocr.confirm(command, note, signal))) {
        stop.reason = pick(lang, {
          zh: `用户没同意识字：《${title}》是扫描版 PDF，没有文字版，读不到正文。`,
          en: `The user did not approve OCR: "${title}" is a scanned PDF with no text version, so its text cannot be read.`,
        });
        return null;
      }
    }
    let result;
    try {
      result = await ocrPdfFile(file, { apiKey, lang, fetcher: ocr.fetcher, signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      stop.reason = pick(lang, {
        zh: `《${title}》是扫描版 PDF，识字没成功：${(err as Error).message}`,
        en: `"${title}" is a scanned PDF and OCR failed: ${(err as Error).message}`,
      });
      return null;
    }
    if (!result.some(page => page.text.trim())) {
      stop.reason = pick(lang, {
        zh: `《${title}》是扫描版 PDF，识字做完了但没有识别出文字，读不到正文。`,
        en: `"${title}" is a scanned PDF; OCR finished but recognized no text, so its text cannot be read.`,
      });
      return result;
    }
    if (deps.saveBookPages) {
      await deps.saveBookPages(book.id, mergeOcrIntoPages(pages, result))
        .catch(err => console.warn('[bookTextRead] save ocr pages', book.id, err));
    }
    return result;
  };
}

export function createBookTextReader(opts: {
  wikiRoot: string;
  deps: BookTextReadDeps;
  lang: McpUiLanguage;
  /** 扫描版 PDF 的识字；不给 = 扫描版照旧说读不到 */
  ocr?: BookTextOcrOptions;
}): BookTextReader {
  const { deps, lang } = opts;
  const root = realPathLoose(opts.wikiRoot);
  const source = bookTextSourceFromDeps(deps);
  return {
    async resolve(absolutePath, signal) {
      const format = formatOfExt(absolutePath);
      if (!format) return null;
      const target = realPathLoose(absolutePath);
      if (!isInside(target, root)) return null;
      const rel = relative(root, target).split(sep).join('/').normalize('NFC');
      const book = bookByPath(rel, await deps.listBooks());
      if (!book || book.format !== format) return { kind: 'message', text: notRegistered(rel, lang) };

      const path = bookTextPath(root, book.id);
      // 2026-11-22 前生成的 EPUB 文字版开头没有目录：当场重新生成一次（目录让模型读一次开头就能跳到章节）
      if (await hasBookText(root, book.id) && !(format === 'epub' && !(await hasOutline(path)))) {
        return { kind: 'text', path, note: textNote(book, lang) };
      }
      const stop: { reason: string | null } = { reason: null };
      const ocr = opts.ocr && format === 'pdf' ? ocrHook(target, opts.ocr, deps, lang, stop, signal) : undefined;
      const outcome = await bookTextOutcome(source, book.id, { lang, ocr });
      if ('skip' in outcome) {
        if (outcome.skip === 'scanned' && stop.reason) return { kind: 'message', text: stop.reason };
        return { kind: 'message', text: await skipMessage(book, outcome.skip, deps, lang) };
      }
      try {
        await writeBookText(root, book.id, outcome.text);
      } catch (err) {
        return {
          kind: 'message',
          text: pick(lang, {
            zh: `《${book.title}》的文字版生成了但写不进 ${bookTextRel(book.id)}：${(err as Error).message}`,
            en: `The text version of "${book.title}" was generated but could not be written to ${bookTextRel(book.id)}: ${(err as Error).message}`,
          }),
        };
      }
      return { kind: 'text', path, note: textNote(book, lang) };
    },
  };
}
