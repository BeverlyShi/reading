/**
 * tools/transcribeMedia.ts — transcribe_media 的工具语义层：给一份音视频提取文字（用户自付费的转写）。
 *
 * 调用即返回、不等结果：转写在 app 的后台跑（bookStore.runTranscription），几分钟后用 browse_topics 读，
 * 或再调本工具查状态。所有读写走 deps（startTranscription / getTranscribeState / getTranscribeProgress），
 * 不碰 app 的 store；整件只在 app 侧跑，无头侧由 appBridge 整件转发。
 *
 * 找那份音视频：path（wiki 里的路径，内置助手从 ls 看到的）或 book_id（短 ID，外部 Claude 从 browse_topics 抄的），
 * 至少给一个。路径按资料记录的 relPath（books.rel_path）对：网页、转写稿这类资料的 relPath 是生成的 .md，
 * 所以音视频文件本身的路径再按「同一文件夹、同名 .md」认一次；wiki 根下的绝对路径按 relPath 是它的结尾认。
 *
 * 五种结局：书不存在或不是音视频（报错）/ 已转写（给时长、句数与开头几句）/ 转写中（不要重复提交）/
 * 没填百炼 Key（报错，请用户去设置里填）/ 已开始转写（带预估费用与服务名）。失败过的书再调就重新开始。
 */

import { asString, boolArg } from './args.js';
import { bookById, bookShortId } from './browseTopics.js';
import { pick } from './lang.js';
import { normalizePath } from './resolveEntry.js';
import {
  formatClock, formatTranscriptLines, transcriptDurationMs, transcriptStatus, withTranscribeStates,
  TRANSCRIPT_STATUS_LABEL,
} from './transcript.js';
import { McpToolError, type McpBook, type McpToolDeps, type McpUiLanguage } from './types.js';
import { TRANSCRIBE_EST_CNY_PER_HOUR, TRANSCRIBE_SERVICE_LABEL, estimateCostCny } from '../transcribe/index.js';

/** 已转写时预览开头几句 */
const PREVIEW_LINES = 3;

function notFound(ref: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `没有 book_id 为「${ref}」的资料。改传 path（它在 wiki 里的路径，从主题开始写），或从资料清单里原样抄它的短 ID（b_ 开头）。`,
    en: `No source has book_id "${ref}". Pass path instead (its path in the wiki, starting from the Topic), or copy its short ID (starting with b_) exactly from a list of Sources.`,
  }));
}

/**
 * 视频网站：从这些网址导进来的资料是网页记录（标题、简介），app 转写不了，自己去下载又会被网站拦。
 * YouTube 不在里面：YouTube 视频导进来就是音视频资料，app 自己先拿字幕、没有再下音频转写。
 */
const VIDEO_SITES = /(^|\.)(bilibili\.com|b23\.tv|vimeo\.com|douyin\.com|tiktok\.com)$/i;

function videoSiteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return VIDEO_SITES.test(host) ? host.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

function notMedia(book: McpBook, lang: McpUiLanguage): McpToolError {
  const site = videoSiteOf(book.sourceUrl);
  if (site) {
    // 2026-11-22 测评：模型拿到「不是音视频」后自己装 yt-dlp、换十来种客户端绕 YouTube 的人机验证，3 分钟一无所获
    return new McpToolError(pick(lang, {
      zh: `「${book.title}」是从 ${site} 导进来的网页记录（只有标题和简介），app 现在转写不了它的视频。不要自己去下载音视频，也不要换工具、换客户端或用镜像站绕过网站的验证；直接告诉用户：这条转写不了，原因是它在库里是网页记录。用户手上有这期的音视频文件的话，可以把文件导进主题再转写。`,
      en: `"${book.title}" was imported from ${site} as a web page record (title and description only), so the app cannot transcribe its video. Don't download the audio or video yourself, and don't switch tools, clients or mirror sites to get past the site's checks; tell the user plainly that it can't be transcribed because it is stored as a web page. If they have the audio or video file, they can import that file into the Topic and transcribe it.`,
    }));
  }
  return new McpToolError(pick(lang, {
    zh: `「${book.title}」不是音视频，不用转写，直接读它的正文。`,
    en: `"${book.title}" is not audio or video, so there is nothing to transcribe; read its text directly.`,
  }));
}

