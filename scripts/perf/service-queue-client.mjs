/**
 * service-queue.ts 的客户端，跑在单独的 worker 线程里（任务 B1）。
 *
 * 为什么单独一个线程：服务的事件循环被一段同步活（整库备份、检索）占着时，同线程的客户端连请求都发不出去，
 * 量出来的延迟会漏掉「进不了门」那一段。界面本来就在另一个进程，这里用 worker 模拟。
 *
 * 协议按 packages/core/src/api/protocol.ts 手写最小一份：hello → hello-ack；request → reply；其余消息忽略。
 * 主线程发 { cmd: 'load', ops, intervalMs } 开始按间隔连发（不等上一个回来，像界面那样各发各的），
 * 发 { cmd: 'stop' } 停发、等在途的回来，回 { latencies: [{ op, ms, ok }] }。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';

const { port, apiVersion } = workerData;
let nextId = 1;
const pending = new Map();
let ready;
const handshake = new Promise((r) => (ready = r));

port.on('message', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'hello-ack') return ready();
  if (m.type === 'reply') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    p(m.ok ? null : m.error);
  }
});
port.start();
port.postMessage({ type: 'hello', apiVersion, client: 'ui' });

function call(op, args) {
  const id = nextId++;
  const t0 = performance.now();
  return new Promise((resolve) => {
    pending.set(id, (error) => resolve({ op, ms: performance.now() - t0, ok: !error, ...(error ? { code: error.code } : {}) }));
    port.postMessage({ type: 'request', id, op, args });
  });
}

let timer = null;
let inflight = [];

parentPort.on('message', async (msg) => {
  await handshake;
  if (msg.cmd === 'call') {
    parentPort.postMessage(await call(msg.op, msg.args));
  } else if (msg.cmd === 'load') {
    inflight = [];
    let i = 0;
    const fire = () => {
      const { op, args } = msg.ops[i++ % msg.ops.length];
      inflight.push(call(op, args));
    };
    fire();
    timer = setInterval(fire, msg.intervalMs);
  } else if (msg.cmd === 'stop') {
    clearInterval(timer);
    timer = null;
    parentPort.postMessage({ latencies: await Promise.all(inflight) });
  }
});
parentPort.postMessage({ started: true });
