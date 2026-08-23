/**
 * mcpBridgeService.ts — MCP 工具调用的前端执行端（MCP 接入批次 1）
 *
 * Rust 侧 mcp_endpoint 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，
 * 工具真正的执行落在这里：按工具名分发 → 复用 agent 那几件工具的取数链路 → 把结果
 * invoke 回 Rust（`mcp_tool_result`），由 Rust 写回 HTTP 应答。
 *
 * 两条纪律：
 *  1. **取数一律复用既有链路**（find_books 的 matchBooks、search_book 的 searchBooks、
 *     画布卡片的 listCardDocs），不为 MCP 另写一套查询——两套查询迟早漂移；
 *  2. **出参是给 Claude 看的纯数据**：字段名语义化、单条正文截断、条数有上限，
 *     不返回 app 内部对象（CardDoc / NormalizedSearchResult 那些字段它读不懂也用不上）。
 *
 * 另有一件对外不可见、对内绕不开的事：**id 名字空间翻译**。对外的入参沿用书架的说法
 * （book_id = 书），而画布数据一律挂在 projects 上（一本书的卡片挂在这本书自己的项目下，
 * 见 ensureBookProject）。所以取画布之前先把 book 翻成 project，翻不到就如实说明——
 * 直接拿 book_id 当 scope 查只会一路查回空画布，而库里明明有数据。
 *
 * 三件只读工具不改书库、不改画布（翻译也只查不建，不会替用户建项目）；唯一的写工具
 * import_article 也不自己实现，走 chatImportService.importToBookshelf——app 内 agent 调的
 * 就是这条链路，MCP 这一侧只做「id 翻译 + 参数归一 + 出参精简」。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './env';
import { matchBooks } from './agentV2/agent/toolRuntime';
import { bookRef, parseRef } from './agentV2/protocol';
import type { BookSearchInput } from './agentV2/research/tools/searchBooks';
import type { NormalizedSearchResult } from './agentV2/protocol';
import type { ChatImportOutcome, ChatImportSource } from './chatImportService';
import type { CardDoc } from './canvas/cardDocs';
import type { CanvasScope } from './canvas/types';
import type { Book } from '@/types/book';

/** 本批次对外暴露的工具名（薄桥的工具清单照它写） */
export const MCP_TOOLS = [
  'list_books', 'search_library', 'read_excerpts', 'import_article',
] as const;

/** 书目列表的默认 / 最大条数：书架可能几百本，全列回去等于把书架灌进 Claude 的上下文 */
const LIST_BOOKS_DEFAULT = 20;
const LIST_BOOKS_MAX = 50;
/** 检索段落的默认 / 最大条数 */
const SEARCH_DEFAULT = 10;
const SEARCH_MAX = 20;
/** 单条正文上限：书内 chunk 最长千余字，2000 足够容下整段，又拦得住整本书被拖回去 */
const TEXT_MAX_CHARS = 2000;
/** 一本书单次返回的卡片上限 */
const EXCERPT_CARDS_MAX = 50;

/** 参数不合法 / 前提不满足：回执走 ok:false，由 Claude 自己改参数重试，不是运行时故障 */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

/** 项目摘要里翻译用得上的那几个字段（ProjectSummary 的子集，统计一个都用不上） */
export interface McpProjectRef {
  id: string;
  name: string;
  sourceTopicId: string | null;
  sourceBookIds: string[];
}

