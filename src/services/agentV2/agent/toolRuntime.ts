/**
 * agent/toolRuntime.ts — 三件工具的执行器 + 证据登记（硬切阶段 1）
 *
 * 与 Agent Lab 早期简化版工具（已随 Lab 改造成观测壳而删除）的三点差异：
 *  1. 书内检索接生产版 research/tools/searchBooks.ts（多书 / 章节范围 / 结构邻接扩展 / CFI），
 *     不是 lab 的简化版 searchSimilarChunks；
 *  2. 证据走登记簿（insertAttempt → registerCandidate），src_N **由登记簿分配的
 *     alias_ordinal 决定**（UNIQUE(session, alias_ordinal) + MAX+1），执行器不在内存里数数——
 *     内存计数在崩溃恢复/并发登记时必然与库里错位，而 alias 是模型引用与作答渲染的唯一钥匙；
 *  3. 出参一律是「给模型看的文本」：非法 JSON、缺参、越界 bookId、抓取失败都返回文案型结果，
 *     绝不抛错中断循环——工具失败是模型该读到并自行调整的事实，不是运行时故障。
 *
 * 不做的事：去重、预算计数、轮次推进——那三件是驱动器的职责，执行器每次调用只管
 * 「执行 → 登记 → 说清楚」。
 */

import {
  aliasFor,
  bookRef,
  type ImportedBookCard,
  type NormalizedSearchResult,
  type SearchAction,
  type SearchAttemptRecord,
  type SearchCandidateRecord,
} from '../protocol';
import { actionIdFor, fnv1a } from '../research/actionId';
import { attemptFingerprint } from '../research/queryFingerprint';
import { TRANSCRIPT_RESULT_MAX_CHARS } from '../research/limits';
import { MAX_IMPORT_SOURCES } from './limits';
import { searchBooks as productionSearchBooks, type BookSearchInput } from '../research/tools/searchBooks';
import { canonicalizeUrl } from '../research/tools/canonicalUrl';
import * as canvasOutlineRead from '../../canvas/outlineRead';
import * as changeSetExecutor from '../../canvas/changeSetExecutor';
import { conversationStore, registryStore, toolTraceStore } from '../persistence';
import type { CandidateSnapshotUpgrade } from '../persistence/registryAttemptStore';
import type { MessagePage } from '../persistence/conversationStore';
import { clampText } from '../tokens';
import { webSearch as productionWebSearch, type WebSearchResult } from '../../webSearchService';
import { readWebpage as productionReadWebpage, type ReadWebpageResult } from '../../webReadService';
import {
  agentToolNames,
  FETCH_URL,
  FIND_BOOKS,
  IMPORT_TO_BOOKSHELF,
  READ_CONVERSATION,
  READ_EVIDENCE,
  READ_OUTLINE,
  SEARCH_BOOK,
  SEARCH_WEB,
  SUBMIT_CANVAS_CHANGE_PLAN,
  WRITE_ARTICLE,
} from './tools';
import {
  runReadOutline, runSubmitChangePlan, runWriteArticle, type OutlineToolDeps,
} from './outlineTools';
import {
  importDeniedLine,
  isImportGrantEmpty,
  isSourceAllowed,
  type ImportGrant,
} from './importGrant';
import type { ChatImportOutcome, ChatImportSource } from '../../chatImportService';
import type { AgentBookRef } from './contextAssembly';
import type { AgentEvidence, AgentToolPolicy, ToolExecOutcome } from './types';

/**
 * 模型可见的工具名 → 登记簿里的工具名。登记簿的列值有既有读者（deriveBudgetState 按
 * 'search_books'/'search_web'/'read_page' 计预算，completedReadPageAttemptByUrl 按
 * 'read_page' 查重），改名会让那些查询静默落空，所以只在模型面换了名字，库里保持原样。
 */
/** 越界 bookId 的提示里最多列几本可选书（其余只报总数） */
const BOOK_OPTIONS_IN_ERROR = 5;

const REGISTRY_TOOL: Record<string, string> = {
  [SEARCH_BOOK]: 'search_books',
  [SEARCH_WEB]: 'search_web',
  [FETCH_URL]: 'read_page',
};

