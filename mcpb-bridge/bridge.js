/**
 * bridge.js — 薄桥的转发逻辑（MCP 接入批次 1）
 *
 * 这一层只做三件事：找到 app 监听的端口、把工具调用 POST 到 /mcp/call、把应答原样带回。
 * 工具怎么执行、结果长什么样全在 app 那一侧（src/services/mcpBridgeService.ts），
 * 这里**不解析也不加工任何工具结果**——薄桥一旦开始理解数据，两边的口径迟早漂移。
 *
 * 端口：app 默认监听 127.0.0.1:17872，被占用会顺延到 17876（与 Rust 侧 PORT_CANDIDATES、
 * Chrome 插件 background.js 同一张表）。命中的端口缓存起来，连不上时重探一次再重试——
 * app 重启后换端口是常态，用户不该为此重装扩展。
 *
 * 鉴权：与浏览器插件导入完全同一个 token，同一个请求头 X-Import-Token。
 */

/** 端口候选表，顺序与 src-tauri/src/extension_server.rs 的 PORT_CANDIDATES 一致 */
export const PORT_CANDIDATES = [17872, 17873, 17874, 17875, 17876];

/** 探活超时：回环地址上的一次 GET，1.5 秒还不回就当这个端口没人 */
const PING_TIMEOUT_MS = 1500;
/**
 * 调用超时按工具分档，每档都比 Rust 侧（src-tauri/src/mcp_endpoint.rs 的 call_timeout：
 * 120 / 300 秒）多留 20 秒——超时要以 app 的 ok:false 形式回来，而不是薄桥先掐断：
 * 前者能告诉用户「哪件工具超时了」，后者只剩一个断掉的连接。
 */
const CALL_TIMEOUT_MS = 130_000;
const IMPORT_TIMEOUT_MS = 320_000;

/**
 * 某件工具该等多久。名字对不上的工具走默认档，交由 app 去报「未知工具」。
 * 走长档的只有 manage_topics：它的 move 动作接了原 import_article 的抓取解析职责。
 */
export function callTimeoutMs(tool) {
  if (tool === 'manage_topics') return IMPORT_TIMEOUT_MS;
  return CALL_TIMEOUT_MS;
}

const NOT_RUNNING = `连不上 Reading（已试 127.0.0.1:${PORT_CANDIDATES[0]}-${PORT_CANDIDATES[PORT_CANDIDATES.length - 1]}）`
  + '——请确认 Reading app 正在运行；app 刚启动时通道也要几秒才起来。';

/** 能给用户/模型看的失败：app 没开、token 不对、工具自己报错。区别于底层网络异常（那种要重探端口） */
export class BridgeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BridgeError';
  }
}

/**
 * app 侧的工具清单：六件，读三件 + 会真实写入用户数据的三件。
 * 唯一来源是 core 的 tools/defs.ts，本目录这份由 `pnpm gen:mcp-defs` 生成（薄桥是独立打包的
 * 纯 JS 包，`mcpb pack` 只收自己目录下的文件，没法 import TS 源码），由
 * tests/mcpToolDefs.test.ts 钉死两边一致；随批 6 的 .mcpb 改造一并删除。
 */
export { TOOLS } from './tool-defs.generated.js';

/**
 * 建一座桥。port 给定时跳过探测（用户在扩展配置里写死了端口），否则按候选表探活。
 * fetchImpl 只为单测留口，生产一律用全局 fetch。
 */
export function createBridge({ token, port, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const fixedPort = Number.isFinite(port) && port > 0 ? Math.floor(port) : null;
  let cachedPort = fixedPort;

  async function ping(candidate) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${candidate}/ping`, {
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** 按候选表找 app；配了固定端口就只认那一个。找不到返回 null */
  async function discover() {
    if (fixedPort !== null) {
      cachedPort = (await ping(fixedPort)) ? fixedPort : null;
      return cachedPort;
    }
    for (const candidate of PORT_CANDIDATES) {
      if (await ping(candidate)) {
        cachedPort = candidate;
        log(`[bridge] 已连上 Reading：127.0.0.1:${candidate}`);
        return candidate;
      }
    }
    cachedPort = null;
    return null;
  }

  /** 发一次调用。app 层面的失败（401 / ok:false / 超时）翻成 BridgeError，网络异常原样抛出 */
  async function post(candidate, tool, args) {
    const timeout = callTimeoutMs(tool);
    let res;
    try {
      res = await fetchImpl(`http://127.0.0.1:${candidate}/mcp/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Import-Token': token },
        body: JSON.stringify({ tool, args }),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      // 超时不重探端口：重试等于再等一整轮，而 app 那边多半还在算
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        throw new BridgeError(`工具「${tool}」等待 Reading 应答超时（超过 ${timeout / 1000} 秒）。`);
      }
      throw e;
    }

    if (res.status === 401) {
      throw new BridgeError('token 不对。请在 Reading 的「设置 → API 设置」里重新复制插件 token，'
        + '粘进本扩展的配置里。');
    }
    let body;
    try {
      body = await res.json();
    } catch {
      throw new BridgeError(`Reading 返回了无法解析的应答（HTTP ${res.status}）。`);
    }
    if (body?.ok === true) return body.result ?? null;
    throw new BridgeError(String(body?.error ?? `Reading 返回 HTTP ${res.status}`));
  }

  return {
    discover,
    /** 当前缓存端口，只给日志/测试看 */
    get port() {
      return cachedPort;
    },
    /**
     * 转发一次工具调用。连接类故障重探端口后再试一次——app 重启换端口时用户无感。
     */
    async call(tool, args) {
      const candidate = cachedPort ?? (await discover());
      if (candidate === null) throw new BridgeError(NOT_RUNNING);
      try {
        return await post(candidate, tool, args);
      } catch (e) {
        if (e instanceof BridgeError) throw e;
        log(`[bridge] 端口 ${candidate} 连接失败（${e?.message ?? e}），重新探测`);
        cachedPort = null;
        const retry = await discover();
        if (retry === null) throw new BridgeError(NOT_RUNNING);
        return post(retry, tool, args);
      }
    },
  };
}
