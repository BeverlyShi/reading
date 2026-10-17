/**
 * 评测台的 skill 模拟（packages/mcp/src/eval/skills.ts）：读插件目录、系统提示里列名字与说明、
 * `skill` 工具按名字回整份 SKILL.md，名字不对报可选项。
 */
import { describe, expect, it } from 'vitest';

import { buildSystemPrompt } from '../packages/mcp/src/eval/kernel';
import { loadSkills, parseSkill, skillTool, skillsPrompt, SKILL_TOOL } from '../packages/mcp/src/eval/skills';

describe('评测台 · skill', () => {
  it('从插件目录读出两个 skill，名字与 description 取自 frontmatter', async () => {
    const skills = await loadSkills();
    expect(skills.map(s => s.name)).toEqual(['daily-briefing', 'interactive-modules']);
    for (const s of skills) {
      expect(s.description.length).toBeGreaterThan(20);
      expect(s.text.startsWith('---\n')).toBe(true);
    }
  });

  it('frontmatter 缺 name 时用目录名', () => {
    expect(parseSkill('---\ndescription: d\n---\n正文', 'x')).toMatchObject({ name: 'x', description: 'd' });
  });

  it('系统提示只列名字与说明、指明用 skill 工具读；不带 skill 时不出这一段', () => {
    const skills = [parseSkill('---\nname: a\ndescription: 写 A 时用\n---\n很长的正文', 'a')];
    const prompt = buildSystemPrompt('zh', undefined, 'mcp', skills);
    expect(prompt).toContain('- a: 写 A 时用');
    expect(prompt).toContain(`\`${SKILL_TOOL}\``);
    expect(prompt).not.toContain('很长的正文');
    expect(buildSystemPrompt('zh')).not.toContain('## Skills');
    expect(skillsPrompt(skills, 'en')).toMatch(/call the `skill` tool/);
  });

  it('skill 工具按名字回整份 SKILL.md，名字不对报可选项', async () => {
    const skills = [parseSkill('---\nname: a\ndescription: d\n---\n正文', 'a')];
    const tool = skillTool(skills);
    const result = await tool.execute('t1', { name: 'a' });
    expect(result.content).toEqual([{ type: 'text', text: '---\nname: a\ndescription: d\n---\n正文' }]);
    await expect(tool.execute('t2', { name: 'b' })).rejects.toThrow(/可选：a/);
  });
});
