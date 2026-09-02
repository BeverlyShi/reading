/**
 * mcpBridgeService.ts — MCP 工具调用的前端执行端（MCP 接入批次 1）
 *
 * Rust 侧 mcp_endpoint 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，
 * 工具真正的执行落在这里：按工具名分发 → 复用 agent 那几件工具的取数链路 → 把结果
 * invoke 回 Rust（`mcp_tool_result`），由 Rust 写回 HTTP 应答。
 *
 * 工具的**语义层已迁到 `@reading/core/tools`**（无头 MCP 与 app 共用同一份实现，
 * 见 packages/mcp）；本文件只剩三件事：生产取数依赖（Tauri 链路）、写工具 import_article
 * 的实现、以及回执回传给 Rust。
 *
 * 知识库改造 · 批0b：大纲与画布呈现整体退役，read_outline / revise_outline /
 * present_outline / inspect_canvas_presentation 与四件画布资产工具整条线已删（含 core
 * 那份工具定义与无头侧的接线）。
 *
 * 工具收敛（2026-09-02）：对外只剩 browse_library（唯一读入口，三档钻取到原文）与
 * import_article（唯一写入口）。search_library / read_source_context 建在索引产物上，
 * RAG 写侧断了之后对新书一律为空，故从清单下架——core 里的实现原样留着等 RAG 恢复。
 *
 * 两条纪律不变：
 *  1. **取数一律复用既有链路**（find_books 的 matchBooks、search_book 的 searchBooks），
 *     不为 MCP 另写一套查询——两套查询迟早漂移；
 *  2. **出参是给 Claude 看的纯数据**：字段名语义化、单条正文截断、条数有上限，
 *     不返回 app 内部对象（NormalizedSearchResult 那些字段它读不懂也用不上）。
 *
 * 只读工具不改书库；唯一的写工具 import_article 复用 app 内既有的导入链路，
 * 本文件只做分发与依赖接线。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  MCP_TOOLS as CORE_MCP_TOOLS,
  McpToolError,
  asString,
  browseLibrary,
  requiredArg,
  type McpToolDeps as CoreMcpToolDeps,
  type McpToolReply,
} from '@reading/core/tools';
import { isTauri } from './env';
import type { ChatImportOutcome, ChatImportSource } from './chatImportService';

export { McpToolError };
export type { McpToolReply } from '@reading/core/tools';

/** 本批次对外暴露的工具名（薄桥的工具清单照它写） */
export const MCP_TOOLS = CORE_MCP_TOOLS;

/**
 * 一次工具调用的执行依赖：core 的只读工具 + app 独有的 import_article 与回执。
 * 生产接线见 productionMcpToolDeps，单测一律自己传桩。
 */
export interface McpToolDeps extends CoreMcpToolDeps {
  /** 导入书架的编排层（解析 → 归类 → 超时转后台 → 建索引），同 agent 的 import_to_bookshelf */
  importToBookshelf: (sources: ChatImportSource[]) => Promise<ChatImportOutcome[]>;
  /** 把结局回传给 Rust，由它写回 HTTP 应答 */
  reportResult: (reply: McpToolReply) => Promise<void>;
}

/**
 * 生产依赖。取数模块一律动态 import：bookService 挂着 pdfjs、searchBooks 挂着向量检索与精排，
 * 静态引进来会让本模块（以及 App 启动时的监听注册）在加载阶段就把那两条重链拖起来。
 */
