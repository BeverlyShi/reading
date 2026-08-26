/**
 * appBridge.ts — 转发给「正在跑的 Reading app」。
 *
 * 写工具走这里：import_article、revise_outline、present_outline 与三件资产创作工具的写入
 * 编排都在 app 内。无头进程复制一份既不现实也会立刻漂移。只读工具一律本地执行，不碰这一层。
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
/** 其余转发工具的等待窗口：同理比 Rust 侧的 CALL_TIMEOUT（120 秒）多留 20 秒 */
const CALL_TIMEOUT_MS = 140_000;

function timeoutFor(tool: string): number {
  return tool === 'import_article' ? IMPORT_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

/** app 没开时说的那句话：只读工具照常可用这件事要点明，否则模型会以为整套工具都废了 */
const READONLY_STILL_WORKS =
  '（browse_library / search_library / read_source_context / read_excerpts / read_outline / '
  + 'inspect_canvas_presentation 不受影响，app 关着也能用。）';

const NOT_RUNNING: Record<string, string> = {
  import_article:
    'Reading app 没在运行，import_article 用不了：导入要由 app 抓取正文、判定主题并建立索引，'
    + '这些都在 app 内完成。请先打开 Reading app 再重试。'
    + READONLY_STILL_WORKS,
  revise_outline:
    '修订大纲需要 Reading app 正在运行：大纲写入由 app 完成，本次修订**一条都没生效**。'
    + '请先打开 Reading app 再把这批 ops 原样重发一次。'
    + READONLY_STILL_WORKS,
  present_outline:
    '呈现大纲需要 Reading app 正在运行：画布校验与原子写入都由 app 完成，本次方案**没有产生任何写入**。'
    + '请先打开 Reading app，再把同一份 plan 原样重发一次。'
    + READONLY_STILL_WORKS,
  preview_canvas_asset_draft:
    '样式预览要在 Reading app 的画布上套用，app 没在运行就没地方看：本次**没有进入预览**。'
    + '请先打开 Reading app，再用同一个 draft_id 重试。'
    + READONLY_STILL_WORKS,
};

export function appNotRunning(tool: string): string {
  return NOT_RUNNING[tool]
    ?? `Reading app 没在运行，工具「${tool}」用不了：它要由 app 执行。请先打开 Reading app 再重试。`
    + READONLY_STILL_WORKS;
}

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
  if (port === null) throw new AppBridgeError(appNotRunning(tool));

  const token = await readToken();
  if (!token) {
    throw new AppBridgeError(
      '读不到 Reading 的插件 token（app data 目录下的 extension_token.txt）。'
      + '请先在 app 里打开一次「设置 → API 设置」让通道生成 token。',
    );
  }

  const timeout = timeoutFor(tool);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/mcp/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': token },
      body: JSON.stringify({ tool, args }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AppBridgeError(
        `工具「${tool}」等待 Reading 应答超时（超过 ${timeout / 1000} 秒）。`,
      );
    }
    throw new AppBridgeError(appNotRunning(tool));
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