export interface ToolRuntimeInput {
  researchSessionId: string;
  /** 当前轮次的提供方：轮次由驱动器推进，执行器每次调用现取，不缓存 */
  currentTurnIndex: () => number;
  /** 本次可检索的书 id 全集（冻结任务包解析结果） */
  searchableBookIds: string[];
  bookTitles: Map<string, string>;
  /**
   * 全书架可检索书目（find_books 的匹配底表，取自冻结包 libraryIndex）。可选：不给即书架里
   * 一本都查不到，工具如实说没匹配到，不抛错。
   */
  libraryIndex?: AgentBookRef[];
  /**
   * 工具政策。buildAgentTools 已按它裁过 schema，这里再拦一道执行：模型幻觉出一个没下发的
   * 联网工具时，schema 裁剪拦不住——不拦执行就等于 book_only 政策形同虚设（真发请求、真登记
   * web 证据）。缺省（Lab 观测壳等未传政策的装配）按不限制处理，与裁剪前行为一致。
   */
  policy?: AgentToolPolicy;
  /**
   * 本轮导入沙箱（冻结任务包解析结果）。**必填、且没有「缺省即放行」**：它拦的是写操作，
   * 而「没传就不限制」正是让权限点长出洞的那种默认值。没有可导入来源时传空 grant，
   * 于是每一条 sources 都会被拒——这与「工具压根没下发」是一致的结论，两道防线各自成立。
   */
  importGrant: ImportGrant;
  /**
   * 本轮所属会话 id（read_conversation 回查历史用）。可选：Lab 观测壳与部分单测没有真会话，
   * 缺省即回查不可用，工具返回一句说明而不是抛错。
   */
  conversationId?: string;
  /**
   * 本轮的目标研究主题（大纲两件工具的作用对象，取自冻结包 outline.topicId）。
   * 缺省即本轮没有主题——模型自报的 topicId 一律不采信，越界返回 topic_mismatch。
   */
  outlineTopicId?: string;
  /** 本轮任务 id：写工具按 (taskId, planId) 记账，崩溃重放才认得出「这次写入做过了」 */
  taskId?: string;
}

export interface ToolRuntimeDeps extends OutlineToolDeps {
  searchBooks: (input: BookSearchInput) => Promise<NormalizedSearchResult[]>;
  webSearch: (
    query: string,
    opts?: { freshness?: SearchAction['freshness']; topic?: SearchAction['topic'] },
  ) => Promise<{ results: WebSearchResult[]; isWeakHit: boolean; unavailable: boolean }>;
  readWebpage: (url: string) => Promise<ReadWebpageResult | null>;
  insertAttempt: (record: SearchAttemptRecord) => Promise<boolean>;
  registerCandidate: (
    record: Omit<SearchCandidateRecord, 'aliasOrdinal'>,
  ) => Promise<SearchCandidateRecord>;
  /** 已登记候选的快照升级（读页展开搜索摘要），候选不存在返回 null */
  upgradeCandidateSnapshot: (
    researchSessionId: string,
    candidateRef: string,
    snapshot: CandidateSnapshotUpgrade,
  ) => Promise<SearchCandidateRecord | null>;
  /**
   * 从 Tool Trace 缓存按 toolCallId 回读工具原文（read_evidence 用）。可选：不给即不可回读
   * （Lab 观测壳与部分单测没有缓存），此时 read_evidence 返回一句明确说明，不抛错。
   * researchSessionId 由执行器带上，把回读锁在本次研究会话内。
   */
  loadToolTrace?: (
    toolCallId: string,
    researchSessionId: string,
  ) => Promise<{ toolName: string; result: string } | null>;
  /**
   * read_evidence 这一刻是否真的在模型的工具清单里。驱动器只在本轮压过东西之后才下发它
   * （见 tools.ts），而执行器自己看不见 schema——不注入就只能拿「有没有回读依赖」当近似，
   * 于是压缩发生前的未知工具兜底文案会把一件没下发的工具报成可用。生产接线负责喂真值，
   * Lab / 单测不注入时回退旧判据。
   */
  readEvidenceListed?: () => boolean;
  /**
   * 按游标回查本会话的历史消息（read_conversation 用）。可选，缺省即不可回查——
   * 同 loadToolTrace 的口径：没有这条依赖时工具如实说不可用，不抛错。
   */
  loadConversationPage?: (
    conversationId: string,
    opts: { before?: string; limit?: number },
  ) => Promise<MessagePage>;
  /**
   * 把链接/文件导入书架（import_to_bookshelf 用）。编排、超时转后台、后台完成提示全在
   * chatImportService 里，执行器只负责把结构化结局翻成模型能读的话。可选：同
   * loadToolTrace 的口径，没接线（部分单测）时工具如实说不可用，不抛错。
   */
  importToBookshelf?: (sources: ChatImportSource[]) => Promise<ChatImportOutcome[]>;
}