/** 一次工具调用的执行依赖。生产接线见 productionMcpToolDeps，单测一律自己传桩 */
export interface McpToolDeps {
  listBooks: () => Promise<Book[]>;
  listProjects: () => Promise<McpProjectRef[]>;
  searchBooks: (input: BookSearchInput) => Promise<NormalizedSearchResult[]>;
  /** 某个画布范围下的写作卡片（read_excerpts 的取数口，同 app 内画布用的那一份） */
  loadCardDocs: (scope: CanvasScope) => Promise<CardDoc[]>;
  /** 按来源 URL 查已在架的书（import_article 先查重，命中就不再导一遍） */
  findBookBySourceUrl: (url: string) => Promise<Book | null>;
  /** 导入书架的编排层（解析 → 归类 → 超时转后台 → 建索引），同 agent 的 import_to_bookshelf */
  importToBookshelf: (sources: ChatImportSource[]) => Promise<ChatImportOutcome[]>;
  /** 把结局回传给 Rust，由它写回 HTTP 应答 */
  reportResult: (reply: McpToolReply) => Promise<void>;
}

export interface McpToolReply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/**
 * 生产依赖。取数模块一律动态 import：bookService 挂着 pdfjs、searchBooks 挂着向量检索与精排，
 * 静态引进来会让本模块（以及 App 启动时的监听注册）在加载阶段就把那两条重链拖起来。
 */
export const productionMcpToolDeps: McpToolDeps = {
  listBooks: async () => (await import('./bookService')).getAllBooks(),
  listProjects: async () => (await import('./projectService')).listProjects(),
  searchBooks: async input =>
    (await import('./agentV2/research/tools/searchBooks')).searchBooks(input),
  loadCardDocs: async scope => (await import('./canvas/cardDocs')).listCardDocs(scope),
  findBookBySourceUrl: async url => (await import('./bookService')).findBookBySourceUrl(url),
  importToBookshelf: async sources =>
    (await import('./chatImportService')).importToBookshelf(sources),
  reportResult: async reply => {
    await invoke('mcp_tool_result', {
      id: reply.id,
      ok: reply.ok,
      result: reply.result ?? null,
      error: reply.error ?? null,
    });
  },
};

// ── 参数归一 ───────────────────────────────────────────────────────────────

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).map(item => item.trim()).filter(Boolean);
}

/** 条数：认数字也认数字字符串，缺省/非数字取默认值，越界夹回 [1, max]（同 toolRuntime 的口径） */
function countArg(value: unknown, fallback: number, max: number): number {
  const text = typeof value === 'number' ? value : asString(value).trim();
  const raw = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(Math.floor(raw), max));
}

/** 必填字符串参数：两种写法都收（薄桥用 snake_case，模型偶尔会抄成 camelCase） */
function requiredArg(args: Record<string, unknown>, snake: string, camel: string): string {
  const value = asString(args[snake]).trim() || asString(args[camel]).trim();
  if (!value) throw new McpToolError(`缺少 ${snake} 参数`);
  return value;
}

function clip(text: string, max = TEXT_MAX_CHARS): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function isoTime(ms: number | undefined): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

// ── id 名字空间翻译（topic / book → 承载画布的 project）────────────────────

/**
 * 书 id → 画布项目：书架点开一本书走 ensureBookProject——「无主题 + 成员只有这一本」的
 * 单成员项目就是这本书自己的画布，卡片全挂在那儿。没有单成员项目时退一步取任一把这本书
 * 收作成员的项目（书被拉进多书研究项目的情形）。只查不建。
 */
function resolveBookProject(projects: McpProjectRef[], bookId: string): McpProjectRef | null {
  const owning = projects.filter(project => project.sourceBookIds.includes(bookId));
  return owning.find(project => project.sourceTopicId === null && project.sourceBookIds.length === 1)
    ?? owning[0]
    ?? null;
}

// ── 三件只读工具 ───────────────────────────────────────────────────────────

interface BookView {
  id: string;
  title: string;
  author?: string;
  type: Book['format'];
  source_url?: string;
  imported_at?: string;
  topic_id?: string;
}

function bookView(book: Book): BookView {
  return {
    id: book.id,
    title: book.title,
    ...(book.author ? { author: book.author } : {}),
    type: book.format,
    ...(book.sourceUrl ? { source_url: book.sourceUrl } : {}),
    ...(isoTime(book.createdAt) ? { imported_at: isoTime(book.createdAt) } : {}),
    ...(book.topicId ? { topic_id: book.topicId } : {}),
  };
}

