/**
 * mcpBridgeService.ts — MCP 工具调用的前端执行端（MCP 接入批次 1）
 *
 * Rust 侧 mcp_endpoint 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，
 * 工具真正的执行落在这里：按工具名分发 → 复用 agent 那几件工具的取数链路 → 把结果
 * invoke 回 Rust（`mcp_tool_result`），由 Rust 写回 HTTP 应答。
 *
 * 两条纪律：
 *  1. **取数一律复用既有链路**（find_books 的 matchBooks、search_book 的 searchBooks、
 *     大纲的 loadOutlineSkeleton/Details），不为 MCP 另写一套查询——两套查询迟早漂移；
 *  2. **出参是给 Claude 看的纯数据**：字段名语义化、单条正文截断、条数有上限，
 *     不返回 app 内部对象（CanvasNode / NormalizedSearchResult 那些字段它读不懂也用不上）。
 *
 * 另有一件对外不可见、对内绕不开的事：**id 名字空间翻译**。对外的入参沿用书架的说法
 * （topic_id = 主题分类、book_id = 书），而画布数据一律挂在 projects 上（topics 只是分类
 * 标签，靠 projects.source_topic_id 关联；一本书的卡片挂在这本书自己的项目下，见
 * ensureBookProject）。所以取画布之前先把 topic/book 翻成 project，翻不到就如实说明——
 * 直接拿 topic_id 当 scope 查只会一路查回空画布，而库里明明有数据。
 *
 * 本批次四件工具全部只读，不改书库、不改画布（翻译也只查不建，不会替用户建项目）。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './env';
import { matchBooks } from './agentV2/agent/toolRuntime';
import { READ_OUTLINE_MAX_NODES } from './agentV2/agent/tools';
import { bookRef, parseRef } from './agentV2/protocol';
import { legacyMaterialsOf } from './canvas/outlineRead';
import type { BookSearchInput } from './agentV2/research/tools/searchBooks';
import type { NormalizedSearchResult } from './agentV2/protocol';
import type { OutlineNodeDetail, OutlineSkeleton, OutlineSkeletonNode } from './canvas/outlineRead';
import type { CanvasCluster, CanvasData, CanvasMaterial } from './canvas/types';
import type { Book } from '@/types/book';

/** 本批次对外暴露的工具名（薄桥的工具清单照它写） */
export const MCP_TOOLS = ['list_books', 'search_library', 'read_excerpts', 'read_outline'] as const;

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
  loadBookCanvas: (bookId: string) => Promise<CanvasData>;
  loadProjectCanvas: (projectId: string) => Promise<CanvasData>;
  loadMaterials: (clusterIds: string[]) => Promise<CanvasMaterial[]>;
  /** 注：这两件的「topicId」其实收的是**项目 id**（outlineRead 内部走 topicScope = project 镜头） */
  loadOutlineSkeleton: (projectId: string) => Promise<OutlineSkeleton>;
  loadOutlineNodeDetails: (projectId: string, nodeIds: string[]) => Promise<OutlineNodeDetail[]>;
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
  loadBookCanvas: async bookId => (await import('./canvas/read')).loadScope({ kind: 'book', id: bookId }),
  loadProjectCanvas: async projectId =>
    (await import('./canvas/read')).loadScope({ kind: 'project', id: projectId }),
  loadMaterials: async clusterIds =>
    (await import('./canvas/materials')).loadMaterialsByClusters(clusterIds),
  loadOutlineSkeleton: async projectId =>
    (await import('./canvas/outlineRead')).loadOutlineSkeleton(projectId),
  loadOutlineNodeDetails: async (projectId, nodeIds) =>
    (await import('./canvas/outlineRead')).loadOutlineNodeDetails(projectId, nodeIds),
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

const EMPTY_CANVAS: CanvasData = { clusters: [], nodes: [], edges: [] };

