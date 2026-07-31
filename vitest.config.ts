import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // .claude/worktrees/ 下可能挂着其他会话的 git worktree（含各自的 src/ 副本），
    // vitest 默认会把它们的测试一并收进来，造成「本仓库测试失败」的误报。
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**'],
    // 8GB 内存的机器扛不住默认的满核并行（每个 fork worker 数百 MB，
    // 叠加 Codex/ChatGPT 等常驻应用会打爆 swap 导致全机卡顿），限到 2 个。
    maxWorkers: 2,
    minWorkers: 1,
  },
});
