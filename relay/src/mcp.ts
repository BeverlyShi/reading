// MCP Streamable HTTP 端点（手写，无状态）：只收 POST，一次一条 JSON-RPC，回 application/json。
// initialize / ping / 通知在中转本地应答；tools/list、tools/call 转发给设备。
import pkg from '../package.json';
import { MCP_INSTRUCTIONS } from './instructions.generated';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25'];
const DEFAULT_HEADER_VERSION = '2025-03-26';
const FALLBACK_NEGOTIATED_VERSION = '2025-06-18';

export const TOOLS_LIST_TIMEOUT_MS = 20_000;
// Claude 上限 240s：中转等 230 秒，app 侧（packages/desktop/src/toolDispatch.ts）短 120 / 长 225 秒先超时、
// 以工具结果的形式回来；这里的 230 只兜 app 卡死或断线的情形。
export const TOOLS_CALL_TIMEOUT_MS = 230_000;

export type Lang = 'zh' | 'en';

const MESSAGES: Record<Lang, { offline: string; timeout: string }> = {
  zh: {
    offline: '深读没有运行。请打开深读 app 后再试一次。',
    timeout: '深读在 230 秒内没有响应，请检查 app 是否卡住，稍后再试。',
  },
  en: {
    offline: 'ReadingWiki is not running. Open the ReadingWiki app and try again.',
    timeout: 'ReadingWiki did not respond within 230 seconds. Check the app and try again later.',
  },
};

export type ForwardOutcome =
  | { kind: 'result'; result: unknown }
  | { kind: 'error'; error: unknown }
  | { kind: 'offline' }
  | { kind: 'timeout' };

/** DeviceRelay 提供给端点的能力 */
export interface McpBackend {
  forward(method: string, params: unknown, timeoutMs: number): Promise<ForwardOutcome>;
  getToolsCache(): unknown;
  putToolsCache(result: unknown): void;
  lang(): Lang;
}

export interface McpOutcome {
  response: Response;
  /** 日志用：JSON-RPC 方法名（解析不出就是 HTTP 层的说明） */
  method: string;
  /** 日志用：结果状态 */
  status: string;
}

type JsonRpcId = string | number | null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcResult(id: JsonRpcId, result: unknown): Response {
  return json({ jsonrpc: '2.0', id, result });
}

function rpcError(id: JsonRpcId, code: number, message: string, status = 200): Response {
  return json({ jsonrpc: '2.0', id, error: { code, message } }, status);
}

function isRpcError(value: unknown): value is { code: number; message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { code?: unknown }).code === 'number' &&
    typeof (value as { message?: unknown }).message === 'string'
  );
}

function toolErrorText(text: string) {
  return { content: [{ type: 'text', text }], isError: true };
}

export async function handleMcpRequest(request: Request, backend: McpBackend): Promise<McpOutcome> {
  if (request.method !== 'POST') {
    return {
      response: new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } }),
      method: request.method,
      status: '405',
    };
  }

  const headerVersion = request.headers.get('MCP-Protocol-Version') ?? DEFAULT_HEADER_VERSION;
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(headerVersion)) {
    return {
      response: rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${headerVersion}`, 400),
      method: '-',
      status: 'bad_version',
    };
  }

  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json\b/i.test(contentType)) {
    return {
      response: new Response('Unsupported Media Type', { status: 415 }),
      method: '-',
      status: '415',
    };
  }

  let message: unknown;
  try {
    message = JSON.parse(await request.text());
  } catch {
    return { response: rpcError(null, -32700, 'Parse error', 400), method: '-', status: 'parse_error' };
  }

  if (Array.isArray(message)) {
    return {
      response: rpcError(null, -32600, 'Batch requests are not supported', 400),
      method: '-',
      status: 'batch',
    };
  }
  if (typeof message !== 'object' || message === null) {
    return { response: rpcError(null, -32600, 'Invalid Request'), method: '-', status: 'invalid' };
  }

  const msg = message as { id?: JsonRpcId; method?: unknown; params?: unknown };
  const hasId = 'id' in msg && msg.id !== undefined;

  // 通知（含 initialized）与客户端发来的响应：202 空体
  if (!hasId) {
    const method = typeof msg.method === 'string' ? msg.method : '-';
    return { response: new Response(null, { status: 202 }), method, status: '202' };
  }

  const id = msg.id as JsonRpcId;
  if (typeof msg.method !== 'string') {
    return { response: rpcError(id, -32600, 'Invalid Request'), method: '-', status: 'invalid' };
  }
  const method = msg.method;

  switch (method) {
    case 'initialize': {
      const requested = (msg.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const protocolVersion =
        typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : FALLBACK_NEGOTIATED_VERSION;
      return {
        response: rpcResult(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'readingwiki-relay', version: pkg.version },
          // 三句话介绍 Reading 并指向插件技能 reading-wiki；由 scripts/gen-wiki-rules.mjs 从 core 的规范真源生成
          instructions: MCP_INSTRUCTIONS,
        }),
        method,
        status: 'ok',
      };
    }

    case 'ping':
      return { response: rpcResult(id, {}), method, status: 'ok' };

    case 'tools/list': {
      const outcome = await backend.forward(method, msg.params ?? {}, TOOLS_LIST_TIMEOUT_MS);
      if (outcome.kind === 'result') {
        backend.putToolsCache(outcome.result);
        return { response: rpcResult(id, outcome.result), method, status: 'ok' };
      }
      if (outcome.kind === 'error') {
        const err = isRpcError(outcome.error) ? outcome.error : { code: -32603, message: 'Internal error' };
        return { response: json({ jsonrpc: '2.0', id, error: err }), method, status: 'device_error' };
      }
      const cached = backend.getToolsCache();
      return {
        response: rpcResult(id, cached ?? { tools: [] }),
        method,
        status: `${outcome.kind}${cached ? '_cached' : '_empty'}`,
      };
    }

    case 'tools/call': {
      const outcome = await backend.forward(method, msg.params ?? {}, TOOLS_CALL_TIMEOUT_MS);
      if (outcome.kind === 'result') {
        return { response: rpcResult(id, outcome.result), method, status: 'ok' };
      }
      if (outcome.kind === 'error') {
        const err = isRpcError(outcome.error) ? outcome.error : { code: -32603, message: 'Internal error' };
        return { response: json({ jsonrpc: '2.0', id, error: err }), method, status: 'device_error' };
      }
      const text = MESSAGES[backend.lang()][outcome.kind];
      return { response: rpcResult(id, toolErrorText(text)), method, status: outcome.kind };
    }

    default:
      return { response: rpcError(id, -32601, 'Method not found'), method, status: 'not_found' };
  }
}
