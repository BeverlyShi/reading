/**
 * gen-wiki-rules.mjs — 从 wiki 页面规范真源（packages/core/src/rules/wiki-rules.{zh,en}.md）生成：
 *
 *  1. packages/core/src/rules/wiki-rules.generated.ts：两份 md 的字面副本（浏览器、打包后的主进程直接 import，不读文件）；
 *  2. plugin/skills/reading-wiki/SKILL.md：插件技能，外部 Claude 读规范全文的地方（pack-plugin 打进插件包）；
 *  3. relay/src/instructions.generated.ts：云端中转 MCP initialize 的 instructions（中转是独立包，import 不到 core）。
 *
 * 生成物清单与写法在 packages/core/src/rules/outputs.ts。改了规范就跑 `pnpm gen:wiki-rules`，
 * 忘了跑会被 tests/wikiRules.test.ts 挡下。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const write = (rel, text) => {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  console.log(`已生成：${rel}`);
};

// 先写字面副本，再加载规则模块（outputs.ts 经 index.ts import 字面副本），生成其余几份
const copy = await import(path.join(root, 'packages/core/src/rules/copy.ts'));
write(copy.WIKI_RULES_COPY_FILE, copy.wikiRulesCopy({
  zh: readFileSync(path.join(root, copy.WIKI_RULES_SOURCE_FILES.zh), 'utf8'),
  en: readFileSync(path.join(root, copy.WIKI_RULES_SOURCE_FILES.en), 'utf8'),
}));
const { wikiRulesOutputs } = await import(path.join(root, 'packages/core/src/rules/outputs.ts'));
for (const [rel, text] of Object.entries(wikiRulesOutputs())) write(rel, text);
