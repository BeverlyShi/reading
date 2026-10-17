/**
 * electron/http.ts — 走主进程的外网请求（原 tauri plugin-http）。
 *
 * 界面里的 fetch 受跨域限制、也设不了 User-Agent / Referer，订阅抓取和 AI 接口都得从主进程发。
 * 响应头先回给界面，正文按块推过去（AI 流式出字靠这个），界面那边拼回一个标准 Response。
 */

import { ipcMain, type WebContents } from 'electron';

export interface ProxyRequest {
  url: string;
  method: string;
  headers: Array<[string, string]>;
  body: Uint8Array | null;
}

export interface ProxyHead {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  url: string;
}

const inflight = new Map<string, AbortController>();

function onlyHttp(url: string): void {
  const protocol = new URL(url).protocol;
  if (protocol !== 'http:' && protocol !== 'https:') throw new Error(`不支持的地址：${url}`);
}

async function pump(sender: WebContents, id: string, body: ReadableStream<Uint8Array>): Promise<void> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (sender.isDestroyed()) {
        await reader.cancel();
        return;
      }
      sender.send('wenji:http:chunk', id, value);
    }
    if (!sender.isDestroyed()) sender.send('wenji:http:end', id);
  } catch (e) {
    if (!sender.isDestroyed()) sender.send('wenji:http:error', id, e instanceof Error ? e.message : String(e));
  } finally {
    inflight.delete(id);
  }
}

export function registerHttpProxy(): void {
  ipcMain.handle('wenji:http:start', async (event, id: string, req: ProxyRequest): Promise<ProxyHead> => {
    onlyHttp(req.url);
    const controller = new AbortController();
    inflight.set(id, controller);
    let res: Response;
    try {
      res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body && req.method !== 'GET' && req.method !== 'HEAD' ? req.body : undefined,
        signal: controller.signal,
        redirect: 'follow',
      });
    } catch (e) {
      inflight.delete(id);
      throw e;
    }
    const head: ProxyHead = {
      status: res.status,
      statusText: res.statusText,
      headers: [...res.headers.entries()],
      url: res.url,
    };
    if (res.body) void pump(event.sender, id, res.body);
    else {
      inflight.delete(id);
      setImmediate(() => !event.sender.isDestroyed() && event.sender.send('wenji:http:end', id));
    }
    return head;
  });

  ipcMain.on('wenji:http:abort', (_event, id: string) => {
    inflight.get(id)?.abort();
    inflight.delete(id);
  });
}
