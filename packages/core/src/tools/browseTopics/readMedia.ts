/** browse_topics · read 的媒体部分：图片、照片集与 PDF（按页读、无字页转图），以及盘上有库里没有的文件卡片。 */

import { asString } from '../args.js';
import { pick, type Bilingual } from '../lang.js';
import { parentDir, baseName } from '../resolveEntry.js';
import { localMinute } from '../pickNamed.js';
import { paginateText } from '../truncate.js';
import {
  McpToolError, type McpBook, type McpToolDeps, type McpUiLanguage, type McpToolImage, type McpBookPage,
  type McpWikiEntry,
} from '../types.js';
import {
  bookShortId, bookPages, pageRanges, pageMark, pagedText, RAW_DEFAULT_CHARS, RAW_MAX_CHARS, parsePagesArg,
  PDF_PAGES_MAX, BOOK_KIND, BOOK_TYPE_LABEL, humanSize, localDay,
} from './shared.js';

// ── read：图片与 PDF ───────────────────────────────────────────────────────

/** 给模型看的图一律缩到这个长边（约 1500 token 一张） */
const IMAGE_EDGE = 1024;
/** PDF 一次最多附几张无字页的图 */
const PDF_IMAGES_MAX = 4;

/** 本期不批量看图：用户要一次理解很多张时直接说明 */
const NO_BATCH_IMAGES: Bilingual = {
  zh: '一次 read 只看一张图；本期不支持一次理解很多张图片，用户要这样做时直接说明本期不支持，以后会有专门的工具。',
  en: 'One read views one image. Understanding many images at once is not supported in this version; if the user asks for that, '
    + 'say plainly that it is not supported yet and a dedicated tool will come later.',
};

/** 照片集里算作照片的文件 */
const PHOTO_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|heic|heif|tiff?|dng|cr2|cr3|nef|arw|raf|orf|rw2)$/i;

/** 读一张图片资料：卡片加宽高与拍摄时间，附一张长边 1024 的图；app 没开或转不出来只给卡片 */
export async function readImageBook(
  book: McpBook,
  head: { card: Record<string, unknown> } & Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  if (!deps.readImagePreview) {
    return {
      ...head,
      note: pick(lang, {
        zh: '这是图片。看图要 Reading app 开着（图片由 app 转换），这一次只给文件卡片；请用户打开 app 后再读。不要编图片里的内容。',
        en: 'This is an image. Viewing it needs the Reading app running (the app converts the image); only the file card is given this time. '
          + 'Ask the user to open the app and read again. Do not make up what it shows.',
      }),
    };
  }
  const preview = await deps.readImagePreview(book.id, IMAGE_EDGE).catch(() => null);
  if (!preview) {
    return {
      ...head,
      note: pick(lang, {
        zh: '这张图片转换失败（文件可能不在了，或格式读不了），这一次只给文件卡片。如实告诉用户，不要编图片里的内容。',
        en: 'This image could not be converted (the file may be missing or the format unreadable); only the file card is given this time. '
          + 'Tell the user plainly; do not make up what it shows.',
      }),
    };
  }
  const card = {
    ...head.card,
    width: preview.width,
    height: preview.height,
    ...(preview.taken && Number.isFinite(preview.taken) ? { taken: localMinute(preview.taken) } : {}),
  };
  const images: McpToolImage[] = [{ mime: preview.mime, data: preview.data }];
  return {
    ...head,
    card,
    note: `${pick(lang, {
      zh: `附上了这张图（长边缩到 ${IMAGE_EDGE} 像素）。`,
      en: `The image is attached (long edge scaled to ${IMAGE_EDGE} px). `,
    })}${pick(lang, NO_BATCH_IMAGES)}`,
    images,
  };
}

/** 读照片集：本期只给卡片与里面有几张，不附图 */
export async function readPhotosBook(
  book: McpBook,
  head: { card: Record<string, unknown> } & Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const entries = book.relPath && deps.listWikiEntries
    ? await deps.listWikiEntries(book.relPath, true).catch(() => null)
    : null;
  const count = entries ? entries.filter(entry => !entry.isDir && PHOTO_EXT.test(entry.rel)).length : null;
  return {
    ...head,
    card: { ...head.card, ...(count !== null ? { photo_count: count } : {}) },
    note: pick(lang, {
      zh: '这是照片集，这一次只给文件卡片和里面有几张照片。本期不支持一次理解很多张图片，用户要这样做时直接说明本期不支持，以后会有专门的工具。不要编照片里的内容。',
      en: 'This is a photo collection; only the file card and the number of photos are given. Understanding many images at once is not '
        + 'supported in this version; if the user asks for that, say plainly that it is not supported yet and a dedicated tool will come later. '
        + 'Do not make up what the photos show.',
    }),
  };
}

