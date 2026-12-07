// @vitest-environment node
/**
 * wiki 页面规范只有一处真源（packages/core/src/rules/wiki-rules.{zh,en}.md），这里把几件事钉死：
 *
 * - 中英两份编号、顺序、级别、小节数一致，条数在 25–30 之间；
 * - 生成物（字面副本、插件技能 reading-wiki、中转的 MCP instructions、mcpb 薄桥的工具说明）等于生成器现在的输出——
 *   改了真源忘了 `pnpm gen:wiki-rules`，这里红；
 * - 每条 enforced 规则在写后检查（core/tools/fileCheck.ts）里都有一个能触发的用例；
 * - 规则写成对谁都成立的话：不点名工具（内置助手和外部 Claude 的工具不一样）；
 * - edit_page 说明末尾带硬规则摘要，MCP instructions 指向 reading-wiki。
 *
 * 内置助手那一侧（SYSTEM.md 的占位、小节对齐、提示词总长）在 packages/agent 的 config.test.ts。
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  hardRulesSummary, mcpInstructions, parseWikiRules, WIKI_RULES_SKILL, wikiRuleList, wikiRules, type WikiRule,
} from '@reading/core/rules';
import { WIKI_RULES_COPY_FILE, WIKI_RULES_SOURCE_FILES, wikiRulesCopy, wikiRulesOutputs } from '@reading/core/rules/outputs';
import { toolDefs } from '@reading/core/tools';
import { checkWikiFile } from '@reading/core/tools/fileCheck';
import type { McpToolDeps, McpUiLanguage, McpWikiPage } from '@reading/core/tools/types';

// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明
import { TOOLS as BRIDGE_TOOLS } from '../mcpb-bridge/bridge.js';
import { deps as stubDeps } from '../packages/core/src/tools/__tests__/stubs';

const ROOT = resolve(process.cwd());
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const LANGS = ['zh', 'en'] as const;

describe('规范真源', () => {
  const zh = wikiRuleList('zh');
  const en = wikiRuleList('en');

  it('中英两份编号、顺序、级别一致，小节数一致，编号不重复', () => {
    const shape = (rules: WikiRule[]) => rules.map(rule => `${rule.id} ${rule.level}`);
    expect(shape(en)).toEqual(shape(zh));
    expect(new Set(zh.map(rule => rule.id)).size).toBe(zh.length);
    const sections = (rules: WikiRule[]) => [...new Set(rules.map(rule => rule.section))].length;
    expect(sections(en)).toBe(sections(zh));
    // 同一条在两份里落在同一节（按节序号比）
    const sectionIndex = (rules: WikiRule[]) => {
      const order = [...new Set(rules.map(rule => rule.section))];
      return rules.map(rule => order.indexOf(rule.section));
    };
    expect(sectionIndex(en)).toEqual(sectionIndex(zh));
  });

  it('条数 25–30，中文正文不超过约 1,500 字', () => {
    expect(zh.length).toBeGreaterThanOrEqual(25);
    expect(zh.length).toBeLessThanOrEqual(30);
    expect(wikiRules('zh').length).toBeLessThanOrEqual(1500);
  });

  it('三个级别都有，按 level 过滤只留这些级别', () => {
    for (const level of ['enforced', 'hard', 'guide'] as const) {
      expect(zh.some(rule => rule.level === level), level).toBe(true);
      expect(wikiRuleList('zh', { level }).every(rule => rule.level === level)).toBe(true);
    }
    expect(wikiRules('zh', { level: 'guide' })).not.toContain(zh.find(rule => rule.level === 'hard')!.text);
  });

  it('解析写错的规则行直接抛错，不静默丢掉', () => {
    expect(() => parseWikiRules('## 节\n- 少了编号注释的一条\n')).toThrow(/格式不对/);
    expect(() => parseWikiRules('<!-- r:01 hard --> 没有小节\n')).toThrow(/格式不对/);
    expect(() => parseWikiRules('## 节\n<!-- r:01 must --> 级别写错\n')).toThrow(/格式不对/);
    expect(parseWikiRules('# 标题\n<!--\n多行\n注释\n-->\n## 节\n<!-- r:01 hard --> 一条\n'))
      .toEqual([{ id: '01', level: 'hard', section: '节', text: '一条' }]);
  });

  it('规则不点名工具：内置助手和外部 Claude 的工具不一样，同一份规则两边都要读得通', () => {
    for (const lang of LANGS) {
      for (const rule of wikiRuleList(lang)) {
        expect(rule.text, `${lang} r:${rule.id}`).not.toMatch(/edit_page|manage_\w+|browse_topics|check_\w+|import_file|\bbash\b|`(?:read|write|edit)`/);
      }
    }
  });

  it('规则不再出现已取消的概念页 / 实体页', () => {
    for (const lang of LANGS) expect(wikiRules(lang)).not.toMatch(/概念页|实体页|concept page|entity page/i);
  });
});

describe('生成物与真源同步（改了真源跑 pnpm gen:wiki-rules）', () => {
  it('字面副本 = 两份 md 原文', () => {
    const expected = wikiRulesCopy({ zh: read(WIKI_RULES_SOURCE_FILES.zh), en: read(WIKI_RULES_SOURCE_FILES.en) });
    expect(read(WIKI_RULES_COPY_FILE)).toBe(expected);
  });

  it('插件技能 reading-wiki、中转 instructions 与生成器输出逐字一致', () => {
    for (const [rel, text] of Object.entries(wikiRulesOutputs())) expect(read(rel), rel).toBe(text);
  });

  it('mcpb 薄桥的 edit_page 说明也带着当前的硬规则摘要（gen:wiki-rules 顺带重跑 gen:mcp-defs）', () => {
    const bridgeEdit = (BRIDGE_TOOLS as { name: string; description: string }[]).find(tool => tool.name === 'edit_page')!;
    expect(bridgeEdit.description.endsWith(hardRulesSummary('zh'))).toBe(true);
  });

  it('插件技能是规范全文，名字与目录同名', () => {
    const skill = read(`plugin/skills/${WIKI_RULES_SKILL}/SKILL.md`);
    expect(skill).toMatch(new RegExp(`^---\\nname: ${WIKI_RULES_SKILL}\\n`));
    expect(skill).toContain(wikiRules('zh'));
  });
});

describe('外部 Claude 的三路', () => {
  it('edit_page 说明（中英）末尾是硬规则摘要：enforced + hard 全部在，guide 不在', () => {
    for (const lang of LANGS) {
      const desc = toolDefs(lang).find(tool => tool.name === 'edit_page')!.description;
      expect(desc.endsWith(hardRulesSummary(lang)), lang).toBe(true);
      const summary = hardRulesSummary(lang);
      for (const rule of wikiRuleList(lang)) {
        expect(summary.includes(rule.text), `${lang} r:${rule.id}`).toBe(rule.level !== 'guide');
      }
      expect(summary).toContain(WIKI_RULES_SKILL);
    }
  });

  it('MCP instructions：三句话，指向 reading-wiki；本地 MCP 与中转都发', () => {
    for (const lang of LANGS) {
      const text = mcpInstructions(lang);
      expect(text).toContain(WIKI_RULES_SKILL);
      expect(text.split(lang === 'en' ? /\. (?=[A-Z])/ : /。/).filter(Boolean)).toHaveLength(3);
    }
    expect(read('packages/mcp/src/server.ts')).toMatch(/instructions: mcpInstructions\(/);
    expect(read('relay/src/mcp.ts')).toMatch(/instructions: MCP_INSTRUCTIONS/);
  });
});

/**
 * 每条 enforced 规则 → 一个让写后检查报问题的写法（rel、写入后全文、改前全文）。
 * 新加 enforced 规则时要在这里补一个用例；查不到的规则改成 hard。
 */
