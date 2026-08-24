/**
 * gen-mcp-defs.mjs — 把「文档即描述」的两处派生产物生成出来。
 *
 * 工具描述是给模型看的提示词，写在 md 里最顺手（`packages/core/src/tools/docs/*.md`），
 * 但 md 没法被前端 Vite 构建、无头 MCP、vitest 三处同时可靠地 import——`?raw` 只有 Vite 认，
 * `fs.readFileSync` 又会把 `node:fs` 拖进浏览器包。所以 md 是**唯一的书写处**，由本脚本派生：
 *
 *  1. `packages/core/src/tools/docs/generated.ts` —— 描述文本的 TS 副本，defs.ts 从它取值；
 *  2. `mcpb-bridge/tool-defs.generated.js` —— 薄桥（独立打包的纯 JS 包，`mcpb pack` 只收自己
 *     目录下的文件）用的工具清单副本，随批 6 的 .mcpb 改造与薄桥一起删。
 *
 * 改描述改 md，然后 `pnpm gen:mcp-defs`。忘了跑会被两个测试挡下（core 的 toolDocs.test.ts
 * 比对 md 与 generated.ts，tests/mcpToolDefs.test.ts 比对薄桥与 core）。
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'packages/core/src/tools/docs');
const generatedTs = path.join(docsDir, 'generated.ts');
const bridgeDefs = path.join(root, 'mcpb-bridge/tool-defs.generated.js');

const banner = (source) =>
  '/* eslint-disable */\n'
  + `// 本文件由 scripts/gen-mcp-defs.mjs 从 ${source} 生成，**请勿手改**。\n`
  + '// 改描述改源文件，然后 `pnpm gen:mcp-defs`。\n';

// 1. md → TS 字符串表
const docs = readdirSync(docsDir)
  .filter(name => name.endsWith('.md'))
  .sort()
  .map(name => [name.replace(/\.md$/, ''), readFileSync(path.join(docsDir, name), 'utf8').trim()]);

writeFileSync(
  generatedTs,
  banner('同目录的 *.md')
  + '\n/** 工具名 → 该工具的完整描述（md 原文）。 */\n'
  + 'export const TOOL_DOCS: Record<string, string> = {\n'
  + docs.map(([name, text]) => `  ${name}: ${JSON.stringify(text)},\n`).join('')
  + '};\n',
);

// 2. defs.ts → 薄桥的字面副本（import 要在 generated.ts 写好之后）
const { TOOLS } = await import(path.join(root, 'packages/core/src/tools/defs.ts'));
writeFileSync(
  bridgeDefs,
  banner('packages/core/src/tools/defs.ts')
  + '\n/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */\n'
  + `export const TOOLS = ${JSON.stringify(TOOLS, null, 2)};\n`,
);

console.log(`已生成：${path.relative(root, generatedTs)}、${path.relative(root, bridgeDefs)}`);
