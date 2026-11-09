#!/usr/bin/env node
/**
 * server.js — Reading 的 MCP stdio 服务器入口（.mcpb 扩展的 entry_point）
 *
 * Claude 桌面版把本进程当成一个 MCP 服务器（stdio 通道），它调工具 → 本进程转发给
 * 本机 Reading app 的 `POST /mcp/call` → 把应答原样交回去。转发细节全在 bridge.js。
 *
 * 两条纪律：
 *  1. **stdout 只属于 MCP 协议**，任何日志一律走 stderr，否则会把协议流搅坏；
 *  2. 工具结果不解析不加工，JSON.stringify 后当一段 text 回去（只把顶层 images 拆成图片块，见 toContent）。
 *
 * 配置来自 .mcpb 的 user_config（manifest 里映射成环境变量）：
 *  READING_TOKEN — 必填，与浏览器插件同一个 token；READING_PORT — 可选，留空即自动探测。
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { BridgeError, createBridge, toolsFor } from './bridge.js';

const log = message => process.stderr.write(`${message}\n`);

/**
 * 结果带顶层 images（[{ mime, data }]，browse_topics read 看图时有）就拆成 MCP 的 image 块，其余照旧一段 JSON 文字。
 * 与 core 的 mcpToolContent（packages/core/src/tools/toolImages.ts）同一拆法；本包不依赖 core，抄一份。
 */
function toContent(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result) || !('images' in result)) {
    return [{ type: 'text', text: JSON.stringify(result) }];
  }
  const { images, ...rest } = result;
  const list = Array.isArray(images)
    ? images.filter(image => typeof image?.mime === 'string' && typeof image?.data === 'string' && image.data)
    : [];
  return [
    { type: 'text', text: JSON.stringify(rest) },
    ...list.map(image => ({ type: 'image', data: image.data, mimeType: image.mime })),
  ];
}

const token = (process.env.READING_TOKEN ?? '').trim();
const port = Number.parseInt(process.env.READING_PORT ?? '', 10);

if (!token) {
  // 不退出：退了 Claude 只会显示「扩展崩溃」，不如让工具调用回一句人话
  log('[bridge] 未配置 token，工具调用会失败。请在扩展配置里填入 Reading 的插件 token。');
}

const bridge = createBridge({
  token,
  ...(Number.isFinite(port) ? { port } : {}),
  log,
});

const server = new Server(
  { name: 'reading-sby-mcp', version: '0.2.0' },
  { capabilities: { tools: {} } },
);

// 工具说明按 app 的界面语言给中文或英文版；问不到（app 没开 / 旧版 app）按中文
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsFor(await bridge.uiLanguage()) }));

server.setRequestHandler(CallToolRequestSchema, async request => {
  const { name, arguments: args } = request.params;
  try {
    const result = await bridge.call(name, args ?? {});
    return { content: toContent(result) };
  } catch (e) {
    // 一律走 isError 而不是抛出：模型能看到这句话并自己决定改参数重试还是告诉用户
    const message = e instanceof BridgeError ? e.message : bridge.messages().callFailed(e?.message ?? e);
    log(`[bridge] 工具「${name}」失败：${message}`);
    return { content: [{ type: 'text', text: message }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
log('[bridge] Reading MCP 桥已就绪（stdio）');
