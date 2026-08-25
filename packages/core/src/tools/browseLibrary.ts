/**
 * tools/browseLibrary.ts — browse_library 的工具语义层。
 *
 * 取代原来的 list_books：书架不是一张平铺的书单，主题才是用户组织内容的方式，所以
 * 「库里有什么」的默认答案是**主题总览 + 最近导入的书**，而不是最近 20 本书。
 *
 * 纯查表，无 AI 环节：主题、书、索引进度三张表拉回来在内存里拼，一次调用一趟取数。
 */

import { asString, countArg, isoTime } from './args.js';
import { INDEX_STATE_LABEL, indexStateMap } from './indexState.js';
import { matchBooks } from './matchBooks.js';
import { McpToolError, type McpBook, type McpTopic, type McpToolDeps } from './types.js';

/** 书目列表的默认 / 最大条数：书架可能几百本，全列回去等于把书架灌进 Claude 的上下文 */
const BROWSE_DEFAULT = 20;
const BROWSE_MAX = 50;

/** 主题总览里附带的最近导入书数：只是给个「最近在读什么」的锚，不是完整书单 */
const RECENT_BOOKS = 10;

interface BookView {
  book_id: string;
  title: string;
  author?: string;
  type: string;
  topic: string | null;
  source_url?: string;
  imported_at?: string;
  index_status: string;
}

function bookView(
  book: McpBook,
  topicNames: Map<string, string>,
  states: Map<string, string>,
): BookView {
  return {
    book_id: book.id,
    title: book.title,
    ...(book.author ? { author: book.author } : {}),
    type: book.format,
    topic: (book.topicId && topicNames.get(book.topicId)) || null,
    ...(book.sourceUrl ? { source_url: book.sourceUrl } : {}),
    ...(isoTime(book.createdAt) ? { imported_at: isoTime(book.createdAt) } : {}),
    index_status: states.get(book.id) ?? INDEX_STATE_LABEL.indexing,
  };
}

const byNewest = (a: McpBook, b: McpBook) => (b.createdAt ?? 0) - (a.createdAt ?? 0);

/**
 * 主题名的宽松包含匹配：用户点名主题时给的多半是简称（「压力管理」之于「压力管理与神经健康」），
 * 也可能顺手多说几个字，所以两个方向的包含都算命中——宁可多给几个候选，也别逼模型回头拉全量总览。
 */
function matchTopics(query: string, topics: readonly McpTopic[]): McpTopic[] {
  const needle = query.toLowerCase().trim();
  if (!needle) return [];
  return topics.filter(topic => {
    const name = topic.name.toLowerCase().trim();
    return name.length > 0 && (name.includes(needle) || needle.includes(name));
  });
}

/**
 * 逛书库：不带参数给主题总览，带 topic_id / query 给筛过的书单。
 * 两个筛子可以叠（某主题下再按书名找），互不冲突。
 * 单独给 query 时它同时撞主题名，命中的主题走 matched_topics 回去（唯一命中直接摊开书单）。
 */
export async function browseLibrary(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const topicId = asString(args.topic_id ?? args.topicId).trim();
  const query = asString(args.query).trim();
  const limit = countArg(args.limit, BROWSE_DEFAULT, BROWSE_MAX);

  const [books, topics, statuses] = await Promise.all([
    deps.listBooks(),
    deps.listTopics(),
    deps.listIndexStatus(),
  ]);
  const topicNames = new Map(topics.map(topic => [topic.id, topic.name]));
  const states = new Map(
    [...indexStateMap(statuses)].map(([id, state]) => [id, INDEX_STATE_LABEL[state]]),
  );
  const view = (book: McpBook) => bookView(book, topicNames, states);

  const counts = new Map<string, number>();
  for (const book of books) {
    if (book.topicId) counts.set(book.topicId, (counts.get(book.topicId) ?? 0) + 1);
  }
  const topicHit = (topic: McpTopic) => ({
    topic_id: topic.id,
    name: topic.name,
    books: counts.get(topic.id) ?? 0,
  });

  // 一个筛子都没有：主题总览 + 最近导入的几本，回答「我库里有什么」
  if (!topicId && !query) {
    return {
      total_books: books.length,
      topics: topics.map(topic => ({
        topic_id: topic.id,
        name: topic.name,
        ...(topic.summary ? { summary: topic.summary } : {}),
        books: counts.get(topic.id) ?? 0,
        source: topic.source,
      })),
      uncategorized_books: books.filter(book => !book.topicId).length,
      recent_books: [...books].sort(byNewest).slice(0, Math.min(limit, RECENT_BOOKS)).map(view),
    };
  }

  let picked = [...books].sort(byNewest);
  let topicName: string | undefined;
  if (topicId) {
    topicName = topicNames.get(topicId);
    if (!topicName) {
      throw new McpToolError(
        `没有 id 为「${topicId}」的主题。先不带参数调一次 browse_library 看主题总览，再原样抄 topic_id。`,
      );
    }
    picked = picked.filter(book => book.topicId === topicId);
  }
  let matchedTopics: McpTopic[] = [];
  if (query) {
    const hits = new Set(
      matchBooks(query, picked.map(book => ({
        bookId: book.id,
        title: book.title,
        ...(book.author ? { author: book.author } : {}),
      }))).map(hit => hit.bookId),
    );
    const bookHits = picked.filter(book => hits.has(book.id));
    // 已经限定了主题，query 就只是主题内的书名筛子，不再拿它去撞主题名
    if (!topicId) matchedTopics = matchTopics(query, topics);

    // query 指向唯一一个主题、又一本书都没撞上：用户多半在用主题名点名，
    // 直接当成传了这个 topic_id 把书单摊开，省掉「先拿 id 再调一次」那一轮
    if (matchedTopics.length === 1 && bookHits.length === 0) {
      const only = matchedTopics[0]!;
      const inTopic = picked.filter(book => book.topicId === only.id);
      return {
        total_books: books.length,
        topic_id: only.id,
        topic_name: only.name,
        query,
        matched_topics: matchedTopics.map(topicHit),
        matched: inTopic.length,
        books: inTopic.slice(0, limit).map(view),
      };
    }
    picked = bookHits;
  }

  return {
    total_books: books.length,
    ...(topicId ? { topic_id: topicId, topic_name: topicName } : {}),
    ...(query ? { query } : {}),
    ...(matchedTopics.length > 0 ? { matched_topics: matchedTopics.map(topicHit) } : {}),
    matched: picked.length,
    books: picked.slice(0, limit).map(view),
  };
}
