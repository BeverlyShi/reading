/**
 * server.ts — reading-mcp：Reading 的无头 MCP 服务（stdio）。
 *
 * 与被它取代的薄桥（mcpb-bridge）的根本差别：**工具在本进程里执行**，直接开用户的
 * SQLite 库（WAL，与 app 同时开着也安全），app 关着照样能逛书库、检索、读上下文与摘录、
 * 读大纲和检查画布。写工具仍需 app 在跑：import_article、revise_outline、present_outline
 * 与三件资产创作工具的写入编排都在 app 内（见 appBridge.ts）。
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
  browseLibrary,
  inspectCanvasPresentation,
  readExcerpts,
  readOutline,
  readSourceContext,
  searchLibrary,
  MCP_TOOLS,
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

async function execute(tool: string, args: Record<string, unknown>): Promise<unknown> {
  switch (tool) {
    case 'browse_library': return browseLibrary(args, deps);
    case 'search_library': return searchLibrary(args, deps);
    case 'read_source_context': return readSourceContext(args, deps);
    case 'read_excerpts': return readExcerpts(args, deps);
    case 'read_outline': return readOutline(args, deps);
    case 'inspect_canvas_presentation': return inspectCanvasPresentation(args, deps);
    // 六件写工具：转发给在跑的 app，没开就如实说（见 appBridge.ts）
    case 'import_article': return callApp(tool, args);
    case 'revise_outline': return callApp(tool, args);
    case 'present_outline': return callApp(tool, args);
    case 'upsert_canvas_asset_draft': return callApp(tool, args);
    case 'preview_canvas_asset_draft': return callApp(tool, args);
    case 'publish_canvas_asset': return callApp(tool, args);
    // 只读，但草稿的审核状态归 app 那一侧管（面板在那儿），一并转发
    case 'inspect_canvas_asset_review': return callApp(tool, args);
    default:
      throw new Error(`未知工具「${tool}」，可用工具：${MCP_TOOLS.join(' / ')}。`);
  }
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
