#!/usr/bin/env node
/**
 * 打插件包：先在 dist/reading-plugin/ 组装（plugin/ 里的清单与远程连接器 + packages/agent/.pi/skills 里的 skill（app 专用的除外），
 * skill 与 app 内置助手共用这一份；再加 plugin/skills 里只给插件的 skill：reading-wiki 是页面规范全文，由 `pnpm gen:wiki-rules`
 * 从 core 的规范真源生成，内置助手的系统提示词里已带同一份，所以不放进 .pi/skills），再压成 zip，供上传 claude.ai「Customize › Plugins › Upload plugin」。
 * 本地冒烟用组装好的目录：`claude --plugin-dir dist/reading-plugin`。zip 根目录直接是 .claude-plugin/、.mcp.json、skills/。
 *
 *   pnpm plugin:pack
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = join(root, 'plugin');
const skillsDir = join(root, 'packages', 'agent', '.pi', 'skills');
const stageDir = join(root, 'dist', 'reading-plugin');
const { name, version } = JSON.parse(readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
const out = join(root, 'dist', `${name}-plugin-${version}.zip`);

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });
cpSync(join(pluginDir, '.claude-plugin'), join(stageDir, '.claude-plugin'), { recursive: true });
cpSync(join(pluginDir, '.mcp.json'), join(stageDir, '.mcp.json'));
// 只在 app 里的助手能用的 skill（要写主题的 .data/*.json，Claude 桌面版没有文件工具）不进插件
const APP_ONLY_SKILLS = new Set(['learning-plan', 'unit-assessment']);
cpSync(skillsDir, join(stageDir, 'skills'), {
  recursive: true,
  filter: src => !APP_ONLY_SKILLS.has(relative(skillsDir, src).split(sep)[0]),
});
cpSync(join(pluginDir, 'skills'), join(stageDir, 'skills'), { recursive: true });

rmSync(out, { force: true });
// -X 不带 macOS 扩展属性；排除 .DS_Store，免得 zip 根目录夹杂多余文件被上传页拒
execFileSync('zip', ['-r', '-X', out, '.claude-plugin', '.mcp.json', 'skills', '-x', '*.DS_Store'], {
  cwd: stageDir,
  stdio: 'inherit',
});
console.log(`\n插件包：${out}`);
