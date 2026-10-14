// 深读 MCP 云端中转：Claude（OAuth 连接器）→ /mcp → DeviceRelay DO → 设备 WebSocket → 深读 app。
import { OAuthProvider, type OAuthProviderOptions } from '@cloudflare/workers-oauth-provider';
import { handleAuthorize } from './authorize';
import { deviceStub, readDeviceCredentials, shortId } from './device';
import type { AuthProps, Env } from './env';

export { DeviceRelay } from './deviceRelay';
export { Pairing } from './pairing';

/** DCR 只放行 Claude 的回调与本机 loopback（Claude Code / Inspector） */
const CLAUDE_CALLBACKS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
]);

function isAllowedRedirectUri(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (CLAUDE_CALLBACKS.has(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

const mcpApiHandler: ExportedHandler<Env> & Pick<Required<ExportedHandler<Env>>, 'fetch'> = {
  async fetch(request, env, ctx) {
    const { deviceId } = (ctx as ExecutionContext & { props: AuthProps }).props;
    return deviceStub(env, deviceId).fetch(request);
  },
};

const defaultHandler: ExportedHandler<Env> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/healthz') {
      return Response.json({ ok: true });
    }

    if (pathname === '/authorize') {
      return handleAuthorize(request, env);
    }

    if (pathname === '/device') {
      if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      const creds = readDeviceCredentials(request);
      if (!creds) return new Response('Unauthorized', { status: 401 });
      return deviceStub(env, creds.deviceId).fetch(request);
    }

    if (pathname === '/pair/code') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      const creds = readDeviceCredentials(request);
      if (!creds || !(await deviceStub(env, creds.deviceId).verifySecret(creds.deviceId, creds.secret))) {
        return new Response('Unauthorized', { status: 401 });
      }
      const issued = await env.PAIRING.get(env.PAIRING.idFromName('global')).issue(creds.deviceId);
      console.log(JSON.stringify({ evt: 'pair_code', device: shortId(creds.deviceId) }));
      return Response.json(issued, { headers: { 'Cache-Control': 'no-store' } });
    }

    return new Response('Not Found', { status: 404 });
  },
};

/** 授权只要还在用就一直有效：每次 refresh 把到期时间顺延 90 天（一次配对，长期有效） */
export const REFRESH_TOKEN_IDLE_TTL_SECONDS = 90 * 24 * 60 * 60;

export function providerOptions(env: Env): OAuthProviderOptions<Env> {
  return {
    apiRoute: '/mcp',
    apiHandler: mcpApiHandler,
    defaultHandler,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/token',
    clientRegistrationEndpoint: '/register',
    scopesSupported: ['mcp'],
    refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_SECONDS,
    resourceMetadata: {
      resource: `${env.PUBLIC_URL}/mcp`,
      authorization_servers: [env.PUBLIC_URL],
      resource_name: 'ReadingWiki',
    },
    clientRegistrationCallback: ({ clientMetadata }) => {
      const uris = clientMetadata.redirect_uris;
      if (!Array.isArray(uris) || uris.length === 0 || !uris.every(isAllowedRedirectUri)) {
        return { code: 'invalid_redirect_uri', description: 'redirect_uri is not allowed' };
      }
    },
  };
}

// resource 要用部署地址（env.PUBLIC_URL），所以第一次请求时再建
let provider: OAuthProvider<Env> | undefined;

function getProvider(env: Env): OAuthProvider<Env> {
  provider ??= new OAuthProvider<Env>(providerOptions(env));
  return provider;
}

// 库只按 RFC 9728 发路径版（/.well-known/oauth-protected-resource/mcp）；只认根路径的客户端也给同一份
const ROOT_RESOURCE_METADATA = '/.well-known/oauth-protected-resource';

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === ROOT_RESOURCE_METADATA) {
      url.pathname = `${ROOT_RESOURCE_METADATA}/mcp`;
      request = new Request(url, request);
    }
    return getProvider(env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
