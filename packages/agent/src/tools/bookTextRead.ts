/**
 * bookTextRead.ts — read 碰到 wiki 里的 PDF / EPUB / 音视频时，换成读它的文字版（`.reading/texts/<id>.md`）。
 *
 * 这几种文件是二进制（或文字稿在库里），Pi 的 read 原样读出来没用。按路径找到资料记录（bookByPath，
 * 和 transcribe_media 同一套认法：PDF / EPUB 就是 relPath 本身，音视频按「同一文件夹同名 .md」认），
 * 把要读的路径换成文字版文件，交回 Pi 原来的 read——offset / limit 分页照常生效。
 *
 * 还没有文字版时当场生成一次再读（PDF 逐页文字、转写句都在库里）；生成不了就如实说为什么：
 * 扫描版 PDF、逐页文字还没抽好、EPUB 要等 app 解析、音视频还没转写。图片和别的文件不归这里管。
 */

import { relative, sep } from 'node:path';

import { bookTextOutcome, bookTextSourceFromDeps, type BookTextSkip } from '@reading/core/tools/bookText';
import { pick } from '@reading/core/tools/lang';
import { bookByPath } from '@reading/core/tools/transcribeMedia';
import { transcriptPendingNote, transcriptStatus, withTranscribeStates } from '@reading/core/tools/transcript';
import type { McpBook, McpToolDeps, McpUiLanguage } from '@reading/core/tools';
import { bookTextPath, bookTextRel, hasBookText, writeBookText } from '@reading/core/wiki';

import { isInside, realPathLoose } from '../extensions/guard.js';

export type BookTextReadDeps = Pick<
  McpToolDeps,
  'listBooks' | 'getBookRawText' | 'listBookPages' | 'listBookChapters' | 'listTranscriptSegments' | 'getTranscribeState'
>;

/** 换成读文字版（path 是文字版的绝对路径，note 放在返回最前面），或者直接回一句话 */
export type BookTextRedirect =
  | { kind: 'text'; path: string; note: string }
  | { kind: 'message'; text: string };

export interface BookTextReader {
  /** 绝对路径是 wiki 里的 PDF / EPUB / 音视频就给出该怎么读；其余文件返回 null（照旧交给 Pi 的 read） */
  resolve(absolutePath: string): Promise<BookTextRedirect | null>;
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

export function createBookTextReader(opts: { wikiRoot: string; deps: BookTextReadDeps; lang: McpUiLanguage }): BookTextReader {
  const { deps, lang } = opts;
  const root = realPathLoose(opts.wikiRoot);
  const source = bookTextSourceFromDeps(deps);
  return {
    async resolve(absolutePath) {
      const format = formatOfExt(absolutePath);
      if (!format) return null;
      const target = realPathLoose(absolutePath);
      if (!isInside(target, root)) return null;
      const rel = relative(root, target).split(sep).join('/').normalize('NFC');
      const book = bookByPath(rel, await deps.listBooks());
      if (!book || book.format !== format) return { kind: 'message', text: notRegistered(rel, lang) };

      const path = bookTextPath(root, book.id);
      if (await hasBookText(root, book.id)) return { kind: 'text', path, note: textNote(book, lang) };
      const outcome = await bookTextOutcome(source, book.id, { lang });
      if ('skip' in outcome) return { kind: 'message', text: await skipMessage(book, outcome.skip, deps, lang) };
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
