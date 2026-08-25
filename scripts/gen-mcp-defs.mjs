/**
 * gen-mcp-defs.mjs — 把 core 的工具清单派生一份给 .mcpb 薄桥。
 *
 * 唯一来源是 `packages/core/src/tools/defs.ts`（name / description / inputSchema 都在那里）。
 * 薄桥是独立打包的纯 JS 包（`mcpb pack` 只收自己目录下的文件，import 不到 core 的 TS 源码），
 * 所以要一份字面副本：`mcpb-bridge/tool-defs.generated.js`，随批 6 的 .mcpb 改造与薄桥一起删。
 *
 * 改了 defs.ts 就跑 `pnpm gen:mcp-defs`，忘了跑会被 tests/mcpToolDefs.test.ts 挡下。
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeDefs = path.join(root, 'mcpb-bridge/tool-defs.generated.js');

const banner = (source) =>
  '/* eslint-disable */\n'
  + `// 本文件由 scripts/gen-mcp-defs.mjs 从 ${source} 生成，**请勿手改**。\n`
  + '// 改描述改源文件，然后 `pnpm gen:mcp-defs`。\n';

const { TOOLS } = await import(path.join(root, 'packages/core/src/tools/defs.ts'));
writeFileSync(
  bridgeDefs,
  banner('packages/core/src/tools/defs.ts')
  + '\n/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */\n'
  + `export const TOOLS = ${JSON.stringify(TOOLS, null, 2)};\n`,
);

console.log(`已生成：${path.relative(root, bridgeDefs)}`);
