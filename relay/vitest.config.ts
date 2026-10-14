import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: {
    // vitest 5 的文件系统模块缓存与 workers 运行时读文件对不上（readAll 报找不到缓存文件），关掉
    fsModuleCache: false,
  },
});
