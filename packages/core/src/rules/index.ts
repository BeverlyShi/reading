/**
 * rules — wiki 页面规范的唯一真源（助手写入与规则单一真源方案 R1）。
 *
 * 真源是同目录的 wiki-rules.zh.md（为准）与 wiki-rules.en.md；改完跑 `pnpm gen:wiki-rules`，
 * 生成 wiki-rules.generated.ts（两份 md 的字面副本，浏览器、打包后的主进程都能直接 import，不读文件）
 * 以及下面几处给外部看的生成物。生成物和真源不同步时 tests/wikiRules.test.ts 红。
 *
 * 用到规范的地方：
 *  - 内置助手系统提示词：SYSTEM(.en).md 里的 `{{wiki-rules}}` 一行换成 wikiRules(lang) 全文（packages/agent/src/prompt.ts）；
 *  - 外部 Claude：插件技能 reading-wiki（规范全文，plugin/skills/reading-wiki/SKILL.md）、
 *    edit_page 说明末尾的硬规则摘要（tools/defs.ts，hardRulesSummary）、MCP initialize 的 instructions（mcpInstructions）。
 */

import { WIKI_RULE_SOURCES } from './wiki-rules.generated.js';

export type WikiRulesLang = 'zh' | 'en';

/** enforced = 写入后有代码检查；hard = 必须照做但代码查不到；guide = 做法建议 */
export const WIKI_RULE_LEVELS = ['enforced', 'hard', 'guide'] as const;
export type WikiRuleLevel = typeof WIKI_RULE_LEVELS[number];

export interface WikiRule {
  /** 编号，如 "05"：中英两份一一对应，一经发出不再复用 */
  id: string;
  level: WikiRuleLevel;
  /** 所在小节的标题 */
  section: string;
  text: string;
}

const RULE_LINE = /^<!-- r:([0-9a-z-]+) (enforced|hard|guide) -->\s*(\S.*)$/;

/**
 * 解析一份规范 md：`## ` 开节，每条规则一行（行首 `<!-- r:<编号> <级别> -->`）。
 * `# ` 总标题、空行、单独的注释块跳过；其余任何一行都算格式错，直接抛错，免得写错的规则静默丢掉。
 */
export function parseWikiRules(md: string): WikiRule[] {
  const rules: WikiRule[] = [];
  let section: string | null = null;
  let inComment = false;
  for (const [i, raw] of md.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (inComment) {
      if (line.includes('-->')) inComment = false;
      continue;
    }
    if (!line || /^# /.test(line)) continue;
    if (line.startsWith('<!--') && !line.startsWith('<!-- r:')) {
      if (!line.includes('-->')) inComment = true;
      continue;
    }
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      section = heading[1].trim();
      continue;
    }
    const m = RULE_LINE.exec(line);
    if (!m || !section) throw new Error(`wiki 规范第 ${i + 1} 行格式不对：${raw}`);
    rules.push({ id: m[1], level: m[2] as WikiRuleLevel, section, text: m[3].trim() });
  }
  return rules;
}

const parsed = new Map<WikiRulesLang, WikiRule[]>();

/** 全部规则（按真源里的顺序）；给了 level 只留这些级别的 */
export function wikiRuleList(lang: WikiRulesLang, opts: { level?: WikiRuleLevel | readonly WikiRuleLevel[] } = {}): WikiRule[] {
  let rules = parsed.get(lang);
  if (!rules) {
    rules = parseWikiRules(WIKI_RULE_SOURCES[lang]);
    parsed.set(lang, rules);
  }
  if (!opts.level) return rules;
  const levels: readonly WikiRuleLevel[] = typeof opts.level === 'string' ? [opts.level] : opts.level;
  return rules.filter(rule => levels.includes(rule.level));
}

/** 规范正文：每节「## 标题」+ 一条一行的列表，节与节空一行；不带编号和级别。没有规则的节不出现 */
export function wikiRules(lang: WikiRulesLang, opts: { level?: WikiRuleLevel | readonly WikiRuleLevel[] } = {}): string {
  const sections: { title: string; lines: string[] }[] = [];
  for (const rule of wikiRuleList(lang, opts)) {
    let last = sections[sections.length - 1];
    if (!last || last.title !== rule.section) {
      last = { title: rule.section, lines: [] };
      sections.push(last);
    }
    last.lines.push(`- ${rule.text}`);
  }
  return sections.map(sec => `## ${sec.title}\n${sec.lines.join('\n')}`).join('\n\n');
}

/** 插件技能名：外部 Claude 读规范全文的地方 */
export const WIKI_RULES_SKILL = 'reading-wiki';

/** edit_page 说明末尾的硬规则摘要：enforced + hard，不分节，指向 reading-wiki 看全文 */
export function hardRulesSummary(lang: WikiRulesLang): string {
  const lines = wikiRuleList(lang, { level: ['enforced', 'hard'] }).map(rule => `- ${rule.text}`);
  const head = lang === 'en'
    ? `**Page rules you must follow** (full guide: the \`${WIKI_RULES_SKILL}\` skill)`
    : `**页面硬规则**（规范全文见 \`${WIKI_RULES_SKILL}\` 技能）`;
  return `${head}\n\n${lines.join('\n')}`;
}

/** MCP initialize 的 instructions：三句话介绍 Reading，指向 reading-wiki */
export function mcpInstructions(lang: WikiRulesLang): string {
  return lang === 'en'
    ? 'ReadingWiki is the user\'s personal reading and knowledge app: they follow feeds, keep sources in Topics, write wiki pages, and get a daily briefing. '
      + 'These tools read and write the user\'s own data, so do what the user asked and don\'t delete or rewrite things on your own. '
      + `Before writing or changing a page, read the \`${WIKI_RULES_SKILL}\` skill (the full page guide); without it, at least follow the page rules at the end of the edit_page description.`
    : 'Reading（深读）是用户的个人阅读与知识库 app：订阅信息源、把资料收进主题、在 wiki 里写页面，每天一份信息速递。'
      + '这些工具读写的都是用户自己的数据，照用户的要求做，不顺手删改。'
      + `写或改页面前先读 \`${WIKI_RULES_SKILL}\` 技能（页面规范全文）；没有这个技能时，至少照 edit_page 说明末尾的页面硬规则做。`;
}

/** 插件技能 reading-wiki 的 SKILL.md 全文（中文；插件包里的技能都是中文） */
export function readingWikiSkill(): string {
  return [
    '---',
    `name: ${WIKI_RULES_SKILL}`,
    'description: 在 Reading（深读）的 wiki 里新建或修改页面、主题介绍、摘录相关内容之前读。页面规范全文：写入分寸、页面与主题、链接与出处、改写分寸、排版。',
    '---',
    '',
    '<!-- 本文件由 scripts/gen-wiki-rules.mjs 从 packages/core/src/rules/wiki-rules.zh.md 生成，请勿手改。 -->',
    '',
    '# Reading wiki 页面规范',
    '',
    '在 Reading 里写页面（edit_page）、整理主题和资料（manage_topics、manage_files）时照这份规范做。速递另有「速递写作规范」技能，交互模块另有「交互模块写作规范」技能。',
    '',
    wikiRules('zh'),
    '',
  ].join('\n');
}
