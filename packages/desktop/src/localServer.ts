/**
 * localServer.ts — 本机 127.0.0.1 上的小服务（原 extension_server.rs + mcp_endpoint.rs 的 HTTP 部分 +
 * youtube_player.rs 的播放页）。
 *
 * - POST /import：浏览器插件送来的网页正文，原样推给界面走导入链路；
 * - POST /mcp/call、GET /mcp/lang：Claude 桌面版的薄桥、助手子进程调工具；
 * - GET /youtube/<id>：固定的 YouTube 播放页（让 YouTube 收到 Referer）；
 * - GET /ping、/auth-check。
 *
 * 安全边界：只绑回环地址；固定 32 字节随机令牌（首启生成，存在数据目录 extension_token.txt，
 * 和 Tauri 版同一个文件）；body 上限 10MB。端口 17872 被占就依次试到 17876，全占用只打日志。
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { extensionTokenPath } from '@reading/core/paths';
import { isUiEn, tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { emit } from './ipc';
import { callTimeoutMs, DispatchError, dispatchTool, timeoutMessage } from './toolDispatch';

export const PORT_CANDIDATES = [17872, 17873, 17874, 17875, 17876];
const MAX_BODY_BYTES = 10 * 1024 * 1024;

let endpoint: { token: string; port: number } | null = null;

export function localEndpoint(): { token: string; port: number } | null {
  return endpoint;
}

function isValidToken(t: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(t);
}

function loadOrCreateToken(): string {
  const file = extensionTokenPath();
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (isValidToken(existing)) return existing;
  } catch {
    // 首启没有令牌文件
  }
  const token = randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token);
  return token;
}

export function validVideoId(id: string): boolean {
  return /^[A-Za-z0-9_-]{11}$/.test(id);
}

/** YouTube 视频页可以没有描述，所以只对普通导入强制要求 html */
function isYoutubeUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^www\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? '';
  else if (host === 'youtube.com' && u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
  else if (host === 'youtube.com' && u.pathname.startsWith('/shorts/')) id = u.pathname.split('/')[2] ?? '';
  return validVideoId(id);
}

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Import-Token',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Private-Network': 'true',
};

function respond(res: http.ServerResponse, status: number, body: string | object): void {
  res.writeHead(status, CORS_HEADERS);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function playerHtml(id: string): string {
  const title = isUiEn() ? 'YouTube video' : 'YouTube 视频';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin"><meta name="viewport" content="width=device-width,initial-scale=1"><title>YouTube</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden;background:#000}</style></head><body><iframe title="${title}" src="https://www.youtube.com/embed/${id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></body></html>`;
}

async function handleImport(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const body = await readBody(req);
  if (body === null) return respond(res, 413, { ok: false, error: 'TOO_LARGE' });
  let payload: { url?: string; title?: string; html?: string; siteName?: string | null; capturedAt?: number | null };
  try {
    payload = JSON.parse(body);
  } catch {
    return respond(res, 400, { ok: false, error: 'BAD_PAYLOAD' });
  }
  const url = typeof payload.url === 'string' ? payload.url : '';
  const html = typeof payload.html === 'string' ? payload.html : '';
  if (!url.trim() || (!html.trim() && !isYoutubeUrl(url))) return respond(res, 400, { ok: false, error: 'BAD_PAYLOAD' });
  emit('extension-import', {
    url,
    title: typeof payload.title === 'string' ? payload.title : '',
    html,
    siteName: payload.siteName ?? null,
    capturedAt: payload.capturedAt ?? null,
  });
  respond(res, 200, { ok: true });
}

async function handleCall(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const body = await readBody(req);
  if (body === null) return respond(res, 413, { ok: false, error: 'TOO_LARGE' });
  let parsed: { tool?: unknown; args?: unknown };
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    return respond(res, 400, { ok: false, error: tr(`JSON 不合法: ${(e as Error).message}`, `Invalid JSON: ${(e as Error).message}`) });
  }
  const tool = typeof parsed.tool === 'string' ? parsed.tool.trim() : '';
  if (!tool) return respond(res, 400, { ok: false, error: tr('缺少 tool', 'Missing tool') });
  const args = parsed.args == null ? {} : parsed.args;
  if (typeof args !== 'object' || Array.isArray(args)) {
    return respond(res, 400, { ok: false, error: tr('args 必须是 JSON 对象', 'args must be a JSON object') });
  }
  const timeout = callTimeoutMs(tool);
  try {
    const reply = await dispatchTool('mcp', 'tools/call', tool, args as Record<string, unknown>, timeout);
    respond(
      res,
      200,
      reply.ok
        ? { ok: true, result: reply.result ?? null }
        : { ok: false, error: reply.error ?? tr('工具执行失败', 'Tool execution failed') },
    );
  } catch (e) {
    if (e instanceof DispatchError && e.kind === 'timeout') {
      respond(res, 200, { ok: false, error: timeoutMessage(tool, timeout) });
    } else {
      respond(res, 500, { ok: false, error: 'SERVICE_UNAVAILABLE' });
    }
  }
}