function missingKey(lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: '还没填百炼 API Key，转写开不了。请用户在 app 的设置里填好阿里云百炼的 API Key 后再说；不要反复重试。',
    en: 'No Alibaba Model Studio (Bailian) API key has been set, so transcription cannot start. Ask the user to enter '
      + 'it in the app settings first; do not keep retrying.',
  }));
}

function pathNotFound(raw: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `wiki 里没有路径为「${raw}」的资料。路径从主题开始写（如「播客/第265期.mp3」），先看一下那个文件夹里有哪些文件，把文件名原样抄过来。`,
    en: `No source in the wiki has the path "${raw}". Write the path starting from the Topic (e.g. "播客/第265期.mp3"); `
      + 'check which files that folder has and copy the file name exactly.',
  }));
}

const withoutExt = (rel: string) => rel.replace(/\.[^./]+$/, '');

/** 文字稿落在哪个文件（资料的 relPath，转写稿 .md）：返回里带上，两边都能照路径去读 */
const transcriptPath = (book: McpBook) => (book.relPath ? { path: book.relPath } : {});

/**
 * 按路径找资料：relPath 对上、或音视频文件与转写稿「同一文件夹同名」对上；绝对路径（或带了多余前缀的）
 * 按 relPath 是它的结尾认。找不到返回 null。
 */
export function bookByPath(raw: string, books: readonly McpBook[]): McpBook | null {
  const absolute = /^([\\/]|[A-Za-z]:[\\/])/.test(raw.trim());
  const rel = normalizePath(raw);
  if (!rel) return null;
  // 长的排前面：绝对路径按结尾认时，取对上最长的那一个
  const located = books.filter(book => book.relPath).sort((a, b) => b.relPath!.length - a.relPath!.length);
  const matches = (target: string) => {
    if (!absolute) return located.find(book => book.relPath === target);
    // 绝对路径：在路径段的边界上以 relPath 结尾
    return located.find(book => target === book.relPath || target.endsWith(`/${book.relPath}`));
  };
  return matches(rel) ?? (/\.md$/i.test(rel) ? null : matches(`${withoutExt(rel)}.md`)) ?? null;
}

function resolveBook(ref: string, books: readonly McpBook[], lang: McpUiLanguage): McpBook {
  const exact = books.find(book => book.id === ref);
  if (exact) return exact;
  const hit = bookById(ref, books, lang);
  if (!hit) throw notFound(ref, lang);
  return hit;
}

async function transcribingReply(book: McpBook, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const stage = deps.getTranscribeProgress ? await deps.getTranscribeProgress(book.id).catch(() => null) : null;
  return {
    book_id: bookShortId(book.id),
    title: book.title,
    ...transcriptPath(book),
    status: pick(lang, TRANSCRIPT_STATUS_LABEL.transcribing),
    ...(stage ? { stage } : {}),
    note: pick(lang, {
      zh: '这份正在转写，不要重复提交。告诉用户几分钟后再看；之后读它的文字稿（path），或再调一次本工具查状态。',
      en: 'This one is being transcribed; do not submit it again. Tell the user to check back in a few minutes; then read '
        + 'its transcript (path), or call this tool again to check the status.',
    }),
  };
}

async function readyReply(book: McpBook, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const segments = deps.listTranscriptSegments ? await deps.listTranscriptSegments(book.id).catch(() => []) : [];
  const duration = transcriptDurationMs(segments);
  const id = bookShortId(book.id);
  return {
    book_id: id,
    title: book.title,
    ...transcriptPath(book),
    status: pick(lang, TRANSCRIPT_STATUS_LABEL.ready),
    ...(duration > 0 ? { duration: formatClock(duration) } : {}),
    ...(segments.length > 0 ? { sentences: segments.length } : {}),
    ...(segments.length > 0 ? { preview: formatTranscriptLines(segments.slice(0, PREVIEW_LINES), lang) } : {}),
    note: pick(lang, {
      zh: `这份已经转写过了，不用再转，直接读它的文字稿（${book.relPath ? `path="${book.relPath}"` : `短 ID ${id}`}）；用户明确要重新转写才传 force: true（会重新计费）。`,
      en: `This one has already been transcribed; no need to do it again. Read its transcript directly `
        + `(${book.relPath ? `path="${book.relPath}"` : `short ID ${id}`}). Only pass force: true if the user explicitly wants it redone (it is billed again).`,
    }),
  };
}

