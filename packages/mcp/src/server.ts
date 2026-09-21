/**
 * server.ts — reading-mcp：Reading 的无头 MCP 服务（stdio）。
 *
 * 与被它取代的薄桥（mcpb-bridge）的根本差别：**读工具在本进程里执行**，直接开用户的
 * SQLite 库（WAL，与 app 同时开着也安全），app 关着照样能查订阅、逛主题、看关系图。
 * 写工具（manage_feeds / manage_topics / edit_page）仍需 app 在跑：抓取正文、归类、
 * 写 wiki 文件与建索引都在 app 内（见 appBridge.ts）。
 *
 * 工具面 V2（2026-09-21）：对外六件，按 app 的 tab 切。批 0 只挂分发骨架——读三件在这里
 * 抛「还在开发中」，等批 1/2/5 各自接上实现；写三件照常转发给 app，由那侧回同一句话。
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
  pendingToolError,
  type McpToolDeps,
} from '@reading/core/tools';

import { AppBridgeError, callApp } from './appBridge.js';

const log = (message: string) => process.stderr.write(`${message}\n`);

const db = await openAppDb();
const deps = createNodeToolDeps(db);

const server = new Server(
  { name: 'reading-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

/**
 * 读三件在本进程里查库（app 关着也能用）。取数依赖已经接好，实现随批 1（check_feeds）、
 * 批 2（browse_topics）、批 5（get_relation_map）各自往这里填。
 */
async function readLocally(
  tool: string,
  _args: Record<string, unknown>,
  _deps: McpToolDeps,
): Promise<unknown> {
  throw pendingToolError(tool);
}

async function execute(tool: string, args: Record<string, unknown>): Promise<unknown> {
  if ((READONLY_MCP_TOOLS as readonly string[]).includes(tool)) {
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