/** read(pages) / 全文的「接着按页读」示例：有路径给路径，没有给短 ID（path 也认短 ID） */
const pagesCall = (book: McpBook, pages: string) =>
  JSON.stringify({ action: 'read', path: book.relPath || bookShortId(book.id), pages });

/**
 * 读 PDF：卡片加页数与没字的页；传了 pages 按页读（没字的页转成图附上，最多 4 张），没传按带页码标记的全文分页读。
 * 还没存逐页文字（存量还在补抽）返回 null，交回按 content_raw 读的老路
 */
export async function readPdf(
  book: McpBook,
  head: { card: Record<string, unknown> } & Record<string, unknown>,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown | null> {
  const pagesArg = asString(args.pages).trim();
  const pages = await bookPages(book, deps);
  if (pages.length === 0) {
    if (!pagesArg) return null;
    throw new McpToolError(pick(lang, {
      zh: '这份 PDF 的逐页文字还没准备好（app 在后台给以前导入的 PDF 补抽），这一次按页读不了。先不传 pages 读全文，稍后再按页读。',
      en: 'The per-page text of this PDF is not ready yet (the app is re-extracting PDFs imported earlier in the background), so it cannot be '
        + 'read by page this time. Read it without pages for now, and read by page later.',
    }));
  }
  const blank = pages.filter(page => !page.hasText).map(page => page.page);
  const base = {
    ...head,
    card: { ...head.card, page_count: pages.length, ...(blank.length ? { pages_without_text: pageRanges(blank) } : {}) },
  };
  const sep = pick(lang, { zh: '', en: ' ' });
  const citeNote = pick(lang, {
    zh: `每页前面标着 ${pageMark(1, lang).replace('1', 'n')}；引用 PDF 的内容时写上页码。`,
    en: `Each page starts with ${pageMark(1, lang).replace('1', 'n')}; cite page numbers when quoting a PDF.`,
  });

  if (pagesArg) return readPdfPages(book, base, pages, pagesArg, deps, lang, citeNote);

  if (blank.length === pages.length) {
    return {
      ...base,
      status: pick(lang, { zh: '没有文字层', en: 'No text layer' }),
      note: pick(lang, {
        zh: `这份 PDF 全书没有文字层（多半是扫描版），读不到文字。用 pages 参数按页看图，每次最多 ${PDF_IMAGES_MAX} 页给图，例如 ${pagesCall(book, `1-${Math.min(PDF_IMAGES_MAX, pages.length)}`)}。`,
        en: `This PDF has no text layer at all (most likely a scan), so there is no text to read. Use the pages parameter to view pages as images, `
          + `up to ${PDF_IMAGES_MAX} images per call, e.g. ${pagesCall(book, `1-${Math.min(PDF_IMAGES_MAX, pages.length)}`)}.`,
      }),
    };
  }

  const paged = pagedText(pages, lang);
  const page = paginateText(
    paged.text,
    { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
    { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
    lang,
  );
  const blankNote = blank.length
    ? pick(lang, {
      zh: `第 ${pageRanges(blank)} 页没有文字；要看这几页用 pages 参数读，会附上页面图片，例如 ${pagesCall(book, String(blank[0]))}。`,
      en: `Pages ${pageRanges(blank)} have no text; to see them read with the pages parameter and the page images are attached, e.g. ${pagesCall(book, String(blank[0]))}.`,
    })
    : '';
  return { ...base, ...page, note: [citeNote, blankNote, page.note].filter(Boolean).join(sep) };
}

/** read(pages)：这些页的文字，每页带页码标记；没字的页转成图附上（最多 4 张），其余说清怎么接着要 */
async function readPdfPages(
  book: McpBook,
  base: Record<string, unknown>,
  pages: readonly McpBookPage[],
  pagesArg: string,
  deps: McpToolDeps,
  lang: McpUiLanguage,
  citeNote: string,
): Promise<unknown> {
  const wanted = parsePagesArg(pagesArg, pages.length, lang);
  const byNumber = new Map(pages.map(page => [page.page, page]));
  const sections: string[] = [];
  const images: McpToolImage[] = [];
  const imaged: number[] = [];
  const waiting: number[] = [];
  const failed: number[] = [];
  const appOff: number[] = [];
  for (const n of wanted.pages) {
    const page = byNumber.get(n);
    const mark = pageMark(n, lang);
    if (page?.hasText) {
      sections.push(`${mark}\n${page.text}`);
      continue;
    }
    let line: string;
    if (!deps.renderPdfPage) {
      appOff.push(n);
      line = pick(lang, { zh: '（这一页没有文字；转成图片要 app 开着）', en: '(no text on this page; turning it into an image needs the app)' });
    } else if (images.length >= PDF_IMAGES_MAX) {
      waiting.push(n);
      line = pick(lang, { zh: '（这一页没有文字，这次没给图，见 note）', en: '(no text on this page; no image this time, see note)' });
    } else {
      const image = await deps.renderPdfPage(book.id, n, IMAGE_EDGE).catch(() => null);
      if (image) {
        images.push({ mime: image.mime, data: image.data });
        imaged.push(n);
        line = pick(lang, { zh: `（这一页没有文字，见附图第 ${images.length} 张）`, en: `(no text on this page; see attached image ${images.length})` });
      } else {
        failed.push(n);
        line = pick(lang, { zh: '（这一页没有文字，转图片失败）', en: '(no text on this page; turning it into an image failed)' });
      }
    }
    sections.push(`${mark}\n${line}`);
  }

  const notes: string[] = [citeNote];
  if (imaged.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(imaged)} 页没有文字，按页码顺序附上了这几页的图片。`,
      en: `Pages ${pageRanges(imaged)} have no text; their images are attached in page order.`,
    }));
  }
  if (waiting.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(waiting)} 页也没有文字，一次最多给 ${PDF_IMAGES_MAX} 张图，这几页这次没给；接着看用 ${pagesCall(book, pageRanges(waiting).replace(/ /g, ''))}。`,
      en: `Pages ${pageRanges(waiting)} have no text either; at most ${PDF_IMAGES_MAX} images are given per call, so these got none this time. `
        + `To see them, call ${pagesCall(book, pageRanges(waiting).replace(/ /g, ''))}.`,
    }));
  }
  if (failed.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(failed)} 页转图片失败，看不到内容。如实告诉用户，不要编。`,
      en: `Pages ${pageRanges(failed)} could not be turned into images, so their content is unavailable. Tell the user plainly; do not make it up.`,
    }));
  }
  if (appOff.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(appOff)} 页没有文字，转成图片要 Reading app 开着；请用户打开 app 后再读这几页。`,
      en: `Pages ${pageRanges(appOff)} have no text, and turning them into images needs the Reading app running; ask the user to open it and read these pages again.`,
    }));
  }
  if (wanted.rest.length) {
    const next = pageRanges(wanted.rest).replace(/ /g, '');
    notes.push(pick(lang, {
      zh: `一次最多读 ${PDF_PAGES_MAX} 页，这次读了第 ${pageRanges(wanted.pages)} 页；接着读用 ${pagesCall(book, next)}。`,
      en: `At most ${PDF_PAGES_MAX} pages per call; this time pages ${pageRanges(wanted.pages)} were read. To continue, call ${pagesCall(book, next)}.`,
    }));
  }
  if (wanted.outside) {
    notes.push(pick(lang, {
      zh: `这份 PDF 只有 ${pages.length} 页，超出的页码略过了。`,
      en: `This PDF has only ${pages.length} pages; page numbers outside that were skipped.`,
    }));
  }
  return {
    ...base,
    pages: pageRanges(wanted.pages),
    text: sections.join('\n\n'),
    note: notes.join(pick(lang, { zh: '', en: ' ' })),
    ...(images.length ? { images } : {}),
  };
}

/** 盘上有、库里没有的文件：只有卡片 */
export async function fileCard(rel: string, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const listed = deps.listWikiEntries
    ? await deps.listWikiEntries(parentDir(rel), false).catch(() => [] as McpWikiEntry[])
    : [];
  const hit = listed.find(entry => entry.rel === rel);
  return {
    card: {
      name: baseName(rel),
      path: rel,
      type: BOOK_KIND,
      format: pick(lang, BOOK_TYPE_LABEL.file),
      ...(hit && hit.size !== null ? { size: humanSize(hit.size) } : {}),
      ...(localDay(hit?.mtimeMs) ? { updated: localDay(hit?.mtimeMs) } : {}),
    },
    note: pick(lang, {
      zh: '这个文件不在资料库里（没有短 ID），app 读不了它的内容，只有文件卡片。如实告诉用户，不要编内容。',
      en: 'This file is not in the library (it has no short ID) and the app cannot read its contents; there is only the file card. Tell the user plainly; do not make up content.',
    }),
  };
}
