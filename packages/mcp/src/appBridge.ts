/**
 * appBridge.ts — 转发给「正在跑的 Reading app」。
 *
 * 写工具走这里：抓取正文、归类、写 wiki 文件、刷索引与 git 提交的编排都在 app 内。无头进程
 * 复制一份既不现实也会立刻漂移。只读工具一律本地执行，不碰这一层。
 *
 * 端口与鉴权与浏览器插件完全一致：候选表 17872-17876（同 packages/desktop/src/localServer.ts
 * 的 PORT_CANDIDATES），token 读 app data 目录下的 extension_token.txt，请求头 X-Import-Token。
 */

import { readFile } from 'node:fs/promises';
import { extensionTokenPath } from '@reading/core/paths';

/** 端口候选表，顺序与 Rust 侧 PORT_CANDIDATES、mcpb-bridge 一致 */
const PORT_CANDIDATES = [17872, 17873, 17874, 17875, 17876];

/** 探活超时：回环地址上的一次 GET，1.5 秒还不回就当这个端口没人 */
const PING_TIMEOUT_MS = 1500;
/**
 * 导入的等待窗口。比 Rust 侧 mcp_endpoint 的 call_timeout 长档（225 秒）多留 5 秒——
 * 超时要以 app 的 ok:false 形式回来，而不是这一侧先掐断：前者能说清「哪件工具超时了」。
 * 两档都得在 Claude 上限 240s 之内。
 */
const IMPORT_TIMEOUT_MS = 230_000;
/** 其余转发工具的等待窗口：同理比 Rust 侧的短档（120 秒）多留 5 秒 */
const CALL_TIMEOUT_MS = 125_000;

/**
 * 只有 manage_files 走长档：它接了原 import_article 的导入职责（import 一条链接要抓取、
 * 解析、可能还要转写），真的要跑几分钟。其余写工具都是本地文件操作，走默认档。
 */
function timeoutFor(tool: string): number {
  return tool === 'manage_files' ? IMPORT_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

/** app 没开时说的那句话：读两件与写速递照常可用这件事要点明，否则模型会以为整套工具都废了 */
const READONLY_STILL_WORKS =
  '（读的两件 check_feeds / browse_topics 与写信息速递的 edit_page（action=create、kind=速递）'
  + '不受影响，app 关着也能用；check_feeds 这时只读库、不拉新，browse_topics 的 map 要 app 开着。）';

const NOT_RUNNING: Record<string, string> = {
  manage_feeds:
    'Reading app 未在运行，manage_feeds 用不了：发现订阅地址、首次拉取与删源都要由 app 去做，'
    + '这些都只能在 app 内完成。请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
  manage_topics:
    'Reading app 未在运行，manage_topics 用不了：新建、改名、删除主题要改主题文件与索引，'
    + '都在 app 内完成。请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
  manage_files:
    'Reading app 未在运行，manage_files 用不了：导入链接要 app 抓取解析，挪动、改名、删除文件'
    + '也都在 app 内完成。请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
  edit_page:
    'Reading app 未在运行，edit_page 用不了：写 wiki 文件、刷新索引与 git 提交都在 app 内完成。'
    + '请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
  transcribe_media:
    'Reading app 未在运行，transcribe_media 用不了：转写要由 app 在后台跑（读百炼 Key、抽音频、提交识别），'
    + '这些都只能在 app 内完成。请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
  check_feeds:
    'Reading app 未在运行，check_feeds 这一次没能让 app 去拉新。'
    + '请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
  browse_topics:
    'Reading app 未在运行，browse_topics 本该直接读本地库、不需要 app；'
    + '走到这里说明接线有问题，请让用户打开 Reading app 后重试。'
    + READONLY_STILL_WORKS,
};

export function appNotRunning(tool: string): string {
  return NOT_RUNNING[tool]
    ?? `Reading app 未在运行，工具「${tool}」用不了：它要由 app 执行。`
    + '请让用户打开 Reading app 后重试。'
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
  // app 内置助手的子进程：只认起它的那个 app（开发时可能同时开着别的 app 占着 17872）
  const own = Number(process.env.WENJI_APP_PORT);
  if (own) return (await ping(own)) ? own : null;
  for (const port of PORT_CANDIDATES) {
    if (await ping(port)) return port;
  }
  return null;
}

/**
 * app 在不在跑。读工具据此选路：**开着就转发给 app**（能让调度器拉新、能现抓全文），
 * 关着才在本进程里直读库——同一件工具在两种环境下能力不同，但都有答案。
 */
export async function isAppRunning(): Promise<boolean> {
  return (await discoverApp()) !== null;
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
      // manage_files 超时时导入仍在 app 里跑，要说清，免得模型重导一遍
      throw new AppBridgeError(
        tool === 'manage_files'
          ? '导入仍在后台进行，稍后在主题页查看结果。'
          : `工具「${tool}」等待 Reading 应答超时（超过 ${timeout / 1000} 秒）。`,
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
