import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // 与 root vitest 同口径：8GB 机器扛不住满核并行。
    maxWorkers: 2,
    minWorkers: 1,
  },
});