/** 生产装配用的真实依赖，单测一律自己传桩 */
export const productionToolRuntimeDeps: ToolRuntimeDeps = {
  searchBooks: input => productionSearchBooks(input),
  webSearch: (query, opts) => productionWebSearch(query, opts),
  readWebpage: url => productionReadWebpage(url),
  insertAttempt: record => registryStore.insertAttempt(record),
  registerCandidate: record => registryStore.registerCandidate(record),
  upgradeCandidateSnapshot: (researchSessionId, candidateRef, snapshot) =>
    registryStore.upgradeCandidateSnapshot(researchSessionId, candidateRef, snapshot),
  loadToolTrace: (toolCallId, researchSessionId) =>
    toolTraceStore.loadToolTrace(toolCallId, researchSessionId),
  loadConversationPage: (conversationId, opts) =>
    conversationStore.loadMessagePage(conversationId, opts),
  // 动态 import：chatImportService 挂着 bookStore → parsers → pdfjs 这条重链，静态引进来会
  // 把整个 agent 模块（连同它的单测）拖上 pdfjs 的加载成本与 jsdom 缺 DOMMatrix 的坑
  importToBookshelf: async sources =>
    (await import('../../chatImportService')).importToBookshelf(sources),
  loadOutlineSkeleton: topicId => canvasOutlineRead.loadOutlineSkeleton(topicId),
  loadOutlineNodeDetails: (topicId, nodeIds) =>
    canvasOutlineRead.loadOutlineNodeDetails(topicId, nodeIds),
  submitChangePlan: input => changeSetExecutor.submitChangePlan(input),
  loadSessionMessageIds: conversationId => conversationStore.loadMessageIds(conversationId),
  // 动态 import 同 chatImportService 的理由：写作执行器挂着 llmClient 这条链，静态引进来会
  // 让整个执行器模块（连同它的单测）在加载时就把模型客户端拖起来
  writeArticle: async input =>
    (await import('../../articleDraftService')).executeWriteArticle(input),
};

export interface ToolRuntime {
  executeTool: (name: string, argsJson: string) => Promise<ToolExecOutcome>;
  /** 本次运行至今登记过的全部证据，按登记顺序 */
  evidenceList: () => AgentEvidence[];
}

function textOutcome(text: string): ToolExecOutcome {
  return { toolMessageContent: text, evidence: [] };
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 受 policy.webAllowed 管辖的工具：政策关掉联网时，这两件在执行器这一层就被拦下 */
const WEB_TOOLS = new Set<string>([SEARCH_WEB, FETCH_URL]);

/** read_conversation 的分页与单条正文上限（正文按 token 估算口径截断） */
const CONVERSATION_PAGE_DEFAULT = 20;
const CONVERSATION_PAGE_MAX = 50;
const CONVERSATION_CONTENT_MAX_TOKENS = 500;

const WEB_TOPICS = ['general', 'news', 'finance'] as const;
const WEB_FRESHNESS = ['day', 'week', 'month', 'year'] as const;

/** 枚举参数只认 schema 里列过的值，其余（模型自造的枚举）当没传——不把垃圾透传给供应商 */
function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.find(item => item === value);
}

/**
 * 分页条数：认数字也认数字字符串，缺省/非数字取默认值，越界夹回 [1, max]，不为一个旋钮报错。
 * 没传时不能走 Number('')——那是 0，会被夹成 1，模型只想用默认值却每次只拿回一条。
 */
function pageLimit(value: unknown, fallback: number, max: number): number {
  const text = typeof value === 'number' ? value : asString(value).trim();
  const raw = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(Math.floor(raw), max));
}

/** find_books 单次最多列几本：书架可能有几百本，全列回去等于把被截断的清单原样灌回上下文 */
const FIND_BOOKS_MAX_HITS = 10;

/**
 * 书名/作者关键词 → 命中的书。纯函数，导出供单测。
 *
 * 两档匹配而不是一档：模型多半会把它记得的整串抄进来（「余华 活着」「许三观 卖血」），
 * 全词命中（AND）最准，所以先按 AND 找；一个词写错就整体落空，那时降级到任一词命中（OR）
 * 再试一次——查书目查空是最难自救的失败（模型只能凭空猜书名），宁可多给几条让它自己挑。
 */
export function matchBooks(query: string, books: readonly AgentBookRef[]): AgentBookRef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const haystack = (book: AgentBookRef) => `${book.title} ${book.author ?? ''}`.toLowerCase();
  const all = books.filter(book => {
    const text = haystack(book);
    return words.some(word => text.includes(word));
  });
  const and = all.filter(book => {
    const text = haystack(book);
    return words.every(word => text.includes(word));
  });
  const hits = and.length > 0 ? and : all;
  return hits.slice(0, FIND_BOOKS_MAX_HITS);
}

/** 一条导入结局 → 给模型看的一行。导出供单测直接钉措辞 */
export function importOutcomeLine(outcome: ChatImportOutcome): string {
  const title = `《${outcome.title}》`;
  switch (outcome.status) {
    case 'imported': {
      const topic = outcome.topicName
        ? `已归入主题「${outcome.topicName}」${outcome.topicIsNew ? '（本次新建的主题）' : ''}`
        : 'AI 没能判断主题，暂时留在未归类';
      const summary = outcome.summary ? `。摘要：${outcome.summary}` : '';
      return `${title}：导入成功，${topic}，索引正在后台建立中${summary}`;
    }
    case 'background':
      return `${title}：文件较大，8 秒内没导完，已转入后台继续导入。`
        + '告诉用户可以先继续提问，导完会有提示；不要假装它已经导好了';
    case 'duplicate': {
      const when = outcome.importedAgo ? `${outcome.importedAgo}，` : '';
      const topic = outcome.topicName ? `在主题「${outcome.topicName}」下` : '在未归类里';
      return `${title}：已经在书架里了（${when}${topic}），本次跳过，不是错误`;
    }
    case 'transcribing':
      return `${title}：已导入，正在转写中——转写完成后才会自动归类，现在还没有主题，别编一个`;
    case 'failed':
      return `${outcome.title}：导入失败（${outcome.errorCode ?? 'PARSE_FAILED'}）——${outcome.reason ?? '未知原因'}`;
    default:
      return `${title}：状态未知`;
  }
}

