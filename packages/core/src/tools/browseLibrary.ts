/**
 * tools/browseLibrary.ts — browse_library 的工具语义层：MCP 唯一的读入口。
 *
 * 一件工具三档钻取，靠传哪个参数区分：不传参 = 主题总览、传 topic_id = 该主题的书单、
 * 传 book_id = 这本书的原文。search_library / read_source_context 下架之后，「读到正文」
 * 这件事全靠第 3 档，所以它**直接读 content_raw 的纯文本**，绕开 paragraph_chunks 与
 * 索引产物——索引没建好（现在新书都建不了）也照样读得到。
 *
 * 纯查表，无 AI 环节。
 *
 * 工具面 V2（2026-09-21）已把 browse_library 从对外清单下架，取代它的是四档的 browse_topics；
 * 这份实现原样留着，批 2 拼 browse_topics 时复用。
 */

import { asString, isoTime } from './args.js';
import { paginateText } from './truncate.js';
import { McpToolError, type McpBook, type McpTopic, type McpToolDeps } from './types.js';

/** 第 3 档单次返回的正文上限：默认一次给两万字，模型要更多就翻页，不一口气把整本书灌回去 */
const RAW_DEFAULT_CHARS = 20_000;
const RAW_MAX_CHARS = 50_000;

/** 未归类那一档的伪 topic_id：books.topic_id 为空的那些书 */
const UNCATEGORIZED = 'uncategorized';
const UNCATEGORIZED_NAME = '未归类';

/** 书的内容状态：只有「能不能读」这一个语义，索引状态已随 search_library 一并下架 */
const STATUS_OK = '正常';
const STATUS_TRANSCRIBING = '转写中';
const STATUS_NO_TEXT = '无可读原文';

/** 转写类的书没落转写句 = 还在转写，读不到正文（同书架卡片「待解析」的口径） */
function bookStatus(book: McpBook): string {
  if (book.format === 'transcript' && !book.transcriptReady) return STATUS_TRANSCRIBING;
  return STATUS_OK;
}

interface BookView {
  book_id: string;
  title: string;
  author?: string;
  type: string;
  source_url?: string;
  imported_at?: string;
  status: string;
}

function bookView(book: McpBook): BookView {
  return {
    book_id: book.id,
    title: book.title,
    ...(book.author ? { author: book.author } : {}),
    type: book.format,
    ...(book.sourceUrl ? { source_url: book.sourceUrl } : {}),
    ...(isoTime(book.createdAt) ? { imported_at: isoTime(book.createdAt) } : {}),
    status: bookStatus(book),
  };
}

const byNewest = (a: McpBook, b: McpBook) => (b.createdAt ?? 0) - (a.createdAt ?? 0);

/**
 * content_raw 里文章类存的是 HTML（bookService 原样落库），直接透出去等于拿标签填满
 * 模型的字符预算。这里剥成纯文本：node 与浏览器都跑得到的正则版，DOMParser 只有 app 侧有。
 */
function toPlainText(raw: string): string {
  if (!raw.trimStart().startsWith('<')) return raw.trim();
  return raw
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 第 3 档：读一本书的原文（分页靠 offset / max_chars，读没读完看 has_more） */
async function readBook(
  bookId: string,
  args: Record<string, unknown>,
  books: readonly McpBook[],
  deps: McpToolDeps,
): Promise<unknown> {
  const book = books.find(item => item.id === bookId);
  if (!book) {
    throw new McpToolError(
      `没有 id 为「${bookId}」的书。先不带参数调一次 browse_library 看主题总览、`
      + '再传 topic_id 列书单，然后原样抄那里的 book_id。',
    );
  }

  const head = bookView(book);
  if (head.status === STATUS_TRANSCRIBING) {
    return {
      ...head,
      note: '这本还在转写中，现在读不到正文。如实告诉用户等转写完成后再查，不要编内容。',
    };
  }

  const text = toPlainText(await deps.getBookRawText(bookId));
  if (!text) {
    return {
      ...head,
      status: STATUS_NO_TEXT,
      note: '这本书没有存成可直接读取的纯文本（EPUB 这类要在 app 内阅读），本工具读不到它的正文。',
    };
  }

  return {
    ...head,
    ...paginateText(
      text,
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
    ),
  };
}

/**
 * 逛书库的三档钻取：主题总览 → 主题下的书单 → 一本书的原文。
 * 两个 id 同时传时 book_id 优先（读原文是更具体的那个意图），schema 里已写明。
 */
export async function browseLibrary(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const bookId = asString(args.book_id ?? args.bookId).trim();
  const topicId = asString(args.topic_id ?? args.topicId).trim();

  const books = await deps.listBooks();
  if (bookId) return readBook(bookId, args, books, deps);

  // 第 2 档：列某个主题（含未归类那一档）下的书
  if (topicId) {
    const topics = await deps.listTopics();
    const isUncategorized = topicId === UNCATEGORIZED;
    const topic: McpTopic | undefined = topics.find(item => item.id === topicId);
    if (!isUncategorized && !topic) {
      throw new McpToolError(
        `没有 id 为「${topicId}」的主题。先不带参数调一次 browse_library 看主题总览，`
        + `再原样抄 topic_id（未归类的书传 "${UNCATEGORIZED}"）。`,
      );
    }
    const picked = books
      .filter(book => (isUncategorized ? !book.topicId : book.topicId === topicId))
      .sort(byNewest);
    return {
      topic_id: topicId,
      topic_name: isUncategorized ? UNCATEGORIZED_NAME : topic!.name,
      book_count: picked.length,
      books: picked.map(bookView),
      note: '要读某一本的正文，把它的 book_id 传给 browse_library。',
    };
  }

  // 第 1 档：主题总览，回答「我库里有什么」
  const topics = await deps.listTopics();
  const counts = new Map<string, number>();
  for (const book of books) {
    if (book.topicId) counts.set(book.topicId, (counts.get(book.topicId) ?? 0) + 1);
  }
  return {
    total_books: books.length,
    topics: topics.map(topic => ({
      topic_id: topic.id,
      name: topic.name,
      books: counts.get(topic.id) ?? 0,
    })),
    uncategorized: {
      topic_id: UNCATEGORIZED,
      name: UNCATEGORIZED_NAME,
      books: books.filter(book => !book.topicId).length,
    },
    note: '传 topic_id 列该主题下的书，再传 book_id 读那本书的原文。',
  };
}
