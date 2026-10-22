/** React 模块依赖单独打成经典脚本，开发与生产都能在 opaque-origin iframe 中加载。 */
import path from 'node:path';
import { build, type Plugin as EsbuildPlugin } from 'esbuild';
import type { Plugin } from 'vite';

/** 按需运行时里的 React 系依赖一律从 react.js 取：两份 React 会让 hooks 直接报错 */
const SHARED = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'];

const sharedFromReactRuntime: EsbuildPlugin = {
  name: 'reading-module-shared-react',
  setup(build) {
    const filter = new RegExp(`^(${SHARED.map(name => name.replace(/[/-]/g, '\\$&')).join('|')})$`);
    build.onResolve({ filter }, args => ({ path: args.path, namespace: 'reading-shared' }));
    build.onLoad({ filter: /.*/, namespace: 'reading-shared' }, args => ({
      contents: `module.exports = window.ReadingReactRuntime.requireModule(${JSON.stringify(args.path)});`,
      loader: 'js',
    }));
  },
};

/** route → 入口；react.js 常驻，其余是 core MODULE_ON_DEMAND 的按需运行时 */
const RUNTIMES = [
  { route: '/module-runtime/react.js', entry: 'src/components/wiki/reactModuleSandbox.tsx', globalName: 'ReadingReactRuntime', plugins: [] },
  { route: '/module-runtime/chart.js', entry: 'src/components/wiki/reactModuleChart.ts', globalName: undefined, plugins: [sharedFromReactRuntime] },
];

export function reactModulePlugin(): Plugin {
  let root = '';
  const pending = new Map<string, Promise<Uint8Array>>();
  const bundle = (runtime: typeof RUNTIMES[number]) => {
    const cached = pending.get(runtime.route);
    if (cached) return cached;
    const next = build({
      absWorkingDir: root,
      entryPoints: [runtime.entry],
      bundle: true,
      write: false,
      format: 'iife',
      globalName: runtime.globalName,
      platform: 'browser',
      jsx: 'automatic',
      target: 'es2022',
      minify: true,
      legalComments: 'inline',
      define: { 'process.env.NODE_ENV': '"production"' },
      alias: { '@': path.join(root, 'src'), '@reading/core': path.join(root, 'packages/core/src') },
      plugins: runtime.plugins,
      logLevel: 'silent',
    }).then(result => result.outputFiles[0].contents).catch(error => { pending.delete(runtime.route); throw error; });
    pending.set(runtime.route, next);
    return next;
  };
  return {
    name: 'reading-react-module-runtime',
    configResolved(config) { root = config.root; },
    configureServer(server) {
      server.watcher.on('change', file => {
        if (file.startsWith(path.join(root, 'src/components/')) || file === path.join(root, 'src/lib/utils.ts')
          || file === path.join(root, 'packages/core/src/wikiModuleSpec.ts')) pending.clear();
      });
      server.middlewares.use((request, response, next) => {
        const runtime = RUNTIMES.find(item => item.route === request.url?.split('?')[0]);
        if (!runtime) return next();
        bundle(runtime).then(contents => {
          response.setHeader('Content-Type', 'text/javascript');
          response.setHeader('Cache-Control', 'no-store');
          response.end(contents);
        }).catch(error => { response.statusCode = 500; response.end(String(error)); });
      });
    },
    async generateBundle() {
      for (const runtime of RUNTIMES) this.emitFile({ type: 'asset', fileName: runtime.route.slice(1), source: await bundle(runtime) });
    },
  };
}
