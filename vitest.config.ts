import { defineConfig } from 'vitest/config';
import { searchForWorkspaceRoot } from 'vite';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'url';
import fs from 'node:fs';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 与 vite.config.ts 同一条别名（理由见那边）：wiki 的公式样式必须引 rehype-katex 自己那份 katex。
const katexCssForRehype = createRequire(
  createRequire(import.meta.url).resolve('rehype-katex'),
).resolve('katex/dist/katex.min.css');

// worktree（pnpm dev:branch）里的 node_modules 是软链到主仓库的，Vite 7 校验 fs.allow
// 用的是 realpath，落在 worktree root 之外，于是 `tailwindcss/preflight.css?raw` 这类
// 直接读包内文件的导入会被拒（Denied ID）。主仓库 realpath 就在 root 里，天然不受影响。
// 这里把 node_modules 的真实位置补进白名单，两边都能跑。
const nodeModulesRealpath = fs.realpathSync(path.resolve(__dirname, 'node_modules'));

export default defineConfig({
  server: {
    fs: {
      // 显式设 allow 会覆盖默认的 workspace root，所以要把它一并带上。
      allow: [searchForWorkspaceRoot(__dirname), nodeModulesRealpath],
    },
  },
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
    // 默认 jsdom；不碰页面的纯逻辑测试在文件头写 `// @vitest-environment node`，省掉每个文件约 1 秒的 jsdom
    // 搭建（2026-10-20 批量改了 122 个文件：两种环境下逐文件比对过用例结果一致才改）。会因环境不同走岔的
    // 模块（判断 window/document/DOMParser/localStorage/navigator 的，如 lib/platform、feed/parseFeed）牵连到的
    // 测试保留 jsdom。新写的测试不确定就别加，默认 jsdom 最稳。setup 两种环境共用，DOM 那一半见 test-setup-dom.ts。
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // 测试必须自足，不能依赖开发者本机的 .env（gitignore，CI/worktree 里天然没有）。
    // 之前 tests/embeddingService.test.ts 隐式吃本机 .env 里的 embedding 服务地址，
    // 导致 CI 连红 12 次、5 天无人发现——本机跑测试永远绿掩盖了问题。
    // BYOK 收口后前端已不读任何 VITE_* 配置项（地址是常量、Key 走钥匙串），此处不再需要桩值；
    // 将来若新增 import.meta.env.VITE_* 依赖，一律在这里给确定的假桩值。
    // .claude/worktrees/ 下可能挂着其他会话的 git worktree（含各自的 src/ 副本），
    // vitest 默认会把它们的测试一并收进来，造成「本仓库测试失败」的误报。
    // packages/* 是 workspace 包，各自带 vitest（node 环境 + 自己的 include），
    // 由 root package.json 的 test 脚本串起来跑；这里排除掉，免得在 jsdom 环境里重跑一遍。
    // relay/ 是独立 npm 包（Workers 运行时测试），自己 `npm test`。
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**', 'packages/**', 'relay/**'],
    // 8GB 内存的机器扛不住默认的满核并行（每个 fork worker 数百 MB，
    // 叠加 Codex/ChatGPT 等常驻应用会打爆 swap 导致全机卡顿），限到 2 个。
    maxWorkers: 2,
    minWorkers: 1,
  },
});