export const productionMcpToolDeps: McpToolDeps = {
  listBooks: async () => (await import('./bookService')).getAllBooks(),
  listTopics: async () => (await import('./bookService')).getAllTopics(),
  listIndexStatus: async () => (await import('./bookAnalysisService')).listBookIndexStatus(),
  // browse_library 第 3 档的原文：文章 / PDF 落在 content_raw，转写类回落逐句转写
  getBookRawText: async bookId => {
    const raw = await (await import('./contentRawService')).getContentRawText(bookId);
    if (raw.trim()) return raw;
    const blocks = await (await import('./transcriptReadService')).loadTranscriptBlocks(bookId);
    return blocks.map(block => block.text).join('\n\n');
  },
  findChunk: async chunkId => (await import('./readSectionService')).findParagraphChunk(chunkId),
  listChapterChunks: async chapterChunkId =>
    (await import('./readSectionService')).listChapterParagraphChunks(chapterChunkId),
  searchBooks: async input =>
    (await import('./agentV2/research/tools/searchBooks')).searchBooks(input),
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

// ── 导入文章（本侧唯一的写入工具） ──────────────────────────────────────────

/**
 * 按 URL 导入一篇文章 / 一期播客进书库。编排全在 chatImportService（解析、8 秒超时转后台、
 * 后台继续导入），这里只做三件事：拦掉不是网址的入参、先查一次重、把结构化结局翻成给
 * Claude 看的字段。
 *
 * 出参刻意窄：只有 url / title / book_id / status + 一句下一步。正文、摘要、主题都不返回——
 * 要读内容就拿 book_id 去 browse_library 第 3 档，一份内容不在两件工具里各摊一遍。
 */
async function importArticle(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const url = requiredArg(args, 'url', 'url');
  if (!/^https?:\/\//i.test(url)) {
    throw new McpToolError('url 必须是完整的网页地址（以 http:// 或 https:// 开头），未执行导入。');
  }

  // 查重走 source_url（同插件导入的口径）：命中就报已有那本，不再跑一遍解析
  const existing = await deps.findBookBySourceUrl(url);
  if (existing) {
    return {
      url,
      status: 'exists',
      book_id: existing.id,
      title: existing.title,
      note: '这个链接已经在书库里了，本次没有重复导入。要读它就把这个 book_id 传给 browse_library。',
    };
  }

  const [outcome] = await deps.importToBookshelf([{ kind: 'url', value: url }]);
  if (!outcome) throw new McpToolError('导入没有返回结果，这一条是否入库未知。请用 browse_library 查证后再向用户交代。');
  const base = {
    url,
    title: outcome.title,
    ...(outcome.bookId ? { book_id: outcome.bookId } : {}),
  };
  switch (outcome.status) {
    case 'imported':
      return {
        ...base,
        status: 'imported',
        note: '导入完成，落在「未整理」。要读正文就把这里的 book_id 传给 browse_library。',
      };
    case 'duplicate':
      return {
        ...base,
        status: 'exists',
        ...(outcome.importedAgo ? { imported_ago: outcome.importedAgo } : {}),
        note: '这本已经在书架里了，本次跳过，不是错误。要读它就把这里的 book_id 传给 browse_library。',
      };
    case 'transcribing':
      return {
        ...base,
        status: 'transcribing',
        note: '已导入，正在转写中——转写完成前读不到正文。过一会儿把 book_id 传给 browse_library 查看，别编内容。',
      };
    case 'background':
      return {
        ...base,
        status: 'background',
        note: '内容较大，没能在导入工具的等待窗口内导完，已转入后台继续导入。'
          + '过一会儿用 browse_library 查它是否入库，不要假装它已经导好了。',
      };
    default:
      return {
        ...base,
        status: 'failed',
        ...(outcome.errorCode ? { error_code: outcome.errorCode } : {}),
        reason: failureReason(outcome),
        note: '导入失败，如实告诉用户原因与下一步，不要重复尝试同一个地址。',
      };
  }
}

/**
 * 失败原因加一句下一步动作：光说「抓取失败」模型只会原地重试一遍，得告诉它换哪条路
 * （app 内的浏览器插件带着用户的登录态，抓得到反爬站点）。
 */
function failureReason(outcome: ChatImportOutcome): string {
  const reason = outcome.reason ?? '未知原因';
  if (outcome.errorCode === 'DESKTOP_ONLY') return reason;
  return `${reason}。这个链接本地抓不下来，建议让用户在 app 内用浏览器插件导入这一页。`;
}

// ── 分发与回传 ─────────────────────────────────────────────────────────────

export async function executeMcpTool(
  tool: string,
  args: Record<string, unknown>,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<unknown> {
  switch (tool) {
    // 唯一的读工具：三档钻取（主题总览 / 主题书单 / 一本书的原文）。
    case 'browse_library': return browseLibrary(args, deps);
    // 写入工具只在这一侧执行：无头 MCP 通过 appBridge 转发。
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
