/**
 * server.ts — reading-mcp：Reading 的无头 MCP 服务（stdio）。
 *
 * 与被它取代的薄桥（mcpb-bridge）的根本差别：**读工具在本进程里执行**，直接开用户的
 * SQLite 库（WAL，与 app 同时开着也安全），app 关着照样能查订阅、逛主题、看关系图。
 * 写工具（manage_feeds / manage_topics / edit_page）仍需 app 在跑：抓取正文、归类、
 * 写 wiki 文件与建索引都在 app 内（见 appBridge.ts）。
 *
 * 工具面 V2（2026-09-21）：对外六件，按 app 的 tab 切，批 5 之后六件全部接线。读三件里
 * check_feeds（批 1）与 browse_topics（批 2）在本进程里执行，get_relation_map 只在 app 侧跑
 * （页面关系存在 wiki 文件里）；写三件照常转发给 app。
 * 读工具**先试 app**：开着就转发过去（那侧能拉新、能现抓全文），没开才在本进程里直读库。
 *
 * 两条纪律照抄薄桥：
 *  1. **stdout 只属于 MCP 协议**，任何日志一律走 stderr，否则会把协议流搅坏；
 *  2. 错误一律走 `isError` 的文字回复而不是抛出——模型要能读懂那句话并自我纠正
 *     （改参数重试、或如实告诉用户「app 没开」）。
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { openAppDb } from '@reading/core/db/node';
import { createNodeToolDeps } from '@reading/core/node';
import {
  TOOLS,
  MCP_TOOLS,
  READONLY_MCP_TOOLS,
  RELATION_MAP_APP_REQUIRED,
  browseTopics,
  checkFeeds,
  McpToolError,
  pendingToolError,
  type McpToolDeps,
} from '@reading/core/tools';

import { AppBridgeError, callApp, isAppRunning } from './appBridge.js';

const log = (message: string) => process.stderr.write(`${message}\n`);

const db = await openAppDb();
const deps = createNodeToolDeps(db);

const server = new Server(
  { name: 'reading-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

/**
 * 读三件在本进程里查库（app 关着也能用）——**除了 get_relation_map**：页面之间的关系只存在
 * wiki 文件里，本地这一侧根本读不到，半张图比没有更误导，所以整件直接让用户去开 app。
 *
 * 本地这一档是**降级版**：依赖里没有 app 独有的那几件能力（拉新、现抓全文、读 wiki 页面），
 * 工具自己会在返回里注明——browse_topics 只按 books / topics 两张表回答，读页面那一档直接拒绝。
 */
async function readLocally(
  tool: string,
  args: Record<string, unknown>,
  toolDeps: McpToolDeps,
): Promise<unknown> {
  switch (tool) {
    case 'check_feeds': return checkFeeds(args, toolDeps);
    case 'browse_topics': return browseTopics(args, toolDeps);
    case 'get_relation_map': throw new McpToolError(RELATION_MAP_APP_REQUIRED);
    // 只读清单里新添的工具还没写本地这一档时会落到这里，照旧说一句人话
    default: throw pendingToolError(tool);
  }
}

async function execute(tool: string, args: Record<string, unknown>): Promise<unknown> {
  if ((READONLY_MCP_TOOLS as readonly string[]).includes(tool)) {
    // app 开着就交给它：同一份工具实现，但那侧的依赖带着拉新与抓全文，答案更全
    if (await isAppRunning()) return callApp(tool, args);
    return readLocally(tool, args, deps);
  }
  // 写三件：转发给在跑的 app，没开就如实说（见 appBridge.ts）
  if (MCP_TOOLS.includes(tool)) return callApp(tool, args);
  throw new Error(`未知工具「${tool}」，可用工具：${MCP_TOOLS.join(' / ')}。`);
}

server.setRequestHandler(CallToolRequestSchema, async request => {
  const { name, arguments: args } = request.params;
  try {
    const result = await execute(name, (args ?? {}) as Record<string, unknown>);
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (e) {
    const message = e instanceof AppBridgeError || e instanceof Error
      ? e.message
      : `调用失败：${String(e)}`;
    log(`[reading-mcp] 工具「${name}」失败：${message}`);
    return { content: [{ type: 'text', text: message }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
log('[reading-mcp] 已就绪（stdio，本地直连数据库）');
