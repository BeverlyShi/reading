/**
 * appBridge.ts — 转发给「正在跑的 Reading app」。
 *
 * 只有 import_article 走这里：导入要抓正文、要 AI 归类、要建索引，那整条编排在 app 内
 * （chatImportService），无头进程复制一份既不现实也会立刻漂移。三件只读工具一律本地执行，
 * 不碰这一层。
 *
 * 端口与鉴权与浏览器插件完全一致：候选表 17872-17876（同 src-tauri/src/extension_server.rs
 * 的 PORT_CANDIDATES），token 读 app data 目录下的 extension_token.txt，请求头 X-Import-Token。
 */

import { readFile } from 'node:fs/promises';
import { extensionTokenPath } from '@reading/core/paths';

/** 端口候选表，顺序与 Rust 侧 PORT_CANDIDATES、mcpb-bridge 一致 */
const PORT_CANDIDATES = [17872, 17873, 17874, 17875, 17876];

/** 探活超时：回环地址上的一次 GET，1.5 秒还不回就当这个端口没人 */
const PING_TIMEOUT_MS = 1500;
/**
 * 导入的等待窗口。比 Rust 侧 mcp_endpoint 的 call_timeout（300 秒）多留 20 秒——
 * 超时要以 app 的 ok:false 形式回来，而不是这一侧先掐断：前者能说清「哪件工具超时了」。
 */
const IMPORT_TIMEOUT_MS = 320_000;

export const APP_NOT_RUNNING =
  'Reading app 没在运行，import_article 用不了：导入要由 app 抓取正文、判定主题并建立索引，'
  + '这些都在 app 内完成。请先打开 Reading app 再重试。'
  + '（list_books / search_library / read_excerpts 不受影响，app 关着也能用。）';

/** app 那侧能给用户/模型看的失败（token 不对、工具自己报错），区别于底层网络异常 */
export class AppBridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppBridgeError';
  }
}

async function ping(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/ping`, {
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** 按候选表找在跑的 app；找不到返回 null（app 没开是常态，不是异常） */
export async function discoverApp(): Promise<number | null> {
  for (const port of PORT_CANDIDATES) {
    if (await ping(port)) return port;
  }
  return null;
}

async function readToken(): Promise<string> {
  try {
    return (await readFile(extensionTokenPath(), 'utf8')).trim();
  } catch {
    return '';
  }
}

/**
 * 把一次工具调用转发给在跑的 app。app 没开时抛 AppBridgeError（正文即那句人话），
 * 由调用方翻成 isError 的文字回复。
 */
export async function callApp(tool: string, args: Record<string, unknown>): Promise<unknown> {
  const port = await discoverApp();
  if (port === null) throw new AppBridgeError(APP_NOT_RUNNING);

  const token = await readToken();
  if (!token) {
    throw new AppBridgeError(
      '读不到 Reading 的插件 token（app data 目录下的 extension_token.txt）。'
      + '请先在 app 里打开一次「设置 → API 设置」让通道生成 token。',
    );
  }

  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/mcp/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': token },
      body: JSON.stringify({ tool, args }),
      signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AppBridgeError(
        `工具「${tool}」等待 Reading 应答超时（超过 ${IMPORT_TIMEOUT_MS / 1000} 秒）。`,
      );
    }
    throw new AppBridgeError(APP_NOT_RUNNING);
  }

  if (res.status === 401) {
    throw new AppBridgeError('token 不对：app 重新生成过 token，请重启 reading-mcp 让它重读。');
  }
  let body: { ok?: boolean; result?: unknown; error?: unknown };
  try {
    body = (await res.json()) as { ok?: boolean; result?: unknown; error?: unknown };
  } catch {
    throw new AppBridgeError(`Reading 返回了无法解析的应答（HTTP ${res.status}）。`);
  }
  if (body?.ok === true) return body.result ?? null;
  throw new AppBridgeError(String(body?.error ?? `Reading 返回 HTTP ${res.status}`));
}
