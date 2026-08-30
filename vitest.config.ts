import { defineConfig } from 'vitest/config';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 与 vite.config.ts 同一条别名（理由见那边）：wiki 的公式样式必须引 rehype-katex 自己那份 katex。
const katexCssForRehype = createRequire(
  createRequire(import.meta.url).resolve('rehype-katex'),
).resolve('katex/dist/katex.min.css');

export default defineConfig({
  resolve: {
    alias: {
      // 与 vite.config.ts 同一条理由（见那边的注释）：@reading/core 一律解析到当前检出
      // 自己的 packages/core。测试也吃这一条——否则 worktree 里跑的是主仓库 main 的 core，
      // 「在 worktree 内跑 pnpm test 约等于跑 CI」就不成立了。
      '@reading/core': path.resolve(__dirname, './packages/core/src'),
      '@': path.resolve(__dirname, './src'),
      'katex-rehype.css': katexCssForRehype,
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // 测试必须自足，不能依赖开发者本机的 .env（gitignore，CI/worktree 里天然没有）。
    // 之前 tests/embeddingService.test.ts 隐式吃本机 .env 的 VITE_EMBEDDING_PROXY_URL，
    // 导致 CI 连红 12 次、5 天无人发现——本机跑测试永远绿掩盖了问题。
    // 这里为所有 import.meta.env.VITE_* 用到的变量给确定的假桩值，形状参照 .env.example。
    env: {
      VITE_EMBEDDING_PROXY_URL: 'https://embedding-proxy.test',
      VITE_PROXY_TOKEN: 'test-proxy-token',
    },
    // .claude/worktrees/ 下可能挂着其他会话的 git worktree（含各自的 src/ 副本），
    // vitest 默认会把它们的测试一并收进来，造成「本仓库测试失败」的误报。
    // packages/* 是 workspace 包，各自带 vitest（node 环境 + 自己的 include），
    // 由 root package.json 的 test 脚本串起来跑；这里排除掉，免得在 jsdom 环境里重跑一遍。
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**', 'packages/**'],
    // 8GB 内存的机器扛不住默认的满核并行（每个 fork worker 数百 MB，
    // 叠加 Codex/ChatGPT 等常驻应用会打爆 swap 导致全机卡顿），限到 2 个。
    maxWorkers: 2,
    minWorkers: 1,
  },
});