/**
 * 主题 id → 画布项目：主题要先升级成研究项目才有画布，关联落在 projects.source_topic_id
 * （同 TopicsView 的 projectMap 口径）。宽容一点：传进来的本就是项目 id 也认——两个名字空间
 * 都叫「主题」，不该逼 Claude 猜自己手里那个 id 是哪一种。
 */
function resolveTopicProject(projects: McpProjectRef[], id: string): McpProjectRef | null {
  return projects.find(project => project.id === id)
    ?? projects.find(project => project.sourceTopicId === id)
    ?? null;
}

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

/**
 * 这张卡算不算「这本书的」：book 锚簇看锚点，project 锚簇看来源书（BEV-207 来源固化）。
 * 单成员项目整份就是这本书的画布，来源书没记全的老卡也一并算进来；多书项目则严格按来源书
 * 挑，免得把别人的卡当成这本书的摘录端出去。
 */
function clusterOfBook(cluster: CanvasCluster, bookId: string, soleMember: boolean): boolean {
  if (cluster.bookId === bookId || cluster.sourceBookId === bookId) return true;
  return soleMember && cluster.projectId != null;
}

/** 按 id 去重合并（项目全景已含成员书的 book 锚簇，与 book 镜头的结果天然重叠） */
function mergeById<T extends { id: string }>(...lists: T[][]): T[] {
  const merged = new Map<string, T>();
  for (const list of lists) {
    for (const item of list) if (!merged.has(item.id)) merged.set(item.id, item);
  }
  return [...merged.values()];
}

// ── 四件只读工具 ───────────────────────────────────────────────────────────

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

/** 观点陈述：簇标题优先，未命名回退簇内首个节点 label（同 outlineRead.statementOf 的口径） */
function statementOf(title: string | null | undefined, labels: string[]): string {
  return title?.trim() || labels[0]?.trim() || '（未命名）';
}

/**
 * 读某本书的摘录：这本书画布上的卡片（观点 + 挂在它下面的材料原文）。
 * 取数走「这本书的项目镜头 ∪ book 镜头」+ loadMaterialsByClusters：整理成果基本都在项目那侧
 * （project 锚簇），book 锚那侧只剩少量老节点，两边按簇 id 去重合并，一条都不丢。
 * 没有 canvas_materials 行的旧卡回退 legacyMaterialsOf（正文散在节点详情里）。
 */
async function readExcerpts(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const bookId = requiredArg(args, 'book_id', 'bookId');
  const project = resolveBookProject(await deps.listProjects(), bookId);
  const [bookCanvas, projectCanvas] = await Promise.all([
    deps.loadBookCanvas(bookId),
    project ? deps.loadProjectCanvas(project.id) : Promise.resolve(EMPTY_CANVAS),
  ]);
  const soleMember = project?.sourceBookIds.length === 1;
  const canvas: CanvasData = {
    clusters: mergeById(
      projectCanvas.clusters.filter(cluster => clusterOfBook(cluster, bookId, soleMember)),
      bookCanvas.clusters,
    ),
    nodes: mergeById(projectCanvas.nodes, bookCanvas.nodes),
    edges: [],
  };
  const scope = project ? { project_id: project.id, project_name: project.name } : {};
  if (canvas.clusters.length === 0) {
    return {
      book_id: bookId,
      ...scope,
      cards: [],
      note: project
        ? '这本书还没有整理过的卡片或摘录。'
        : '这本书还没有画布（在 app 里打开它、整理出卡片之后才有内容可读）。',
    };
  }

  const materials = await deps.loadMaterials(canvas.clusters.map(cluster => cluster.id));
  const byCluster = new Map<string, CanvasMaterial[]>();
  for (const material of materials) {
    const list = byCluster.get(material.clusterId) ?? [];
    list.push(material);
    byCluster.set(material.clusterId, list);
  }

  const cards = canvas.clusters.slice(0, EXCERPT_CARDS_MAX).map(cluster => {
    const labels = canvas.nodes
      .filter(node => node.clusterId === cluster.id && node.nodeType !== 'content')
      .map(node => node.label);
    const own = byCluster.get(cluster.id) ?? [];
    const excerpts = own.length > 0
      ? own.map(material => ({
        text: clip(material.content),
        ...(material.block?.title ? { title: material.block.title } : {}),
        ...(material.role ? { role: material.role } : {}),
      }))
      : legacyMaterialsOf(cluster, canvas.nodes).map(item => ({ text: clip(item.content) }));
    return {
      id: cluster.id,
      kind: cluster.nodeKind ?? 'claim',
      statement: statementOf(cluster.title, labels),
      excerpts,
    };
  });

  return {
    book_id: bookId,
    ...scope,
    total_cards: canvas.clusters.length,
    ...(canvas.clusters.length > EXCERPT_CARDS_MAX ? { truncated: true } : {}),
    cards,
  };
}

