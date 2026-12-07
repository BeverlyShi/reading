/**
 * bin/wenji-agent-host.js — 桌面 app 的助手子进程入口（Electron utilityProcess.fork 起它）：
 * 先挂 tsx 再进 TS 源码，消息走 Electron 的 process.parentPort。写法同 wenji-agent.js。
 */
import { register } from 'tsx/esm/api';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(dirname(fileURLToPath(import.meta.url)));

register();
const { runHost } = await import('../src/host.ts');
const port = process.parentPort;
runHost({
  post: message => port.postMessage(message),
  onMessage: listener => port.on('message', e => {
    if (e.data?.type !== 'service-port') listener(e.data);
  }),
  onServicePort: listener => port.on('message', e => {
    if (e.data?.type === 'service-port' && e.ports[0]) listener(e.ports[0]);
  }),
});