/**
 * 查书库：给 query 就走 find_books 那把尺子（matchBooks：全词命中优先，落空降级任一词），
 * 不给就按导入时间倒序列最近的几本。
 */
async function listBooks(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const query = asString(args.query).trim();
  const limit = countArg(args.limit, LIST_BOOKS_DEFAULT, LIST_BOOKS_MAX);
  const books = await deps.listBooks();

  let picked: Book[];
  if (query) {
    const hits = new Set(
      matchBooks(query, books.map(book => ({
        bookId: book.id,
        title: book.title,
        ...(book.author ? { author: book.author } : {}),
      }))).map(hit => hit.bookId),
    );
    picked = books.filter(book => hits.has(book.id));
  } else {
    picked = [...books].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }

  return {
    total: books.length,
    matched: picked.length,
    books: picked.slice(0, limit).map(bookView),
  };
}

/**
 * 跨书语义检索：直接走 search_book 的生产执行体（向量召回 + 精排 + 结构邻接扩展），
 * 只是不登记证据——MCP 这一侧没有研究会话，别名与登记簿都无从谈起。
 */
let searchOrdinal = 0;

async function searchLibrary(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const query = requiredArg(args, 'query', 'query');
  const limit = countArg(args.limit, SEARCH_DEFAULT, SEARCH_MAX);
  const books = await deps.listBooks();
  const titles = new Map(books.map(book => [book.id, book.title]));

  const requested = asStringArray(args.book_ids ?? args.bookIds);
  const bookIds = requested.length > 0 ? requested.filter(id => titles.has(id)) : [...titles.keys()];
  if (requested.length > 0 && bookIds.length === 0) {
    throw new McpToolError('book_ids 里没有一个是书库里的书，未执行检索。先用 list_books 拿到正确的 id。');
  }
  if (bookIds.length === 0) throw new McpToolError('书库里还没有书，无法检索。');

  searchOrdinal += 1;
  const results = await deps.searchBooks({
    action: {
      actionId: `mcp_${Date.now()}_${searchOrdinal}`,
      // MCP 侧没有「研究问题」这个概念，questionId 只是满足 SearchAction 形状的占位值
      questionId: 'mcp',
      source: 'book',
      query,
      targetRefs: bookIds.map(bookRef),
    },
    searchableBookIds: bookIds,
    bookTitles: titles,
  });

  const passages = results
    .filter(result => result.book)
    .slice(0, limit)
    .map((result, index) => {
      const book = result.book!;
      const parsed = parseRef(book.bookRef);
      return {
        rank: index + 1,
        book_id: parsed?.id ?? book.bookRef,
        book_title: book.bookTitle,
        ...(book.chapterTitle ? { chapter: book.chapterTitle } : {}),
        text: clip(result.snippet),
        // 没有可定位的 CFI 的命中不能当出处引用（同 agent 侧 citable 的口径）
        quotable: result.citable,
      };
    });

  return { query, searched_books: bookIds.length, passages };
}

/**
 * TipTap 文档 JSON → 纯文本：只取 text 叶子，块级节点之间补换行。
 * 卡片正文的结构属于编辑器（cardDocs 那一层也只搬运不解析），这里做的是**展示级**摊平：
 * Claude 要读的是用户写下的字，不是 doc/paragraph 那套嵌套。
 */
function docPlainText(docJson: string): string {
  let doc: unknown;
  try {
    doc = JSON.parse(docJson);
  } catch {
    return '';
  }
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.text === 'string') parts.push(record.text);
    const content = record.content;
    if (Array.isArray(content)) {
      content.forEach(walk);
      // 块级节点收尾补一个换行，段与段之间才不会粘成一行
      if (typeof record.type === 'string' && record.type !== 'doc') parts.push('\n');
    }
  };
  walk(doc);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 读某本书的摘录：这本书画布上的写作卡片（标题 + 正文）。
 * 卡片挂在这本书自己的项目镜头下（见 ensureBookProject），book 锚那侧只有少量早期卡，
 * 两边都读、按 id 去重合并，一条都不丢。
 */