function outlineNodeView(node: OutlineSkeletonNode): unknown {
  return {
    id: node.id,
    kind: node.kind,
    text: node.text,
    material_count: node.materials,
    relation_count: node.relations,
    ...(node.userEdited ? { user_edited: true } : {}),
    ...(node.children ? { children: node.children.map(outlineNodeView) } : {}),
  };
}

function outlineDetailView(detail: OutlineNodeDetail): unknown {
  return {
    id: detail.id,
    kind: detail.kind,
    text: detail.text,
    ...(detail.chapterTitle ? { chapter: detail.chapterTitle } : {}),
    ...(detail.userEdited ? { user_edited: true } : {}),
    materials: detail.materials.map(material => ({
      text: clip(material.content),
      ...(material.title ? { title: material.title } : {}),
      ...(material.role ? { role: material.role } : {}),
    })),
    relations: detail.relations.map(relation => ({
      direction: relation.direction,
      ...(relation.type ? { type: relation.type } : {}),
      ...(relation.label ? { label: relation.label } : {}),
      other_id: relation.otherId,
      other_text: relation.otherText,
    })),
  };
}

/**
 * 读画布大纲：不传 node_ids 即骨架（章 → 观点 / 问题 → 材料数），传了就展开那几个节点的
 * 材料与关系。参数形态照 read_outline 的 schema：topic_id 必填、node_ids 单次有上限。
 * 入参的 topic_id 先翻成承载画布的项目再取数（见文件头的 id 名字空间那段）。
 */
async function readOutline(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const topicId = requiredArg(args, 'topic_id', 'topicId');
  const project = resolveTopicProject(await deps.listProjects(), topicId);
  // 没画布不是错，是这个主题还没被整理过：回 ok + 说明，让 Claude 换个主题而不是反复重试
  if (!project) {
    return {
      topic_id: topicId,
      chapters: [],
      inbox: [],
      note: '这个主题还没有画布（主题要先在 app 里升级成研究项目、整理出卡片才有大纲）。',
    };
  }
  const scope = { topic_id: topicId, project_id: project.id, project_name: project.name };

  const nodeIds = asStringArray(args.node_ids ?? args.nodeIds).slice(0, READ_OUTLINE_MAX_NODES);
  if (nodeIds.length > 0) {
    const details = await deps.loadOutlineNodeDetails(project.id, nodeIds);
    const missing = nodeIds.filter(id => !details.some(detail => detail.id === id));
    return {
      ...scope,
      nodes: details.map(outlineDetailView),
      ...(missing.length > 0 ? { not_found: missing } : {}),
    };
  }

  const skeleton = await deps.loadOutlineSkeleton(project.id);
  return {
    ...scope,
    outline_version: skeleton.outlineVersion,
    chapters: skeleton.chapters.map(chapter => ({
      id: chapter.id,
      title: chapter.title,
      nodes: chapter.nodes.map(outlineNodeView),
    })),
    inbox: skeleton.inbox.map(outlineNodeView),
  };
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
    case 'read_outline': return readOutline(args, deps);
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
