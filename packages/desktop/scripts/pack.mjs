/**
 * 跑 electron-builder 出安装包（dist:mac / dist:win 的最后一步，先跑过 stage.mjs）。
 *
 *   node scripts/pack.mjs mac|win
 *
 * 套一层是为了去掉 pnpm 留下的环境变量：electron-builder 按 npm_config_user_agent / npm_execpath
 * 认包管理器，认成 pnpm 就会去仓库的 pnpm 工作区收 node_modules，而不是 build/app 里 npm 装好的那份。
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLAGS = { mac: '--mac', win: '--win' };
const targetName = process.argv[2] ?? (process.platform === 'win32' ? 'win' : 'mac');
if (!FLAGS[targetName]) throw new Error(`不认识的平台：${targetName}（mac / win）`);

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^npm_(config_user_agent|execpath)$/i.test(key)) delete env[key];
}

const cli = createRequire(path.join(desktop, 'package.json')).resolve('electron-builder/cli.js');
const result = spawnSync(process.execPath, [cli, FLAGS[targetName], '--publish', 'never'], {
  cwd: desktop,
  env,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
