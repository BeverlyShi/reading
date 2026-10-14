// /authorize：配对码页面。GET 出页面（beginConsent 把 OAuth 请求存在服务端，表单只带 handle），
// POST 先认领配对码，成功才 approveConsent（handle 只能用一次，输错码不消耗它）。
import { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider';
import type { AuthProps, Env } from './env';
import { shortId } from './device';

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

interface PageOptions {
  handle: string;
  clientName: string;
  redirectHost: string;
  error?: string;
}

function renderPage({ handle, clientName, redirectHost, error }: PageOptions): string {
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>连接深读 / Connect ReadingWiki</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f6f4;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',sans-serif;color:#1a1a1a">
<main style="width:100%;max-width:360px;margin:24px;padding:32px 28px;background:#fff;border:1px solid #e6e6e2;border-radius:12px">
<h1 style="margin:0 0 12px;font-size:16px;font-weight:600">连接深读 / Connect ReadingWiki</h1>
<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#555">在深读的 设置 → 连接 Claude 里找到配对码<br>Find the pairing code under Settings → Connect Claude in ReadingWiki</p>
<p style="margin:0 0 20px;font-size:12px;line-height:1.6;color:#888">${escape(clientName)} → ${escape(redirectHost)}</p>
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escape(handle)}">
<input type="hidden" name="client_name" value="${escape(clientName)}">
<input type="hidden" name="redirect_host" value="${escape(redirectHost)}">
<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus
  aria-label="配对码 / Pairing code" placeholder="000000"
  style="box-sizing:border-box;width:100%;padding:10px 12px;font-size:16px;letter-spacing:6px;text-align:center;font-variant-numeric:tabular-nums;border:1px solid #d4d4cf;border-radius:8px;outline:none">
${error ? `<p role="alert" style="margin:10px 0 0;font-size:13px;color:#c0392b">${escape(error)}</p>` : ''}
<button type="submit" style="margin-top:16px;width:100%;padding:10px 12px;font-size:14px;font-weight:600;color:#fff;background:#1a1a1a;border:0;border-radius:8px;cursor:pointer">连接 / Connect</button>
</form>
</main>
</body>
</html>`;
}

function textResponse(message: string, status: number): Response {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

function htmlResponse(html: string, status: number, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(html, { status, headers });
}

const ERR_WRONG_CODE = '配对码不对或已过期 / Wrong or expired code';
const ERR_RATE_LIMITED = '尝试次数过多，请一分钟后再试 / Too many attempts, try again in a minute';
const ERR_EXPIRED_PAGE = '页面已过期，请回到 Claude 重新连接 / This page has expired. Go back to Claude and connect again.';

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return htmlResponse(
        renderPage({ handle: consent.handle, clientName: details.clientName, redirectHost: details.redirectHost }),
        200,
        consent.headers,
      );
    }

    if (request.method === 'POST') {
      const form = await request.formData();
      const handle = String(form.get('handle') ?? '');
      const code = String(form.get('code') ?? '').replace(/\s+/g, '');
      const page = {
        handle,
        clientName: String(form.get('client_name') ?? ''),
        redirectHost: String(form.get('redirect_host') ?? ''),
      };
      if (!handle) return textResponse(ERR_EXPIRED_PAGE, 400);

      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      const pairing = env.PAIRING.get(env.PAIRING.idFromName('global'));
      const claimed = await pairing.claim(code, ip);
      if (!claimed.ok) {
        console.log(JSON.stringify({ evt: 'pair_claim', status: claimed.reason }));
        const limited = claimed.reason === 'rate_limited';
        return htmlResponse(
          renderPage({ ...page, error: limited ? ERR_RATE_LIMITED : ERR_WRONG_CODE }),
          limited ? 429 : 400,
        );
      }

      const deviceId = claimed.deviceId;
      const approved = await oauth.approveConsent(request, handle, { scope: ['mcp'] });
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: deviceId,
        metadata: {},
        scope: ['mcp'],
        props: { deviceId } satisfies AuthProps,
      });
      console.log(JSON.stringify({ evt: 'pair_claim', status: 'ok', device: shortId(deviceId) }));
      approved.headers.set('Location', redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }

    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, POST' } });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError) {
      return textResponse(request.method === 'POST' ? ERR_EXPIRED_PAGE : error.description, 400);
    }
    if (error instanceof CimdFetchError) {
      return textResponse('This app could not be verified.', 400);
    }
    throw error;
  }
}