/** 能落成对话内书卡片的结局（有 bookId 才点得开）；其余（后台中/失败）不出卡片 */
function importedCardOf(outcome: ChatImportOutcome): ImportedBookCard[] {
  if (!outcome.bookId) return [];
  if (outcome.status !== 'imported' && outcome.status !== 'duplicate' && outcome.status !== 'transcribing') {
    return [];
  }
  return [{
    bookId: outcome.bookId,
    title: outcome.title,
    format: outcome.format ?? 'article',
    status: outcome.status,
    ...(outcome.topicName !== undefined ? { topicName: outcome.topicName } : {}),
    ...(outcome.topicIsNew ? { topicIsNew: true } : {}),
    ...(outcome.importedAgo ? { importedAgo: outcome.importedAgo } : {}),
  }];
}

export function createToolRuntime(input: ToolRuntimeInput, deps: ToolRuntimeDeps): ToolRuntime {
  const evidence: AgentEvidence[] = [];
  // 大纲工具的上下文：主题 / 会话 / 任务三个 id 都由接线层给，模型一个都不许自己产
  const outlineContext = {
    ...(input.outlineTopicId ? { topicId: input.outlineTopicId } : {}),
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
  };
  // actionId 的 ordinal 位：驱动器不告诉执行器「这是本轮第几个调用」，用运行内单调计数占位，
  // 保证同轮同工具的不同调用各自认领一条 attempt（args 相同的重复调用由驱动器去重拦下）。
  let callOrdinal = 0;

  /** 认领一次动作：登记簿里落一条 completed 的 attempt，返回它的 actionId（候选行的外键） */
  async function claimAction(
    tool: string,
    args: Record<string, unknown>,
    query: string,
    targetRefs: string[],
    queryFingerprint: string,
  ): Promise<string> {
    const turnIndex = input.currentTurnIndex();
    callOrdinal += 1;
    const registryTool = REGISTRY_TOOL[tool] ?? tool;
    const actionId = actionIdFor(input.researchSessionId, turnIndex, registryTool, args, callOrdinal);
    await deps.insertAttempt({
      actionId,
      researchSessionId: input.researchSessionId,
      turnIndex,
      tool: registryTool,
      query,
      queryFingerprint,
      targetRefs,
      // 执行器只在真的跑完之后才登记候选，attempt 没有中间态可观测，直接落终态
      status: 'completed',
    });
    return actionId;
  }

  /**
   * 登记一条候选并取回它的别名。candidateRef 按 (会话, resultId) 派生而不是按 actionId——
   * 同一段材料被不同 query 搜回时，registerCandidate 的 candidate_ref 幂等短路会把它归到
   * 已有的 src_N 上，模型不会看到同一段材料挂两个编号。
   *
   * upgrade=true（读页）时先试快照升级：同一 URL 若已被搜索摘要登记过，幂等短路会把抓到的
   * 全文原样丢掉，模型看到的还是那条摘要——"搜到摘要 → 抓原文"是最常见的路径，那等于 fetch_url
   * 白调。升级只换 snippet/sourceFacts/origin，alias 保持不变（模型可能已经引用过这个 src_N）。
   */
  async function register(args: {
    actionId: string;
    sourceType: 'book' | 'web';
    resultId: string;
    snippet: string;
    sourceFacts: Record<string, unknown>;
    origin?: 'search' | 'read_page';
    contextNote?: string;
    upgrade?: boolean;
  }): Promise<AgentEvidence> {
    const candidateRef = `cand_${fnv1a(`${input.researchSessionId}|${args.resultId}`)}`;
    const upgraded = args.upgrade
      ? await deps.upgradeCandidateSnapshot(input.researchSessionId, candidateRef, {
        snippet: args.snippet,
        sourceFacts: args.sourceFacts,
        ...(args.origin ? { origin: args.origin } : {}),
      })
      : null;
    const record = upgraded ?? await deps.registerCandidate({
      candidateRef,
      actionId: args.actionId,
      researchSessionId: input.researchSessionId,
      sourceType: args.sourceType,
      // 新管线没有「出身闸」：能不能拿来支撑主张交给出口的逐字软校验，不靠登记时的资格位
      citable: true,
      resultId: args.resultId,
      snippet: args.snippet,
      sourceFacts: args.sourceFacts,
      ...(args.origin ? { origin: args.origin } : {}),
      ...(args.contextNote ? { contextNote: args.contextNote } : {}),
    });
    const entry: AgentEvidence = {
      alias: aliasFor(record.aliasOrdinal),
      candidateRef: record.candidateRef,
      sourceType: record.sourceType,
      snippet: record.snippet,
      sourceFacts: record.sourceFacts,
    };
    // 升级后同一 candidateRef 的旧条目一并换掉：exitCheck 按别名取**第一条**当验真语料，
    // 留着那条搜索摘要等于全文没升级过，答案引的原文会被判成对不上
    if (upgraded) {
      for (let i = 0; i < evidence.length; i += 1) {
        if (evidence[i].candidateRef === entry.candidateRef) evidence[i] = entry;
      }
    }
    evidence.push(entry);
    return entry;
  }

  async function searchBook(args: Record<string, unknown>): Promise<ToolExecOutcome> {
    const query = asString(args.query).trim();
    if (!query) return textOutcome('缺少 query 参数，无法检索。请给出要在书里查找的问题或关键词。');
    if (input.searchableBookIds.length === 0) {
      return textOutcome('本次没有可检索的书，search_book 不可用。');
    }

    const bookId = asString(args.bookId).trim();
    // 本轮检索沙箱的运行时强制（方案 §4.3）：searchableBookIds 就是 RetrievalGrant 的
    // allowedBookIds。回执写明 scope_denied 而不是含糊的「检索失败」——模型要能分清
    // 「这本书本轮不让搜、换一本继续」和「工具坏了、别再调了」，后者会让它直接收口。
    if (bookId && !input.searchableBookIds.includes(bookId)) {
      // 可选书单只列前几本：沙箱放开全书架时这里可能有几十本，整份抄进 tool result
      // 等于每错一次就往上下文里灌一遍书架
      const shown = input.searchableBookIds.slice(0, BOOK_OPTIONS_IN_ERROR);
      const rest = input.searchableBookIds.length - shown.length;
      const options = shown
        .map(id => `${id}（${input.bookTitles.get(id) ?? id}）`)
        .join('、') + (rest > 0 ? `等 ${input.searchableBookIds.length} 本` : '');
      return textOutcome(
        `scope_denied：bookId「${bookId}」不在本轮检索范围内，未执行检索。`
        + `本轮可搜：${options}；也可以不传 bookId 在本轮范围内的全部书里搜。换一本继续即可。`,
      );
    }

    const bookIds = bookId ? [bookId] : input.searchableBookIds;
    const targetRefs = bookIds.map(bookRef);
    const actionId = await claimAction(
      SEARCH_BOOK,
      { query, ...(bookId ? { bookId } : {}) },
      query,
      targetRefs,
      attemptFingerprint('search_books', query, bookIds),
    );
    const action: SearchAction = {
      actionId,
      // 新管线没有 v1 的「问题」概念，questionId 只是满足 SearchAction 形状的占位值
      questionId: 'agent',
      source: 'book',
      query,
      targetRefs,
    };
    const results = await deps.searchBooks({
      action,
      searchableBookIds: bookIds,
      bookTitles: input.bookTitles,
    });
    if (results.length === 0) {
      return textOutcome(`未检索到相关书内片段（query：${query}）。换个说法或换个角度再试。`);
    }

    const lines: string[] = [];
    const registered: AgentEvidence[] = [];
    for (const result of results) {
      if (!result.book) continue;
      // contextNote 是 AI 生成的导航注释，不是原文——单独走 registerCandidate 的独立列，
      // 不混进 sourceFacts（验真语料只读 sourceFacts.text，见 quoteVerification.ts）。
      const { contextNote, ...bookFacts } = result.book;
      const entry = await register({
        actionId,
        sourceType: 'book',
        resultId: result.resultRef,
        snippet: result.snippet.slice(0, TRANSCRIPT_RESULT_MAX_CHARS),
        sourceFacts: { ...bookFacts },
        ...(contextNote ? { contextNote } : {}),
      });
      registered.push(entry);
      lines.push(`[${entry.alias}] 《${result.title}》\n${entry.snippet}`);
    }
    return { toolMessageContent: lines.join('\n\n'), evidence: registered };
  }

  async function searchWeb(args: Record<string, unknown>): Promise<ToolExecOutcome> {
    const query = asString(args.query).trim();
    if (!query) return textOutcome('缺少 query 参数，无法搜索。');
    const topic = pickEnum(args.topic, WEB_TOPICS);
    const freshness = pickEnum(args.freshness, WEB_FRESHNESS);

    const { results, unavailable } = await deps.webSearch(query, {
      ...(topic ? { topic } : {}),
      ...(freshness ? { freshness } : {}),
    });
    if (unavailable) {
      return textOutcome('联网搜索不可用（未配置搜索服务 key，或本次搜索无任何结果），本次没有拿到任何网页材料。');
    }
    // url 为空的命中拼不出可复算的 resultId，也无法被引用，直接丢弃
    const hits = results.filter(hit => hit.url.trim());
    if (hits.length === 0) return textOutcome(`无搜索结果（query：${query}）。`);

    const actionId = await claimAction(
      SEARCH_WEB,
      { query, ...(topic ? { topic } : {}), ...(freshness ? { freshness } : {}) },
      query,
      [],
      attemptFingerprint('search_web', query, []),
    );
    const fetchedAt = new Date().toISOString();
    const lines: string[] = [];
    const registered: AgentEvidence[] = [];
    for (const hit of hits) {
      // 与 fetch_url 同一把归一化尺子：candidateRef 按 resultId 派生，搜索登记的 URL 与读页
      // 归一后的 URL 只要差一个末尾斜杠/跟踪参数，读页就升级不到这条候选，全文照旧被丢
      const url = canonicalizeUrl(hit.url.trim());
      const title = hit.title.trim() || url;
      const entry = await register({
        actionId,
        sourceType: 'web',
        resultId: url,
        snippet: hit.snippet.slice(0, TRANSCRIPT_RESULT_MAX_CHARS),
        sourceFacts: {
          url,
          title,
          ...(hit.siteName ? { publisher: hit.siteName } : {}),
          ...(hit.publishedAt ? { publishedAt: hit.publishedAt } : {}),
          fetchedAt,
          origin: 'search',
        },
        origin: 'search',
      });
      registered.push(entry);
      // 日期缺省不等于「新」：明说无日期，别让模型把没有时间戳的结果当成最新消息
      const published = hit.publishedAt ? `发布于 ${hit.publishedAt}` : '无发布日期';
      lines.push(`[${entry.alias}] ${title}（${url}） · ${published}\n${entry.snippet}`);
    }
    return { toolMessageContent: lines.join('\n\n'), evidence: registered };
  }

  async function fetchUrl(args: Record<string, unknown>): Promise<ToolExecOutcome> {
    const rawUrl = asString(args.url).trim();
    if (!rawUrl) return textOutcome('缺少 url 参数，无法抓取。');
    const url = canonicalizeUrl(rawUrl);

    const page = await deps.readWebpage(url);
    if (!page) return textOutcome(`抓取失败，没有拿到 ${url} 的正文（可能是反爬或页面不可达），换一个来源。`);
    const content = page.content.trim();
    if (!content) return textOutcome(`抓取到的 ${url} 正文为空，没有可用内容，换一个来源。`);

    const actionId = await claimAction(FETCH_URL, { url }, url, [], url);
    const entry = await register({
      actionId,
      sourceType: 'web',
      resultId: url,
      // 不再二次截断：模型看到的就是登记下来的那一段，它引用的每一句都能在证据里核到
      snippet: content,
      sourceFacts: {
        url,
        ...(page.title ? { title: page.title } : {}),
        fetchedAt: new Date().toISOString(),
        origin: 'read_page',
      },
      origin: 'read_page',
      upgrade: true,
    });
    const truncatedNote = page.truncated ? '（页面过长，正文已截断，后半部分未抓取）' : '';
    return {
      toolMessageContent: `[${entry.alias}] ${page.title ?? url}（${url}）${truncatedNote}\n${entry.snippet}`,
      evidence: [entry],
    };
  }

  /**
   * 取回被压成回执的旧工具结果原文（方案 §4.5）：不是新检索，是把自己刚拿到的东西再看一眼——
   * 不登记证据、不占检索预算（guards 只按 search_* / fetch_url 计数）。查不到返回结构化说明
   * 而不抛错：缓存是有期限的草稿纸，「过期了」是模型该读到并自行调整的事实。
   */
  async function readEvidence(args: Record<string, unknown>): Promise<ToolExecOutcome> {
    const toolCallId = asString(args.toolCallId).trim();
    const trace = toolCallId
      ? await deps.loadToolTrace?.(toolCallId, input.researchSessionId)
      : null;
    if (!trace) {
      return textOutcome(
        `evidence_unavailable：toolCallId「${toolCallId || '(缺失)'}」的原文取不回来`
        + '（参数没抄对、缓存已清理，或本次没有开启原文缓存）。不要重复尝试，'
        + '请基于回执里的摘要作答，或换个说法重新检索。',
      );
    }
    return textOutcome(`[原文回读 · toolCallId=${toolCallId} · 工具=${trace.toolName}]\n${trace.result}`);
  }

  /**
   * 查书架：prompt 里的书目清单是截断过的，第 41 本起模型压根看不见。这里翻的是全量索引，
   * 出参给全 bookId——模型拿到 id 才谈得上对那本书调 search_book。同 read_conversation 的
   * 定位：只翻自己这边的名录，不登记证据、不占检索预算。
   */
  function findBooks(args: Record<string, unknown>): ToolExecOutcome {
    const query = asString(args.query).trim();
    if (!query) return textOutcome('缺少 query 参数，无法查书。请给出书名、作者名或书名里的关键词。');
    const hits = matchBooks(query, input.libraryIndex ?? []);
    if (hits.length === 0) {
      return textOutcome(
        `没有匹配的书（query：${query}），请换书名关键词或更短的词重试。`,
      );
    }
    const lines = hits.map(book => `${book.bookId} | 《${book.title}》${book.author ? `（${book.author}）` : ''}`);
    // 命中数顶到上限时不能说成「一共就这些」：后面还有没有，这一层看不见
    const tail = hits.length === FIND_BOOKS_MAX_HITS
      ? `（单次最多显示 ${FIND_BOOKS_MAX_HITS} 本，可能还有更多；换更具体的词可以缩小范围）`
      : '';
    return textOutcome(`共命中 ${hits.length} 本${tail}：\n${lines.join('\n')}`);
  }

  /**
   * 回查本会话的历史消息：近期窗口只喂给模型很小一段对话，「我这次都问过什么」这类元问题
   * 光靠窗口答不了。同 read_evidence 的定位——读的是自己的记录，不登记证据、不占检索预算。
   * 单条正文按 token 估算截断并明说，避免一次翻页把几十条长回答整个灌回上下文。
   */
  async function readConversation(args: Record<string, unknown>): Promise<ToolExecOutcome> {
    const conversationId = input.conversationId;
    if (!conversationId || !deps.loadConversationPage) {
      return textOutcome(
        'conversation_unavailable：本次运行取不到会话历史（未接入历史回查）。'
        + '不要重复尝试，请基于已有上下文作答。',
      );
    }
    const before = asString(args.before).trim();
    const limit = pageLimit(args.limit, CONVERSATION_PAGE_DEFAULT, CONVERSATION_PAGE_MAX);
    const page = await deps.loadConversationPage(conversationId, {
      ...(before ? { before } : {}),
      limit,
    });
    if (page.turns.length === 0) {
      return textOutcome(
        before
          ? `没有比消息「${before}」更早的历史消息了（也可能这个 before 没抄对）。`
          : '本次会话还没有历史消息。',
      );
    }

    const lines = page.turns.map(turn => {
      const clamped = clampText(turn.content, CONVERSATION_CONTENT_MAX_TOKENS);
      const speaker = turn.role === 'user' ? '用户' : '你';
      return `[id=${turn.messageId} · role=${turn.role}（${speaker}） · created_at=${turn.createdAt}]\n`
        + `${clamped.text}${clamped.truncated ? '（已截断）' : ''}`;
    });
    const tail = page.hasMore && page.nextCursor
      ? `has_more: true —— 还有更早的消息，继续翻页请调用 read_conversation，before=${page.nextCursor}。`
      : 'has_more: false —— 以上已是本次会话最早的消息。';
    return textOutcome(
      `本次会话历史（按时间倒序，最新在前，本页 ${page.turns.length} 条）：\n\n`
      + `${lines.join('\n\n')}\n\n${tail}`,
    );
  }

  /**
   * 把链接/文件导入书架（决策 4/8/9/13/14/16）。执行器在这里只做两件事：把模型给的 sources
   * 归一成合法条目、把 chatImportService 的结构化结局翻成模型能照着说的话。
   *
   * 出参刻意写成人能读的短句而不是 JSON：模型下一步就要把它复述给用户，措辞给对了
   * 就不必再自己组织一遍（尤其是「转写中还没有主题」「已在书架里」这两句最容易被编错）。
   */
  async function importToBookshelf(args: Record<string, unknown>): Promise<ToolExecOutcome> {
    if (!deps.importToBookshelf) {
      return textOutcome(
        'import_unavailable：本次运行不能导入书架（未接入导入能力）。'
        + '请告诉用户到书架的「导入内容」手动导入，不要重复尝试。',
      );
    }
    const raw = Array.isArray(args.sources) ? args.sources : [];
    const sources: ChatImportSource[] = [];
    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const value = asString(record.value).trim();
      if (!value) continue;
      const kind = record.kind === 'url' || record.kind === 'file'
        ? record.kind
        // kind 缺失/写错时按 value 长相判，不为一个标签退回让模型重来
        : (value.startsWith('http://') || value.startsWith('https://') ? 'url' : 'file');
      const name = asString(record.name).trim();
      sources.push({ kind, value, ...(name ? { name } : {}) });
    }
    if (sources.length === 0) {
      return textOutcome(
        '缺少 sources 参数（或每一条都没有 value），未执行导入。'
        + '请把用户给的网页地址、或附件里那条文件绝对路径原样填进 sources。',
      );
    }
    // 单次条数上限：整批有 8 秒超时闸，超时后剩余条目全部转后台串行执行并逐条弹提示——
    // 一次 50 条会在对话结束之后的几分钟里持续改用户的书架，而那时已经没有叫停的入口了。
    // 拦在执行前、如实说清，不截断后默默导前 10 条（那等于替用户做了没说出口的决定）。
    if (sources.length > MAX_IMPORT_SOURCES) {
      return textOutcome(
        `本次给了 ${sources.length} 条来源，超过单次上限 ${MAX_IMPORT_SOURCES} 条，未执行导入。`
        + `请挑出用户最想要的不超过 ${MAX_IMPORT_SOURCES} 条再调用一次；`
        + '要成批导入请引导用户到书架的「导入内容」，那里有进度与取消。',
      );
    }

    // 导入沙箱的运行时强制：只有用户自己给过的来源才导（url 侧另收本轮真的搜到/抓到的地址）。
    // 与 search_book 的 scope_denied 同一层、同一种措辞纪律，理由见 importGrant.ts。
    const runUrls = evidence
      .filter(entry => entry.sourceType === 'web')
      .map(entry => asString(entry.sourceFacts.url))
      .filter(Boolean);
    const allowed: ChatImportSource[] = [];
    const deniedLines: string[] = [];
    for (const source of sources) {
      if (isSourceAllowed(source, input.importGrant, runUrls)) allowed.push(source);
      else deniedLines.push(`- ${importDeniedLine(source, input.importGrant)}`);
    }
    // 一条都不合法时不必打扰导入服务：直说被拒与原因，别让它读成「导入失败了」
    if (allowed.length === 0) {
      return textOutcome(`本次没有任何来源通过校验，未执行导入：\n${deniedLines.join('\n')}`);
    }

    const outcomes = await deps.importToBookshelf(allowed);
    const lines = outcomes.map(outcome => `- ${importOutcomeLine(outcome)}`);
    const hasFailure = outcomes.some(outcome => outcome.status === 'failed');
    const tail = hasFailure
      ? '\n失败的那几条请如实告诉用户原因，并引导他去书架的「导入内容」手动导入一次。'
      : '';
    const cards = outcomes.flatMap(importedCardOf);
    // 被拒的那几条与导入结果并列写清：它们没被执行，模型不能把它们说成导好了
    const denied = deniedLines.length > 0
      ? `\n\n以下来源未通过校验、未执行导入：\n${deniedLines.join('\n')}`
      : '';
    return {
      toolMessageContent:
        `导入结果（共 ${outcomes.length} 条）：\n${lines.join('\n')}${denied}\n\n`
        + '照这些结果给用户一条简短汇总即可（导入成功的说清书名与主题、正在建立索引中），'
        + '不要重复罗列参数，也不要编造这里没有的主题。'
        + tail,
      evidence: [],
      importProcessed: outcomes.length,
      ...(cards.length > 0 ? { importedBooks: cards } : {}),
    };
  }

  async function executeTool(name: string, argsJson: string): Promise<ToolExecOutcome> {
    // 政策拦在解析参数之前：不下发的工具连参数都不用看，直接如实告诉模型它不可用
    if (WEB_TOOLS.has(name) && input.policy && !input.policy.webAllowed) {
      return textOutcome(
        `本次会话仅限书内资料，联网工具不可用（${name} 未执行）。请改用 ${SEARCH_BOOK} 在书里检索。`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(argsJson || '{}');
    } catch {
      return textOutcome(`工具参数不是合法 JSON，未执行：${argsJson}。请重新发出这次调用，参数用合法 JSON 对象。`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return textOutcome(`工具参数必须是 JSON 对象，未执行：${argsJson}。`);
    }
    const args = parsed as Record<string, unknown>;
    switch (name) {
      case SEARCH_BOOK: return searchBook(args);
      case FIND_BOOKS: return findBooks(args);
      case SEARCH_WEB: return searchWeb(args);
      case FETCH_URL: return fetchUrl(args);
      case READ_EVIDENCE: return readEvidence(args);
      case READ_CONVERSATION: return readConversation(args);
      case IMPORT_TO_BOOKSHELF: return importToBookshelf(args);
      // 大纲两件（大纲 2.0 阶段 3a）：执行体在 outlineTools.ts，这里只把上下文递过去
      case READ_OUTLINE: return runReadOutline(args, outlineContext, deps);
      case SUBMIT_CANVAS_CHANGE_PLAN: return runSubmitChangePlan(args, outlineContext, deps);
      // 生成文章（批次B）：同大纲两件——不登记证据、不占检索预算，产出物落在画布上
      case WRITE_ARTICLE: return runWriteArticle(args, outlineContext, deps);
      // 兜底文案按本轮真实可用的工具生成，不写死清单（理由见 tools.ts agentToolNames）；
      // read_evidence 是否已下发优先问接线层，没注入就退回「有没有回读依赖」这个近似信号
      default: return textOutcome(`未知工具「${name}」，未执行。只能调用 ${agentToolNames(
        {
          webAllowed: input.policy?.webAllowed !== false,
          // 没传政策（Lab 观测壳）时按沙箱现算，口径与 contextAssembly 派生 importAllowed 一致：
          // 兜底文案报一件本轮压根没下发的工具，模型就会去调它、再吃一个未知工具，来回空转
          importAllowed: input.policy?.importAllowed ?? !isImportGrantEmpty(input.importGrant),
          // 同上：没传政策时按「有没有目标研究主题」现算，与 contextAssembly 的派生口径一致
          outlineAllowed: input.policy?.outlineAllowed ?? Boolean(input.outlineTopicId),
        },
        { readEvidence: deps.readEvidenceListed?.() ?? !!deps.loadToolTrace },
      ).join(' / ')}。`);
    }
  }

  return { executeTool, evidenceList: () => [...evidence] };
}
