/** React 模块依赖单独打成经典脚本，开发与生产都能在 opaque-origin iframe 中加载。 */
import path from 'node:path';
import { build } from 'esbuild';
import type { Plugin } from 'vite';

export function reactModulePlugin(): Plugin {
  const route = '/module-runtime/react.js';
  let root = '';
  let pending: Promise<Uint8Array> | undefined;
  const bundle = () => pending ??= build({
    absWorkingDir: root,
    entryPoints: ['src/components/wiki/reactModuleSandbox.tsx'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'ReadingReactRuntime',
    platform: 'browser',
    jsx: 'automatic',
    target: 'es2022',
    minify: true,
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { '@': path.join(root, 'src') },
    logLevel: 'silent',
  }).then(result => result.outputFiles[0].contents).catch(error => { pending = undefined; throw error; });
  return {
    name: 'reading-react-module-runtime',
    configResolved(config) { root = config.root; },
    configureServer(server) {
      server.watcher.on('change', file => {
        if (file.startsWith(path.join(root, 'src/components/')) || file === path.join(root, 'src/lib/utils.ts')) pending = undefined;
      });
      server.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0] !== route) return next();
        bundle().then(contents => {
          response.setHeader('Content-Type', 'text/javascript');
          response.setHeader('Cache-Control', 'no-store');
          response.end(contents);
        }).catch(error => { response.statusCode = 500; response.end(String(error)); });
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: route.slice(1), source: await bundle() });
    },
  };
}
