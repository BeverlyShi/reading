/**
 * 打主进程和预加载脚本：esbuild 把 src/*.ts（连同 @reading/core 的源码）打成 dist/*.cjs。
 * 原生模块（钥匙串、分词）和 electron 本身不打进去，运行时从 node_modules 加载。
 *
 *   node scripts/build.mjs           打一次
 *   node scripts/build.mjs --watch   改了就重打（dev.mjs 用）
 */
import { context, build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const common = {
  outdir: path.join(root, 'dist'),
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  sourcemap: 'linked',
  logLevel: 'info',
};

export const builds = [
  {
    ...common,
    entryPoints: { main: path.join(root, 'src/main.ts') },
    external: ['electron', '@napi-rs/keyring', '@node-rs/jieba', '@node-rs/jieba/dict'],
    // core 里用 createRequire(import.meta.url) 加载原生模块；打成 CJS 后 import.meta 是空的，换成本文件地址
    define: { 'import.meta.url': '__importMetaUrl' },
    banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
  },
  {
    // 预加载脚本跑在沙箱里，只能 require('electron')
    ...common,
    entryPoints: { preload: path.join(root, 'src/preload.ts') },
    external: ['electron'],
  },
];

export async function watch(onRebuild) {
  let pending = builds.length;
  const contexts = [];
  for (const options of builds) {
    const ctx = await context({
      ...options,
      plugins: [
        {
          name: 'on-rebuild',
          setup(b) {
            b.onEnd(result => {
              if (result.errors.length) return;
              // 第一轮等两个都打完再通知
              if (pending > 0 && --pending > 0) return;
              onRebuild?.();
            });
          },
        },
      ],
    });
    await ctx.watch();
    contexts.push(ctx);
  }
  return contexts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--watch')) await watch();
  else await Promise.all(builds.map(o => build(o)));
}