function startedReply(
  book: McpBook,
  durationMs: number | undefined,
  truncation: { declaredMs: number; actualMs: number } | undefined,
  lang: McpUiLanguage,
): unknown {
  const known = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0;
  return {
    book_id: bookShortId(book.id),
    title: book.title,
    ...transcriptPath(book),
    status: pick(lang, { zh: '已开始转写', en: 'Transcription started' }),
    ...(known ? { duration: formatClock(durationMs) } : {}),
    estimated_cost: known
      ? pick(lang, { zh: `约 ¥${estimateCostCny(durationMs).toFixed(1)}`, en: `about ¥${estimateCostCny(durationMs).toFixed(1)}` })
      : pick(lang, {
        zh: `时长未知，按每小时约 ¥${TRANSCRIBE_EST_CNY_PER_HOUR} 计`,
        en: `duration unknown; about ¥${TRANSCRIBE_EST_CNY_PER_HOUR} per hour`,
      }),
    service: pick(lang, TRANSCRIBE_SERVICE_LABEL),
    ...(truncation ? {
      warning: pick(lang, {
        zh: `这个文件不完整：文件信息写的是 ${formatClock(truncation.declaredMs)}，实际只有 ${formatClock(truncation.actualMs)} 的音频，转写只会得到这部分。请告诉用户，要完整内容得重新下载这个文件。`,
        en: `This file is incomplete: its header says ${formatClock(truncation.declaredMs)}, but it holds only ${formatClock(truncation.actualMs)} of audio, `
          + 'so only that part will be transcribed. Tell the user they need to download the file again to get the full content.',
      }),
    } : {}),
    note: pick(lang, {
      zh: '转写在 app 后台进行，不用等。告诉用户几分钟后再看；之后读它的文字稿（path），或再调一次本工具查状态；不要重复提交。',
      en: 'Transcription runs in the background in the app; no need to wait. Tell the user to check back in a few minutes; '
        + 'then read its transcript (path), or call this tool again to check the status; do not submit it again.',
    }),
  };
}

export async function transcribeMedia(
  args: Record<string, unknown>,
  deps: McpToolDeps,
  langArg?: McpUiLanguage,
): Promise<unknown> {
  const lang = langArg ?? await deps.uiLanguage();
  const path = asString(args.path).trim();
  const ref = asString(args.book_id ?? args.bookId).trim();
  if (!ref && !path) {
    throw new McpToolError(pick(lang, {
      zh: '缺少 path 或 book_id 参数：传那份音视频在 wiki 里的路径（从主题开始写），或它的短 ID（b_ 开头），至少给一个。',
      en: 'Missing path or book_id: pass the path of the audio / video in the wiki (starting from the Topic) or its short ID '
        + '(starting with b_); at least one of them.',
    }));
  }
  const force = boolArg(args.force);
  const cleanup = args.cleanup === undefined || args.cleanup === null ? undefined : boolArg(args.cleanup);

  const books = await deps.listBooks();
  let found: McpBook;
  if (path) {
    const hit = bookByPath(path, books);
    if (!hit) {
      if (!ref) throw pathNotFound(path, lang);
      found = resolveBook(ref, books, lang);
    } else {
      found = hit;
    }
  } else {
    found = resolveBook(ref, books, lang);
  }
  const [book] = await withTranscribeStates([found], deps);
  const status = transcriptStatus(book);
  if (!status) throw notMedia(book, lang);
  if (status === 'transcribing') return transcribingReply(book, deps, lang);
  if (status === 'ready' && !force) return readyReply(book, deps, lang);

  if (!deps.startTranscription) {
    throw new McpToolError(pick(lang, {
      zh: '转写要由 app 来跑，这一侧开不了。请让用户打开深读 app 后重试。',
      en: 'Transcription has to run in the app and cannot start from here. Ask the user to open ReadingWiki and try again.',
    }));
  }
  const result = await deps.startTranscription(book.id, { ...(cleanup === undefined ? {} : { cleanup }), force });
  if (result.started) return startedReply(book, result.durationMs, result.truncation, lang);
  switch (result.reason) {
    case 'missing_key': throw missingKey(lang);
    case 'already_running': return transcribingReply(book, deps, lang);
    case 'not_media': throw notMedia(book, lang);
    default: throw ref ? notFound(ref, lang) : pathNotFound(path, lang);
  }
}
