/**
 * server.ts — reading-mcp：Reading 的无头 MCP 服务（stdio）。
 *
 * 与被它取代的薄桥（mcpb-bridge）的根本差别：**读工具在本进程里执行**，直接开用户的
 * SQLite 库（WAL，与 app 同时开着也安全），app 关着照样能查订阅、逛主题。
 * 写工具（manage_feeds / manage_topics / edit_page）仍需 app 在跑：抓取正文、归类、
 * 写 wiki 文件与建索引都在 app 内（见 appBridge.ts）。
 *
 * 工具面 V3 批 4（2026-10-17）：对外六件，按 app 的 tab 切。读两件 check_feeds 与 browse_topics 在本进程里执行
 * （browse_topics 的 map 只在 app 侧跑：页面关系存在 wiki 文件里），get_app_context 本地回「没有现场」；
 * 写三件照常转发给 app。
 * 信息速递（2026-10-10）曾单独成第 7 件工具，工具面 V3（2026-10-15）把它并进
 * edit_page(action=create, kind=速递)，对外回到六件：速递写数据，但只写 wiki 根下不进索引的
 * digests/，所以和读两件走同一条路——**先试 app**：开着就转发过去（那侧能拉新、能现抓全文、
 * 写完速递订阅页立刻刷新），没开才在本进程里执行。选路在 dispatch.ts。
 * tools/list 原样返回 core 的工具定义（含 annotations），见 listTools.ts。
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
import { mcpToolContent } from '@reading/core/tools';

import { AppBridgeError, callApp, isAppRunning } from './appBridge.js';
import { execute } from './dispatch.js';
import { listTools } from './listTools.js';

const log = (message: string) => process.stderr.write(`${message}\n`);

const db = await openAppDb();
const deps = createNodeToolDeps(db);

const server = new Server(
  { name: 'reading-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

// 工具说明按界面语言给中文或英文版，每次列工具时现读语言
server.setRequestHandler(ListToolsRequestSchema, () => listTools(deps));

server.setRequestHandler(CallToolRequestSchema, async request => {
  const { name, arguments: args } = request.params;
  try {
    const result = await execute(name, (args ?? {}) as Record<string, unknown>, { deps, isAppRunning, callApp });
    // 结果带 images（browse_topics read 看图、PDF 无字页）时拆成 image 内容块，其余照旧一段 JSON 文字
    return { content: mcpToolContent(result) };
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