const PAGES: McpWikiPage[] = [{ rel: '主题/已有页面.md', type: 'output', title: '已有页面' }];
const ENFORCED_CASES: Record<string, { rel: string; content: string; before?: string }> = {
  // 页头不写 type（概念 / 实体已取消）……
  '07': { rel: '主题/记忆.md', content: '---\ntype: concept\n---\n\n正文\n' },
  // 主题介绍里的状态只能是三种固定写法
  '10': { rel: '主题介绍.md', content: '# 主题介绍\n\n- [[学习]]（finished）：简介\n' },
  // 链接只指向存在的页面
  '13': { rel: '主题/笔记.md', content: '正文提到 [[不存在的页面]]。\n' },
  // 块 id 原样保留
  '15': { rel: '主题/笔记.md', content: '第一段\n', before: '第一段 ^ab12cd\n' },
  // 不重复页面名做一级标题
  '22': { rel: '主题/笔记.md', content: '# 笔记\n\n正文\n' },
  // 交互模块写成完整的 reading-module 代码块
  '25': { rel: '主题/笔记.md', content: '正文\n\n```reading-module {not json}\nx\n```\n' },
};

describe('enforced 规则都有写后检查', () => {
  const deps: McpToolDeps = stubDeps({ listWikiPages: async () => PAGES });

  it('用例与 enforced 规则一一对应（中英同一组编号）', () => {
    const ids = wikiRuleList('zh', { level: 'enforced' }).map(rule => rule.id);
    expect(Object.keys(ENFORCED_CASES).sort()).toEqual([...ids].sort());
  });

  for (const lang of LANGS) {
    it(`每个用例写进去，checkWikiFile 都报问题（${lang}）`, async () => {
      for (const [id, item] of Object.entries(ENFORCED_CASES)) {
        const check = await checkWikiFile(item.rel, item.content, item.before ?? null, deps, lang as McpUiLanguage);
        expect(check.problems.length, `r:${id}`).toBeGreaterThan(0);
      }
    });
  }

  it('对照：照规则写的页面不报问题', async () => {
    const ok = await checkWikiFile('主题/笔记.md', '正文链到 [[已有页面]]。 ^ab12cd\n', '旧的一段 ^ab12cd\n', deps, 'zh');
    expect(ok.problems).toEqual([]);
  });
});
