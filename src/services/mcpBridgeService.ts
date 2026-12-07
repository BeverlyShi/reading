/**
 * mcpBridgeService.ts — MCP 工具调用的前端执行端（MCP 接入批次 1）
 *
 * Rust 侧 mcp_endpoint 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，
 * 工具真正的执行落在这里：按工具名分发 → 复用 agent 那几件工具的取数链路 → 把结果
 * invoke 回 Rust（`mcp_tool_result`），由 Rust 写回 HTTP 应答。
 *
 * 工具的**语义层已迁到 `@reading/core/tools`**（无头 MCP 与 app 共用同一份实现，
 * 见 packages/mcp）；本文件只剩三件事：生产取数依赖（Tauri 链路）、写工具的实现、
 * 以及回执回传给 Rust。
 *
 * 知识库改造 · 批0b：大纲与画布呈现整体退役，read_outline / revise_outline /
 * present_outline / inspect_canvas_presentation 与四件画布资产工具整条线已删（含 core
 * 那份工具定义与无头侧的接线）。
 *
 * 工具面 V2（2026-09-21）：对外六件，按 app 的 tab 切——check_feeds / manage_feeds（订阅）、
 * browse_topics / manage_topics / edit_page（主题）、get_relation_map（地图）。批 1 接上了订阅
 * 两件、批 2 接上了 browse_topics、批 3 接上了 manage_topics、批 4 接上了 edit_page（语义层都在
 * core，本文件只补取数与写入依赖：订阅那几件、wiki 页面索引与单页读取、主题的新建 / 改名 /
 * 改状态 / 删除 / 归属、页面的建 / 写 / 改页头 / 删）、批 5 接上了 get_relation_map（建图的引擎
 * 是 app 内那份 relationMap.ts，core 只拿一张窄图算概览与邻域）。
 * 工具面 V3 批 4（2026-10-17）：get_relation_map 并进 browse_topics 的 map，七件收成六件；
 * write_feed_digest 并进 edit_page（kind=速递），manage_feeds 补齐 list / update / mark。
 * 页面写盘之后除了刷单页索引，还要 noteExternalWrite 通知正开着这一页的编辑器（撞写防护，
 * 见 useWikiDocument）：没有未保存改动就自动重载，有就出提示条让用户选一边。
 * browse_library 已从清单下架（由 browse_topics 取代），实现留着给后面批次复用；import_article
 * 整件退役，它的导入链路由 manage_topics(move) 在 core 里接手；search_library /
 * read_source_context 同样只下架不删，等 RAG 恢复。
 *
 * 信息速递（2026-10-10）：写速递（工具面 V3 起是 edit_page 的 create、kind=速递，原先单独一件工具）
 * 与 check_feeds 的分类 / 速递素材档接上了分类、按到达时间取条目与速递文件那几件依赖。速递是 wiki 根下不进索引的 digests/YYYY-MM-DD.md，
 * 经 wikiService 落盘后广播 `reading:digest-written`（detail.date），订阅页据此重读。
 *
 * 云端中转（2026-10-14）：Rust 的 relay_client 把中转转来的 tools/list、tools/call 也 emit 成同一个
 * `mcp-tool-call` 事件（多带 method 字段），tools/list 在这里按界面语言从 core 的 toolDefs 产出。
 *
 * 现场（工具面 V3 批 2c，2026-10-15）：第七件 get_app_context 回答「用户此刻在 app 里看着什么」，
 * 读的是界面状态而不是数据，组装在 appContextService（App / usePageTabs 把导航与标签发布过去）。
 *
 * 两条纪律不变：
 *  1. **取数一律复用既有链路**（find_books 的 matchBooks、search_book 的 searchBooks），
 *     不为 MCP 另写一套查询——两套查询迟早漂移；
 *  2. **出参是给 Claude 看的纯数据**：字段名语义化、单条正文截断、条数有上限，
 *     不返回 app 内部对象（NormalizedSearchResult 那些字段它读不懂也用不上）。
 *
 * 只读工具不改书库；写工具复用 app 内既有的链路，本文件只做分发与依赖接线。
 *
 * 拆分（2026-12，架构评审任务 6b）：生产依赖按工具类拆到 mcpBridge/ 下——
 * feedDeps（订阅与速递）、importDeps（资料库读取与导入），共用的 wiki 小工具在 mcpBridge/shared。
 * 本文件只剩依赖拼装、分发、tools/list 与回执回传。
 * 任务 14b：主题与页面那四件（browse_topics / manage_topics / manage_files / edit_page，速递除外）搬进知识库服务执行，
 * topicDeps 删了；看图、画 PDF 页、导入由服务反向问界面（services/api/uiHandlers）。
 */

import { currentUiLanguage } from '@/i18n';
import { captureAppContext } from './appContextService';
import { invoke, listen } from '@/platform';
import {
  MCP_TOOLS as CORE_MCP_TOOLS,
  McpToolError,
  asString,
  browseTopics,
  checkFeeds,
  editPage,
  manageFeeds,
  manageTopics,
  manageFiles,
  transcribeMedia,
  toolDefs,
  type McpToolDefOut,
  type McpToolDeps as CoreMcpToolDeps,
  type McpToolReply,
  callServiceTool,
  runsInService,
} from '@reading/core/tools';
import { isTauri } from './env';
import { feedMcpToolDeps } from './mcpBridge/feedDeps';
import { importMcpToolDeps } from './mcpBridge/importDeps';

export { McpToolError };
export type { McpToolReply } from '@reading/core/tools';

