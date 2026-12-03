/**
 * skills.ts — 评测台里模拟「装了插件」的 skill 体验（批 4）。
 *
 * 插件里的 skill 在 Claude 那边是这样用的：系统提示里只列每个 skill 的名字与一句 description，模型觉得
 * 用得上时自己去读整份 SKILL.md。这里照搬：packages/agent/.pi/skills/<名字>/SKILL.md（助手与插件共用的那份）读进来，名字与 description
 * 进系统提示，另加一件 `skill` 工具（参数 name）回整份正文。读不读由模型决定，Phoenix 里能看到它
 * 有没有去读——这正是要测的。
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';

/** 助手配置目录里的 skill（插件打包也从这里取）：本文件在 packages/mcp/src/eval/ */
export const PLUGIN_SKILLS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../agent/.pi/skills');

/** 评测台加的那件读 skill 的工具名 */
export const SKILL_TOOL = 'skill';

export interface EvalSkill {
  name: string;
  description: string;
  /** 整份 SKILL.md（含 frontmatter），skill 工具原样回 */
  text: string;
}

/** 只认顶格 `键: 值` 单行的 frontmatter（两个 SKILL.md 都是这样写的） */
export function parseSkill(text: string, fallbackName: string): EvalSkill {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const meta: Record<string, string> = {};
  for (const line of match?.[1].split('\n') ?? []) {
    const at = line.indexOf(':');
    if (at > 0) meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { name: meta.name || fallbackName, description: meta.description ?? '', text };
}

/** 只给 app 内助手、不进插件包的 skill（与 scripts/pack-plugin.mjs 的 APP_ONLY_SKILLS 保持一致）：评测台模拟的是插件 */
export const APP_ONLY_SKILLS: readonly string[] = ['learning-plan', 'unit-assessment'];

export async function loadSkills(dir: string = PLUGIN_SKILLS_DIR): Promise<EvalSkill[]> {
  const names = (await readdir(dir, { withFileTypes: true }))
    .filter(d => d.isDirectory() && !APP_ONLY_SKILLS.includes(d.name)).map(d => d.name).sort();
  return Promise.all(names.map(async name => parseSkill(await readFile(join(dir, name, 'SKILL.md'), 'utf8'), name)));
}

/** 系统提示里的那一段：可用的 skill 与怎么读 */
export function skillsPrompt(skills: readonly EvalSkill[], lang: 'zh' | 'en'): string {
  if (!skills.length) return '';
  const list = skills.map(s => `- ${s.name}: ${s.description}`).join('\n');
  return lang === 'en'
    ? `## Skills\n\nThe following skills are available. When a task matches one, call the \`${SKILL_TOOL}\` tool with its name to read the full instructions first, then follow them.\n\n${list}`
    : `## Skills\n\n下面这些 skill 可用。任务对得上某个 skill 时，先用 \`${SKILL_TOOL}\` 工具传它的名字读完整说明，再照着做。\n\n${list}`;
}

export function skillTool(skills: readonly EvalSkill[]): AgentTool {
  const names = skills.map(s => s.name);
  return {
    name: SKILL_TOOL,
    label: SKILL_TOOL,
    description: `读一个 skill 的完整说明（SKILL.md）。可选：${names.join(' / ')}。`,
    parameters: Type.Object({ name: Type.String({ description: `skill 名字：${names.join(' / ')}` }) }),
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const name = String((params as { name?: unknown } | undefined)?.name ?? '').trim();
      const hit = skills.find(s => s.name === name);
      if (!hit) throw new Error(`没有叫「${name}」的 skill。可选：${names.join(' / ')}`);
      return { content: [{ type: 'text', text: hit.text }], details: undefined };
    },
  };
}