function serve(token: string) {
  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const route = (req.url ?? '').split('?')[0];
    const authed = req.headers['x-import-token'] === token;
    try {
      if (req.method === 'OPTIONS') return respond(res, 204, '');
      if (req.method === 'GET' && route === '/ping') return respond(res, 200, { ok: true, app: 'reading' });
      if (req.method === 'GET' && route === '/auth-check') {
        return authed ? respond(res, 200, { ok: true }) : respond(res, 401, { ok: false, error: 'BAD_TOKEN' });
      }
      if (req.method === 'GET' && route.startsWith('/youtube/')) {
        const id = route.slice('/youtube/'.length);
        if (!validVideoId(id)) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          return res.end('Invalid video id');
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.youtube.com",
        });
        return res.end(playerHtml(id));
      }
      if (req.method === 'POST' && route === '/import') {
        if (!authed) return respond(res, 401, { ok: false, error: 'BAD_TOKEN' });
        return await handleImport(req, res);
      }
      if (req.method === 'POST' && route === '/mcp/call') {
        if (!authed) return respond(res, 401, { ok: false, error: 'BAD_TOKEN' });
        return await handleCall(req, res);
      }
      if (req.method === 'GET' && route === '/mcp/lang') {
        if (!authed) return respond(res, 401, { ok: false, error: 'BAD_TOKEN' });
        return respond(res, 200, { ok: true, ui_language: isUiEn() ? 'en' : 'zh' });
      }
      respond(res, 404, { ok: false, error: 'NOT_FOUND' });
    } catch (e) {
      console.error('[extension] request failed:', e);
      if (!res.headersSent) respond(res, 500, { ok: false, error: 'INTERNAL' });
    }
  };
}

function listen(server: http.Server, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const onError = () => {
      server.removeListener('listening', onListening);
      resolve(false);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/** 启动本地服务。任何一步失败都只打日志，不影响 app 启动 */
export async function startLocalServer(): Promise<void> {
  let token: string;
  try {
    token = loadOrCreateToken();
  } catch (e) {
    console.error('[extension] token setup failed, extension import channel not started:', e);
    return;
  }
  for (const port of PORT_CANDIDATES) {
    const server = http.createServer(serve(token));
    if (await listen(server, port)) {
      endpoint = { token, port };
      console.log(`[extension] extension import channel listening on 127.0.0.1:${port}`);
      return;
    }
    console.warn(`[extension] failed to bind port ${port}, trying next`);
  }
  console.error(`[extension] all candidate ports ${PORT_CANDIDATES.join(',')} unavailable, extension import channel not started`);
}

registerCommand('get_extension_import_token', () => {
  if (!endpoint) throw new Error(tr('插件导入通道未启动', "Extension import channel isn't running"));
  return JSON.stringify(endpoint);
});

registerCommand('get_youtube_player_url', a => {
  if (!validVideoId(a.videoId)) throw new Error(tr('无效的 YouTube 视频 ID', 'Invalid YouTube video ID'));
  if (!endpoint) throw new Error(tr('本地播放服务未启动', "Local playback service isn't running"));
  return `http://127.0.0.1:${endpoint.port}/youtube/${a.videoId}`;
});

/** 探测这条视频能不能嵌在外站播放：oembed 401 = 上传者禁止；200 = 允许；其余算未知（报错，界面按不拦处理） */
registerCommand('check_youtube_embeddable', async a => {
  if (!validVideoId(a.videoId)) throw new Error(tr(`不合法的视频 id: ${a.videoId}`, `Invalid video ID: ${a.videoId}`));
  const url = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${a.videoId}&format=json`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (res.status === 401) return false;
  if (res.status === 200) return true;
  throw new Error(tr(`探测嵌入权限返回 ${res.status}`, `Embed permission check returned ${res.status}`));
});
