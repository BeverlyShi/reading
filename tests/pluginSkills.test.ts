// @vitest-environment node
/**
 * 插件（plugin/ 的清单 + packages/agent/.pi/skills 的 skill）与代码对齐：写作规范搬进 skill 之后，规则的「真源」仍在代码里（写入检查照它拦），
 * skill 正文是写给模型看的副本。这里钉死两边：
 *
 * - 交互模块 skill 列的 import 清单 === MODULE_ALLOWED_IMPORTS，范例过得了写入前的编译检查和样式自查；
 * - 速递 skill 里的固定节名、空窗口那句、理由写法、条数与字数上限与 digest.ts 一致；
 * - frontmatter 只用 claude.ai 上传认的字段，name 与目录同名；清单与远程连接器地址写对。
 *
 * 改了代码里的规则忘了改 skill（或反过来），这里立刻红。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { isPlanOnlyModule, MODULE_ACTION_PERMISSIONS, MODULE_ALLOWED_IMPORTS } from '@reading/core/wikiModuleSpec';
import { findModuleFences, parseIndentedModuleFence } from '@reading/core/wikiModuleFence';
import { checkModuleSource } from '@reading/core/tools/moduleCheck';
import { checkModuleStyle } from '@reading/core/tools/moduleStyle';
import { DIGEST_WORDING, WATCH_MAX } from '@reading/core/tools/digest';

const PLUGIN = resolve(process.cwd(), 'plugin');
const SKILLS = resolve(process.cwd(), 'packages/agent/.pi/skills');
const skill = (name: string) => readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');

/** 拆出 frontmatter（只认顶格 `键: 值` 单行）与正文 */
function splitSkill(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) throw new Error('SKILL.md 缺 frontmatter');
  const meta = Object.fromEntries(match[1].split('\n').map(line => {
    const at = line.indexOf(':');
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
  return { meta, body: text.slice(match[0].length) };
}

describe('插件清单', () => {
  it('plugin.json 有 name / version，远程连接器指向中转服务', () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
    expect(manifest.name).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    const mcp = JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8'));
    expect(Object.values(mcp.mcpServers)).toEqual([{ type: 'http', url: 'https://mcp.readingwiki.com/mcp' }]);
  });

  it('每个 skill 的 frontmatter 只用 claude.ai 认的字段，name 与目录同名、合规，description 不超 1024 字', () => {
    const names = readdirSync(SKILLS);
    expect(names.sort()).toEqual(['daily-briefing', 'interactive-modules', 'learning-plan', 'unit-assessment']);
    for (const name of names) {
      const { meta } = splitSkill(skill(name));
      for (const key of Object.keys(meta)) {
        expect(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'], `${name}: ${key}`).toContain(key);
      }
      expect(meta.name).toBe(name);
      expect(meta.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeLessThanOrEqual(1024);
    }
  });
});

describe('交互模块 skill ↔ 模块运行时', () => {
  const { body } = splitSkill(skill('interactive-modules'));
  const extra = (name: string) => readFileSync(join(SKILLS, 'interactive-modules', name), 'utf8');
  const components = extra('components.md');
  const examples = extra('examples.md');

  /** components.md「只能 import 这些」下面那串列表：`- 路径：说明`，「其余…」两行是顿号分隔的一串路径；列表到空行为止 */
  function listedImports(): string[] {
    const start = components.indexOf('只能 import 这些');
    const end = components.indexOf('\n\n', components.indexOf('\n   - ', start));
    const block = components.slice(start, end === -1 ? undefined : end);
    const out: string[] = [];
    for (const line of block.split('\n')) {
      const item = /^\s+- ([^：]+)：(.*)$/.exec(line);
      if (!item) continue;
      if (item[1].startsWith('其余')) out.push(...item[2].split('、').map(path => path.trim()));
      else out.push(item[1].trim());
    }
    return out;
  }

  it('SKILL.md 指向两份附属文件，两份都在', () => {
    expect(body).toContain('components.md');
    expect(body).toContain('examples.md');
  });

  it('列出的 import 清单与 MODULE_ALLOWED_IMPORTS 完全一致', () => {
    const listed = listedImports();
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...MODULE_ALLOWED_IMPORTS].sort());
  });

  it('范例代码都过得了写入前的编译检查', async () => {
    const blocks = (text: string) => [...text.matchAll(/```tsx\n([\s\S]*?)\n```/g)].map(match => match[1]);
    expect(blocks(components).length).toBeGreaterThanOrEqual(9);
    expect(blocks(examples)).toHaveLength(5);
    for (const code of [...blocks(components), ...blocks(examples)]) expect(await checkModuleSource('react', code)).toEqual([]);
  });

  it('范例代码都过得了样式自查（规范自己的范例必须合规）', () => {
    const blocks = (text: string) => [...text.matchAll(/```tsx\n([\s\S]*?)\n```/g)].map(match => match[1]);
    for (const code of [...blocks(components), ...blocks(examples)]) expect(checkModuleStyle(code)).toEqual([]);
  });

  it('动作表列全了 MODULE_ACTION_PERMISSIONS 的每个动作，id / permissions 与 reading-app 的写法在', () => {
    for (const action of Object.keys(MODULE_ACTION_PERMISSIONS)) expect(body, action).toContain(`| ${action} |`);
    expect(body).toContain('"permissions":["data"]');
    expect(components).toContain('useTopicData(name, initial)');
    expect(examples).toContain('useTopicData<Plan>("plan"');
  });

  it('提到的状态上限与 EditableText / useModuleState 写法在', () => {
    expect(body).toContain('不超过 64KB');
    expect(body).toContain('<EditableText id=');
    expect(body).toContain('useModuleState(');
  });
});

describe('速递 skill ↔ 写入检查', () => {
  const { body } = splitSkill(skill('daily-briefing'));
  const zh = DIGEST_WORDING.zh;
  const en = DIGEST_WORDING.en;

  it('固定节名、空窗口那句、理由写法与写入检查一致（中英两套）', () => {
    expect(body).toContain(`「## ${zh.watchHeading}」`);
    expect(body).toContain(`「## ${zh.restHeading}」`);
    expect(body).toContain(`「${zh.emptyText}」`);
    // 第二种理由里的主题名是占位，只比括号两头
    for (const reason of zh.watchReasons) {
      const [head, tail] = reason.split('[[研究主题]]');
      expect(body).toContain(tail === undefined ? reason : head);
      if (tail !== undefined) expect(body).toContain(tail);
    }
    expect(body).toContain(en.watchHeading);
    expect(body).toContain(en.restHeading);
    expect(body).toContain(en.emptyText);
    expect(body).toContain(en.watchReasons[0]);
    expect(body).toContain(en.watchReasons[2]);
    expect(body).toContain('(related to [[topic]])');
  });

  it('条数上限与代码一致，不写字数上限（速递不限字数）', () => {
    expect(body).toContain(`最多 ${WATCH_MAX} 条`);
    expect(body).not.toMatch(/不超过 \d+ 字|字数上限|个单词/);
  });
});

describe('学习计划 skill ↔ 计划组件', () => {
  const ref = (name: string) => readFileSync(join(SKILLS, 'learning-plan', 'references', name), 'utf8');
  const docs = [skill('learning-plan'), ref('plan-data.md'), ref('examples.md')];

  it('文档里的模块只引用 @/components/plan（app 直接放行），JSON 里的单元不写 page / deliverable（单元页由 app 建、交付进单元再选）', () => {
    for (const doc of docs) {
      for (const fence of findModuleFences(doc)) {
        const attrs = parseIndentedModuleFence(fence.raw)!.attrs;
        expect(isPlanOnlyModule(attrs.format, attrs.code)).toBe(true);
      }
      for (const [, json] of doc.matchAll(/```json\n([\s\S]*?)\n```/g)) {
        const value = JSON.parse(json) as { units?: Array<Record<string, unknown>> };
        for (const unit of value.units ?? []) {
          expect(unit).not.toHaveProperty('page');
          expect(unit).not.toHaveProperty('deliverable');
        }
      }
    }
  });

  it('材料要核实、不建单元页、不碰进度', () => {
    const body = skill('learning-plan');
    expect(body).toContain('web_search');
    expect(body).toContain('fetch_url');
    expect(body).toContain('不建单元页');
    expect(body).toMatch(/不碰 progress|不写 progress/);
  });
});