async function readExcerpts(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const bookId = requiredArg(args, 'book_id', 'bookId');
  const project = resolveBookProject(await deps.listProjects(), bookId);
  const [bookCards, projectCards] = await Promise.all([
    deps.loadCardDocs({ kind: 'book', id: bookId }),
    project ? deps.loadCardDocs({ kind: 'project', id: project.id }) : Promise.resolve([]),
  ]);
  const merged = new Map<string, CardDoc>();
  for (const card of [...projectCards, ...bookCards]) {
    if (!merged.has(card.id)) merged.set(card.id, card);
  }
  const all = [...merged.values()];
  const scope = project ? { project_id: project.id, project_name: project.name } : {};
  if (all.length === 0) {
    return {
      book_id: bookId,
      ...scope,
      cards: [],
      note: '这本书还没有写作卡片（在 app 里打开它的画布、写下内容之后才有东西可读）。',
    };
  }

  const cards = all.slice(0, EXCERPT_CARDS_MAX).map(card => ({
    id: card.id,
    title: card.title.trim() || '（未命名）',
    text: clip(docPlainText(card.docJson)),
    ...(isoTime(card.updatedAt) ? { updated_at: isoTime(card.updatedAt) } : {}),
  }));

  return {
    book_id: bookId,
    ...scope,
    total_cards: all.length,
    ...(all.length > EXCERPT_CARDS_MAX ? { truncated: true } : {}),
    cards,
  };
}

// ── 一件写入工具 ───────────────────────────────────────────────────────────

/**
 * 按 URL 导入一篇文章 / 一期播客进书库。编排全在 chatImportService（解析、AI 归类、8 秒超时
 * 转后台、后台建索引），这里只做三件事：拦掉不是网址的入参、先查一次重、把结构化结局翻成
 * 给 Claude 看的字段。
 *
 * topic_hint 收下但不生效：归类由 app 内的轻量 AI 按正文判定，导入链路没有「按外部倾向归类」
 * 这个口子。悄悄丢掉会让 Claude 以为归类听它的，所以传了就在出参里明说。
 */
async function importArticle(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const url = requiredArg(args, 'url', 'url');
  if (!/^https?:\/\//i.test(url)) {
    throw new McpToolError('url 必须是完整的网页地址（以 http:// 或 https:// 开头），未执行导入。');
  }
  const hint = asString(args.topic_hint ?? args.topicHint).trim();
  const hintNote = hint
    ? { topic_hint_note: 'topic_hint 未生效：主题归类由 app 内的 AI 按正文判定，外部指定的主题倾向暂不支持。' }
    : {};

  // 查重走 source_url（同插件导入的口径）：命中就报已有那本，不再跑一遍解析与归类
  const existing = await deps.findBookBySourceUrl(url);
  if (existing) {
    return {
      url,
      status: 'exists',
      book_id: existing.id,
      title: existing.title,
      ...(existing.topicId ? { topic_id: existing.topicId } : {}),
      ...hintNote,
      note: '这个链接已经在书库里了，本次没有重复导入。',
    };
  }

  const [outcome] = await deps.importToBookshelf([{ kind: 'url', value: url }]);
  if (!outcome) throw new McpToolError('导入没有返回结果，这一条是否入库未知。请用 list_books 查证后再向用户交代。');
  const base = {
    url,
    title: outcome.title,
    ...(outcome.bookId ? { book_id: outcome.bookId } : {}),
    ...hintNote,
  };
  switch (outcome.status) {
    case 'imported':
      return {
        ...base,
        status: 'imported',
        topic: outcome.topicName ?? null,
        ...(outcome.summary ? { summary: outcome.summary } : {}),
        note: outcome.topicName
          ? '导入成功，索引正在后台建立中（刚导入的书要过一会儿才检索得到）。'
          : 'AI 没能判断主题，这本暂时留在未归类；索引正在后台建立中。',
      };
    case 'duplicate':
      return {
        ...base,
        status: 'exists',
        topic: outcome.topicName ?? null,
        ...(outcome.importedAgo ? { imported_ago: outcome.importedAgo } : {}),
        note: '这本已经在书架里了，本次跳过，不是错误。',
      };
    case 'transcribing':
      return {
        ...base,
        status: 'transcribing',
        note: '已导入，正在转写中——转写完成后才会自动归类，现在还没有主题，别编一个。',
      };
    case 'background':
      return {
        ...base,
        status: 'background',
        note: '内容较大，没能在导入工具的等待窗口内导完，已转入后台继续导入。'
          + '过一会儿用 list_books 查它是否入库，不要假装它已经导好了。',
      };
    default:
      return {
        ...base,
        status: 'failed',
        ...(outcome.errorCode ? { error_code: outcome.errorCode } : {}),
        reason: outcome.reason ?? '未知原因',
        note: '导入失败，如实告诉用户原因，不要重复尝试同一个地址。',
      };
  }
}

