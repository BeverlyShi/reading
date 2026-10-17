/**
 * gen-mcp-defs.mjs — 把 core 的工具清单派生一份给 .mcpb 薄桥。
 *
 * 唯一来源是 `packages/core/src/tools/defs.ts`（name / summary / rules / inputSchema 都在那里），
 * 中文版与英文版两份都生成，薄桥列工具时按 app 的界面语言选一份。说明取 `toolDefs(lang)` 的默认
 * 'mcp' 拼法（summary + 空行 + rules），薄桥不需要知道两层。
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

const { toolDefs } = await import(path.join(root, 'packages/core/src/tools/defs.ts'));
const TOOLS = toolDefs('zh');
const TOOLS_EN = toolDefs('en');
writeFileSync(
  bridgeDefs,
  banner('packages/core/src/tools/defs.ts')
  + '\n/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */\n'
  + `export const TOOLS = ${JSON.stringify(TOOLS, null, 2)};\n`
  + '\n/** 英文版工具清单（界面语言为英文时用），与 core 的 TOOLS_EN 逐字一致。 */\n'
  + `export const TOOLS_EN = ${JSON.stringify(TOOLS_EN, null, 2)};\n`,
);

console.log(`已生成：${path.relative(root, bridgeDefs)}`);
