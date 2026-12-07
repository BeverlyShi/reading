/**
 * Electron 的 MessagePortMain（主进程、utilityProcess 里的端口）包成协议端点。
 * 渲染进程 / 预加载脚本里的是 DOM MessagePort，用 core 的 fromMessagePort。
 */
import type { MessagePortMain } from 'electron';
import type { Endpoint } from '@reading/core/service';

export function fromPortMain(port: MessagePortMain): Endpoint {
  return {
    post: m => port.postMessage(m),
    onMessage(handler) {
      const l = (e: Electron.MessageEvent) => handler(e.data);
      port.on('message', l);
      port.start();
      return () => port.off('message', l);
    },
    onClose(handler) {
      port.on('close', handler);
      return () => port.off('close', handler);
    },
    close: () => port.close(),
  };
}
