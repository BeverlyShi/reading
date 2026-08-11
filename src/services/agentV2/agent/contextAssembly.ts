/**
 * agent/contextAssembly.ts — 冻结任务包组装（硬切阶段 3，方案 §2.2/§3.4）
 *
 * 执行核（agentDriver）只认一个入参：**冻结任务包**。谁去解析 Probe 结果、谁去查书目、
 * 谁去翻会话历史，执行核一概不知道——这层隔离是全局 Agent 化（阶段 2~4）只换注入内容、
 * 不动执行核的前提。
 *
 * 本模块零 IO：入参由接线层（appEntry）从 Probe 结果 / resourceResolver / conversationStore
 * 取好后传进来，这里只做归一化与拼形状，因此可以纯函数单测。
 *
 * 第一版包内容（方案已定论）：resolvedQuestion + 书上下文 + 最近一轮问答对。
 * 带上最近一轮问答对的理由：resolvedQuestion 是单句压缩，扛不住「你说的第二点展开讲讲」
 * 这类必须看到上一轮答案本身的追问，而这类追问在阅读产品里高频。
 */

import { sliceByCodePoints } from '../tokens';
import type { AgentToolPolicy } from './types';

/**
 * 上一轮答案的注入上限：追问要的是「上次说了什么」的骨架，不是逐字全文；
 * 长答案原样带进来会把每一轮的前缀撑肥（agent 循环上下文本就滚雪球）。
 */
const LAST_ANSWER_MAX_CHARS = 1200;
/** 上一轮问题一般是一句话，给个宽松上限只为防异常长输入 */
const LAST_QUESTION_MAX_CHARS = 400;

/** 本次可检索的一本书（书名/作者是给模型看的语境，bookId 是工具参数的取值域） */
export interface AgentBookRef {
  bookId: string;
  title: string;
  author?: string;
}

/** 书上下文：单书会话即长度为 1 的列表，多书会话按解析顺序排列 */
export interface AgentBookContext {
  books: AgentBookRef[];
}

/** 最近一轮问答对（用户原话 + 上次给出的答案） */
export interface AgentQaPair {
  question: string;
  answer: string;
}

export interface FrozenTaskPacket {
  /** Probe 冻结的归一化问题 */
  resolvedQuestion: string;
  bookContext: AgentBookContext;
  /** 最近一轮问答对，首轮提问时缺省 */
  lastQaPair?: AgentQaPair;
  /**
   * 召回记忆槽位：阶段 4「分层记忆」的接入点，现在恒为空数组。
   * 立在这里是为了让接入记忆时只改组装层与 prompt 拼装，不动执行核的入参形状。
   */
  recalledMemories: readonly never[];
  policy: AgentToolPolicy;
  searchableBookIds: string[];
  bookTitles: Map<string, string>;
  researchSessionId: string;
  conversationId: string;
}

export interface AssembleTaskPacketInput {
  resolvedQuestion: string;
  /** 本次可检索的书（已由 resourceResolver 过滤过索引态） */
  books: AgentBookRef[];
  lastQaPair?: AgentQaPair;
  /** 显式 book_only 等政策决策由接线层给出，本模块不推断 */
  policy?: Pick<AgentToolPolicy, 'webAllowed'>;
  researchSessionId: string;
  conversationId: string;
}

function trimmed(value: string | undefined): string {
  return (value ?? '').trim();
}

/**
 * 组装冻结任务包。
 *
 * 归一化口径：
 * - 书列表按 bookId 去重并丢掉 id 为空的条目（工具参数的取值域必须干净，模型照抄会用它）；
 * - 书名缺失时用 bookId 顶上，宁可难看也不给模型一个空书名；
 * - multiBook 由归一化后的书数派生，不由调用方声明——两处各说各话时模型会看到不存在的旋钮；
 * - 上一轮问答对任一侧为空即整体丢弃（半截的问答对只会让模型误解上下文）。
 */
export function assembleTaskPacket(input: AssembleTaskPacketInput): FrozenTaskPacket {
  const books: AgentBookRef[] = [];
  const seen = new Set<string>();
  for (const book of input.books) {
    const bookId = trimmed(book.bookId);
    if (!bookId || seen.has(bookId)) continue;
    seen.add(bookId);
    const author = trimmed(book.author);
    books.push({
      bookId,
      title: trimmed(book.title) || bookId,
      ...(author ? { author } : {}),
    });
  }

  const bookTitles = new Map<string, string>();
  for (const book of books) bookTitles.set(book.bookId, book.title);

  const lastQuestion = trimmed(input.lastQaPair?.question);
  const lastAnswer = trimmed(input.lastQaPair?.answer);
  const lastQaPair: AgentQaPair | undefined = lastQuestion && lastAnswer
    ? {
        question: sliceByCodePoints(lastQuestion, LAST_QUESTION_MAX_CHARS),
        answer: sliceByCodePoints(lastAnswer, LAST_ANSWER_MAX_CHARS),
      }
    : undefined;

  return {
    resolvedQuestion: trimmed(input.resolvedQuestion),
    bookContext: { books },
    ...(lastQaPair ? { lastQaPair } : {}),
    recalledMemories: [],
    policy: {
      webAllowed: input.policy?.webAllowed ?? true,
      multiBook: books.length > 1,
    },
    searchableBookIds: books.map(book => book.bookId),
    bookTitles,
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
  };
}
