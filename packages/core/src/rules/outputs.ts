/**
 * rules/outputs.ts — 规范真源的生成物清单：仓库相对路径 → 全文。scripts/gen-wiki-rules.mjs 照它写文件，
 * tests/wikiRules.test.ts 照它比对磁盘上的文件（不同步就红）。
 *
 * 技能与中转 instructions 取自已加载的规则模块（即当前的字面副本 wiki-rules.generated.ts），
 * 所以脚本先用 copy.ts 写副本、再加载本模块。
 */

import { WIKI_RULES_BANNER as banner } from './copy.js';
import { mcpInstructions, readingWikiSkill } from './index.js';

export { WIKI_RULES_COPY_FILE, WIKI_RULES_SOURCE_FILES, wikiRulesCopy } from './copy.js';

/** 字面副本之外的生成物：插件技能、云端中转的 instructions */
export function wikiRulesOutputs(): Record<string, string> {
  return {
    'plugin/skills/reading-wiki/SKILL.md': readingWikiSkill(),
    'relay/src/instructions.generated.ts': `${banner}\n/** MCP initialize 的 instructions：中转不知道界面语言，中英两段都给 */\n`
      + `export const MCP_INSTRUCTIONS = ${JSON.stringify(`${mcpInstructions('zh')}\n\n${mcpInstructions('en')}`)};\n`,
  };
}
