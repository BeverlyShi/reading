/**
 * rules/copy.ts — 规范真源的字面副本 wiki-rules.generated.ts 怎么拼。不 import 规则模块：生成脚本要在加载规则模块之前先写好副本。
 */

export const WIKI_RULES_SOURCE_FILES = {
  zh: 'packages/core/src/rules/wiki-rules.zh.md',
  en: 'packages/core/src/rules/wiki-rules.en.md',
} as const;

export const WIKI_RULES_COPY_FILE = 'packages/core/src/rules/wiki-rules.generated.ts';

export const WIKI_RULES_BANNER = '/* eslint-disable */\n'
  + '// 本文件由 scripts/gen-wiki-rules.mjs 生成，**请勿手改**。改 packages/core/src/rules/wiki-rules.{zh,en}.md，然后 `pnpm gen:wiki-rules`。\n';

/** 字面副本的全文 */
export function wikiRulesCopy(sources: { zh: string; en: string }): string {
  return `${WIKI_RULES_BANNER}\n/** wiki 页面规范真源的字面副本（中文为准） */\nexport const WIKI_RULE_SOURCES = ${JSON.stringify(sources, null, 2)} as const;\n`;
}
