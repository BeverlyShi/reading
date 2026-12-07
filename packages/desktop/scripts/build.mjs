/**
 * 打主进程、预加载脚本和知识库服务进程：esbuild 把 src/*.ts（连同 @reading/core 的源码）打成 dist/*.cjs。
 * 原生模块（钥匙串、分词）、electron-updater 和 electron 本身不打进去，运行时从 node_modules 加载。
 * 另打一份助手子进程（packages/agent 的 host）成 dist/agent-host.mjs，给打包后的 app 用；
 * 开发时子进程仍经 tsx 跑源码（见 agentHost.ts）。Pi 要读自己包目录里的文件，不打进去。
 *
 *   node scripts/build.mjs           打一次
 *   node scripts/build.mjs --watch   改了就重打（dev.mjs 用）
 */
import { context, build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agentSrc = path.resolve(root, '../agent/src');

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
    external: ['electron', 'electron-updater', '@napi-rs/keyring', '@node-rs/jieba', '@node-rs/jieba/dict'],
    // core 里用 createRequire(import.meta.url) 加载原生模块；打成 CJS 后 import.meta 是空的，换成本文件地址
    define: { 'import.meta.url': '__importMetaUrl' },
    banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
  },
  {
    // 知识库服务进程（utilityProcess）：数据库连接、仓储、意图日志都在这里，主进程不再碰 SQL
    ...common,
    entryPoints: { service: path.join(root, 'src/service/entry.ts') },
    external: ['electron', '@napi-rs/keyring', '@node-rs/jieba', '@node-rs/jieba/dict'],
    define: { 'import.meta.url': '__importMetaUrl' },
    banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
  },
  {
    // 预加载脚本跑在沙箱里，只能 require('electron')
    ...common,
    entryPoints: { preload: path.join(root, 'src/preload.ts') },
    external: ['electron'],
  },
  {
    // 助手子进程：入口同 packages/agent/bin/wenji-agent-host.js，只是不经 tsx
    ...common,
    stdin: {
      contents: [
        "import { runHost } from './host.ts';",
        'const port = process.parentPort;',
        'runHost({',
        '  post: message => port.postMessage(message),',
        "  onMessage: listener => port.on('message', e => { if (e.data?.type !== 'service-port') listener(e.data); }),",
        "  onServicePort: listener => port.on('message', e => { if (e.data?.type === 'service-port' && e.ports[0]) listener(e.ports[0]); }),",
        '});',
      ].join('\n'),
      resolveDir: agentSrc,
      sourcefile: 'agent-host-entry.js',
      loader: 'js',
    },
    outfile: path.join(root, 'dist/agent-host.mjs'),
    outdir: undefined,
    outExtension: undefined,
    format: 'esm',
    // 打进来的 CJS 依赖会 require 内置模块，ESM 里没有 require / __dirname，补上
    banner: {
      js: [
        "import { createRequire as __wenjiCreateRequire } from 'node:module';",
        "import { fileURLToPath as __wenjiFileURLToPath } from 'node:url';",
        "import { dirname as __wenjiDirname } from 'node:path';",
        'const require = __wenjiCreateRequire(import.meta.url);',
        'const __filename = __wenjiFileURLToPath(import.meta.url);',
        'const __dirname = __wenjiDirname(__filename);',
      ].join('\n'),
    },
    // Phoenix trace（@opentelemetry/*）只有开发版会动态加载，正式版走不到。eval/phoenix 也留在外面：
    // 打进来的话它对 @opentelemetry 的 import 会被提到文件顶上，子进程一启动就找不到包
    external: [
      'electron',
      '@earendil-works/*',
      '@napi-rs/keyring',
      '@node-rs/jieba',
      '@node-rs/jieba/*',
      '@opentelemetry/*',
      '@reading/mcp/eval/phoenix',
    ],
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
              // 第一轮等全部打完再通知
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

// 直接运行（不是被 dev.mjs import）时才打；用 pathToFileURL 比较，Windows 盘符路径才对得上
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--watch')) await watch();
  else await Promise.all(builds.map(o => build(o)));
}