/** 本批次对外暴露的工具名（薄桥的工具清单照它写） */
export const MCP_TOOLS = CORE_MCP_TOOLS;

/**
 * 一次工具调用的执行依赖：core 那份取数与写入依赖 + 回执。
 * 生产接线见 productionMcpToolDeps，单测一律自己传桩。
 */
export interface McpToolDeps extends CoreMcpToolDeps {
  /** 把结局回传给 Rust，由它写回 HTTP 应答 */
  reportResult: (reply: McpToolReply) => Promise<void>;
}

/**
 * 生产依赖：三份按工具类拆开的依赖拼在一起，再加界面语言与回执。
 * 取数模块一律动态 import：bookService 挂着 pdfjs、searchBooks 挂着向量检索与精排，
 * 静态引进来会让本模块（以及 App 启动时的监听注册）在加载阶段就把那两条重链拖起来。
 */
export const productionMcpToolDeps: McpToolDeps = {
  uiLanguage: async () => currentUiLanguage(),
  ...importMcpToolDeps,
  ...feedMcpToolDeps,
  reportResult: async reply => {
    await invoke('mcp_tool_result', {
      id: reply.id,
      ok: reply.ok,
      result: reply.result ?? null,
      error: reply.error ?? null,
    });
  },
};

// ── 分发与回传 ─────────────────────────────────────────────────────────────

export async function executeMcpTool(
  tool: string,
  args: Record<string, unknown>,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<unknown> {
  // 主题与页面那四件在知识库服务里执行（任务 14b）：本地 MCP、中转、助手都直连服务，到不了这里；
  // 万一到了（老版本的调用方）也交给服务，别在界面里另走一套写入。单测传自己的桩时照旧在这里跑
  if (deps === productionMcpToolDeps && runsInService(tool, args)) {
    return callServiceTool((await import('./api')).getApi(), tool, args);
  }
  // 对外七件（批 5 起全部接上真实现）；写速递是 edit_page 的 create、kind=速递，同一份 deps 交给 core。
  // get_app_context 不走 deps：现场是界面状态，由 appContextService 现取（工具面 V3 批 2c）
  switch (tool) {
    case 'check_feeds': return checkFeeds(args, deps);
    case 'manage_feeds': return manageFeeds(args, deps);
    case 'browse_topics': return browseTopics(args, deps);
    case 'manage_topics': return manageTopics(args, deps);
    case 'manage_files': return manageFiles(args, deps);
    case 'edit_page': return editPage(args, deps);
    case 'transcribe_media': return transcribeMedia(args, deps);
    // full: true 只有内置助手的位置行带（要选中文字全文）；外部 Claude 不传，照旧截到 2000 字
    case 'get_app_context': return captureAppContext(new Date(), { fullSelection: args.full === true });
    default:
      // i18n-exception: 返回给 Claude 的 MCP 结果
      throw new McpToolError(`未知工具「${tool}」，可用工具：${MCP_TOOLS.join(' / ')}。`);
  }
}

/**
 * tools/list 的应答：按当前界面语言给中文或英文版工具说明。与 packages/mcp 的 listTools 同一口径
 * （都取 core 的 toolDefs），云端中转列工具时走这里。
 */
export async function listMcpTools(
  deps: Pick<McpToolDeps, 'uiLanguage'> = productionMcpToolDeps,
): Promise<{ tools: McpToolDefOut[] }> {
  return { tools: toolDefs(await deps.uiLanguage()) };
}

interface McpToolCall {
  id: number;
  /** MCP 方法：本地端口只发 tools/call；云端中转还会发 tools/list（不带 tool） */
  method: 'tools/call' | 'tools/list';
  tool: string;
  args: Record<string, unknown>;
}

/** 事件 payload 形状校验：id 必须有；tools/call 还必须有 tool，args 不是对象按空对象处理 */
function normalizeCall(raw: unknown): McpToolCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;
  const id = typeof payload.id === 'number' ? payload.id : Number.NaN;
  if (!Number.isFinite(id)) return null;
  if (payload.method === 'tools/list') return { id, method: 'tools/list', tool: '', args: {} };
  const tool = asString(payload.tool).trim();
  if (!tool) return null;
  const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
    ? payload.args as Record<string, unknown>
    : {};
  return { id, method: 'tools/call', tool, args };
}

/**
 * 执行一次工具调用（或列一次工具）并把结局回传 Rust。任何异常都翻成 ok:false 的回执——
 * 不回执那一侧只能干等到超时，用户看到的是「Claude 卡住了」。
 * 本地端口（.mcpb 薄桥）与云端中转来的调用走同一条路，Rust 那边各自把回执包成自己的应答。
 */
export async function handleMcpToolCall(
  raw: unknown,
  deps: McpToolDeps = productionMcpToolDeps,
): Promise<void> {
  const call = normalizeCall(raw);
  if (!call) {
    console.warn('[mcp] Invalid call payload (missing id or tool); ignored:', raw);
    return;
  }
  let reply: McpToolReply;
  try {
    const result = call.method === 'tools/list'
      ? await listMcpTools(deps)
      : await executeMcpTool(call.tool, call.args, deps);
    reply = { id: call.id, ok: true, result };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn(`[mcp] ${call.method === 'tools/list' ? 'tools/list' : `Tool "${call.tool}"`} failed:`, e);
    reply = { id: call.id, ok: false, error: message };
  }
  try {
    await deps.reportResult(reply);
  } catch (e) {
    console.error('[mcp] Failed to send reply:', e);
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
    console.warn('[mcp] Failed to register listener:', err);
  });
}
