#!/usr/bin/env node
/**
 * bin/reading-mcp.js — `reading-mcp` 的可执行入口。
 *
 * core 与本包都是**源码直出 TS**（无构建步骤），故这里先挂上 tsx 的 ESM 加载器再进
 * server.ts。这是 Node 侧唯一需要知道「源码是 TS」的地方——MCP 客户端只看到一条
 * `node .../bin/reading-mcp.js` 的命令。
 */
import { register } from 'tsx/esm/api';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// tsx 从 cwd 向上找 tsconfig：若 MCP 客户端以别的检出为工作目录启动（如主仓库根），
// 会命中那份 tsconfig 的 @reading/core 别名，把 core 解析到别的检出。钉死 cwd 到本包。
process.chdir(dirname(fileURLToPath(import.meta.url)));

register();
await import('../src/server.ts');
