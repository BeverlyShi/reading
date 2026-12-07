/**
 * 预算脚本的独立页面（pages/*.html）用的 vite 配置：沿用仓库根 vite.config.ts 的别名与插件，按正式构建打包。
 * 用法见 run.mjs（会自动调用）：pnpm vite build -c scripts/perf/vite.perf.config.ts --outDir <目录>
 */
import { mergeConfig, type UserConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import base from '../../vite.config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default async () => {
  const resolved = typeof base === 'function' ? await (base as (env: { command: 'build'; mode: string }) => UserConfig | Promise<UserConfig>)({ command: 'build', mode: 'production' }) : base;
  return mergeConfig(resolved, {
    root: here('../..'),
    base: './',
    build: { emptyOutDir: true, rollupOptions: { input: { agent: here('./pages/agent.html') } } },
  });
};