// ── 分发与回传 ─────────────────────────────────────────────────────────────

export async function executeMcpTool(
  tool: string,
  args: Record<string, unknown>,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<unknown> {
  switch (tool) {
    case 'list_books': return listBooks(args, deps);
    case 'search_library': return searchLibrary(args, deps);
    case 'read_excerpts': return readExcerpts(args, deps);
    case 'import_article': return importArticle(args, deps);
    default:
      throw new McpToolError(`未知工具「${tool}」，可用工具：${MCP_TOOLS.join(' / ')}。`);
  }
}

interface McpToolCall {
  id: number;
  tool: string;
  args: Record<string, unknown>;
}

/** 事件 payload 形状校验：id / tool 缺一不可，args 不是对象按空对象处理 */
function normalizeCall(raw: unknown): McpToolCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;
  const id = typeof payload.id === 'number' ? payload.id : Number.NaN;
  const tool = asString(payload.tool).trim();
  if (!Number.isFinite(id) || !tool) return null;
  const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
    ? payload.args as Record<string, unknown>
    : {};
  return { id, tool, args };
}

/**
 * 执行一次工具调用并把结局回传 Rust。任何异常都翻成 ok:false 的回执——
 * 不回执那一侧只能干等到 120 秒超时，用户看到的是「Claude 卡住了」。
 */
export async function handleMcpToolCall(
  raw: unknown,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<void> {
  const call = normalizeCall(raw);
  if (!call) {
    console.warn('[mcp] 调用 payload 不合法（缺 id 或 tool），已忽略:', raw);
    return;
  }
  let reply: McpToolReply;
  try {
    reply = { id: call.id, ok: true, result: await executeMcpTool(call.tool, call.args, deps) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn(`[mcp] 工具「${call.tool}」执行失败:`, e);
    reply = { id: call.id, ok: false, error: message };
  }
  try {
    await deps.reportResult(reply);
  } catch (e) {
    console.error('[mcp] 回执回传失败:', e);
  }
}

// 模块级防重：App 挂载/热更新可能多跑一次 init，监听只该注册一次
let listenerStarted = false;

/** 注册 MCP 工具调用监听（App 启动处调一次） */
export function initMcpBridgeListener(): void {
  if (listenerStarted || !isTauri()) return;
  listenerStarted = true;
  void listen<unknown>('mcp-tool-call', event => {
    void handleMcpToolCall(event.payload);
  }).catch(err => {
    listenerStarted = false;
    console.warn('[mcp] 监听注册失败:', err);
  });
}
