#!/usr/bin/env node
/**
 * bin/reading-mcp.js — `reading-mcp` 的可执行入口。
 *
 * core 与本包都是**源码直出 TS**（无构建步骤），故这里先挂上 tsx 的 ESM 加载器再进
 * server.ts。这是 Node 侧唯一需要知道「源码是 TS」的地方——MCP 客户端只看到一条
 * `node .../bin/reading-mcp.js` 的命令。
 */
import { register } from 'tsx/esm/api';

register();
await import('../src/server.ts');
