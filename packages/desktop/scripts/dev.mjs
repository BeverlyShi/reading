/**
 * pnpm dev:electron — 开发时跑 Electron 版：起 vite（界面）+ esbuild 监听（主进程），
 * 主进程改了就重启 Electron，界面改了走 vite 热更新。
 *
 * 端口默认 1430（和 Tauri 开发版的 1420 错开，两个壳可以同时开），VITE_DEV_PORT 可改。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { watch } from './build.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '../..');
const port = Number(process.env.VITE_DEV_PORT) || 1430;
const url = `http://localhost:${port}/`;

function waitForPort(p) {
  return new Promise(resolve => {
    const tryOnce = () => {
      const socket = net.connect(p, 'localhost', () => {
        socket.end();
        resolve();
      });
      socket.on('error', () => setTimeout(tryOnce, 300));
    };
    tryOnce();
  });
}

const vite = spawn('pnpm', ['exec', 'vite', '--port', String(port), '--strictPort'], {
  cwd: repo,
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_PORT: String(port) },
});

let electron = null;
let restarting = false;
// 直接起 Electron 本体（electron 包导出的就是可执行文件路径）：经 .bin/electron 那层 node 包装起的话，
// 重启时只杀得掉包装、里面的 Electron 会留下来，越开越多窗口
const electronBin = createRequire(path.join(desktop, 'package.json'))('electron');

function startElectron() {
  electron = spawn(electronBin, [desktop], {
    stdio: 'inherit',
    env: { ...process.env, WENJI_RENDERER_URL: url },
  });
  electron.on('exit', () => {
    if (restarting) return;
    shutdown();
  });
}

function restartElectron() {
  if (!electron) return startElectron();
  restarting = true;
  electron.once('exit', () => {
    restarting = false;
    startElectron();
  });
  electron.kill();
}

function shutdown() {
  vite.kill();
  electron?.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await waitForPort(port);
let first = true;
await watch(() => {
  if (first) {
    first = false;
    startElectron();
  } else {
    console.log('[dev:electron] 主进程有改动，重启 Electron');
    restartElectron();
  }
});
