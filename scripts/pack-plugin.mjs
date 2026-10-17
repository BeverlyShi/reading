#!/usr/bin/env node
/**
 * 打插件包：把 plugin/（远程连接器 + 两个 skill）压成 zip，供上传 claude.ai「Customize › Plugins › Upload plugin」，
 * 或本地 `claude --plugin-dir dist/reading-plugin-<版本>.zip` 冒烟。zip 根目录直接是 .claude-plugin/、.mcp.json、skills/。
 *
 *   pnpm plugin:pack
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = join(root, 'plugin');
const { name, version } = JSON.parse(readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
const out = join(root, 'dist', `${name}-plugin-${version}.zip`);

mkdirSync(dirname(out), { recursive: true });
rmSync(out, { force: true });
// -X 不带 macOS 扩展属性；排除 .DS_Store，免得 zip 根目录夹杂多余文件被上传页拒
execFileSync('zip', ['-r', '-X', out, '.claude-plugin', '.mcp.json', 'skills', '-x', '*.DS_Store'], {
  cwd: pluginDir,
  stdio: 'inherit',
});
console.log(`\n插件包：${out}`);
