/**
 * deepseek — DeepSeek 的三个独立接口（2026-11-13 开放）：联网搜索、读网页、识字（OCR）。
 *
 * 只管发请求、解析、把失败翻成人话（中英两版），Key 由调用方传：这里不读钥匙串
 * （Node 侧取 Key 用 @reading/core/gateway/node 的 readProviderKey）。
 * 鉴权与对话模型同一把 Key（Bearer）。各接口的超时：搜索 20 秒、读网页 30 秒、识字 180 秒
 * （识字的上传要在 120 秒内传完、整次在 180 秒内结束，见官方文档）。
 *
 * 计费口径（官方，2026-11）：搜索、读网页各 $0.75 / 千次成功请求；识字 $0.225 / 千页（按成功识别的页数）。
 */

import { DEEPSEEK_TOOLS_BASE_URL } from '../gateway/providers/deepseek.js';
import { pick } from '../tools/lang.js';
import type { McpUiLanguage } from '../tools/types.js';

/** 地址登记在模型网关（gateway/providers/deepseek.ts），与对话接口同一处 */
export { DEEPSEEK_TOOLS_BASE_URL };

export const DEEPSEEK_SEARCH_TIMEOUT_MS = 20_000;
export const DEEPSEEK_FETCH_TIMEOUT_MS = 30_000;
export const DEEPSEEK_OCR_TIMEOUT_MS = 180_000;

/** 搜索词长度上限（接口要求 1–128 字符） */
export const DEEPSEEK_SEARCH_MAX_QUERY = 128;
/** 一次最多要几条（接口上限） */
export const DEEPSEEK_SEARCH_MAX_COUNT = 50;
/** 读网页的网址长度上限 */
export const DEEPSEEK_FETCH_MAX_URL = 8192;
/** 识字的文件上限：100 MiB、1000 页 */
export const DEEPSEEK_OCR_MAX_BYTES = 100 * 1024 * 1024;
export const DEEPSEEK_OCR_MAX_PAGES = 1000;

export type DeepseekOp = 'search' | 'fetch' | 'ocr';

export type DeepseekErrorCode =
  | 'invalid_input'
  | 'bad_request'
  | 'auth'
  | 'balance'
  | 'forbidden'
  | 'not_found'
  | 'timeout'
  | 'too_large'
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'bad_response'
  | 'other';

/** 接口失败：message 已是给人看的话（按调用时的语言），status 是 HTTP 状态码（网络错、超时没有） */
export class DeepseekToolError extends Error {
  readonly code: DeepseekErrorCode;
  readonly status?: number;
  constructor(code: DeepseekErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'DeepseekToolError';
    this.code = code;
    this.status = status;
  }
}

export interface DeepseekCallOptions {
  apiKey: string;
  /** 报错用的语言，默认中文 */
  lang?: McpUiLanguage;
  /** 测试注入 */
  fetcher?: typeof fetch;
  /** 调用方的取消（用户点停止）；取消时原样抛 AbortError，不翻成超时 */
  signal?: AbortSignal;
  /** 换掉默认超时（测试用） */
  timeoutMs?: number;
}

const OP_LABEL: Record<DeepseekOp, { zh: string; en: string }> = {
  search: { zh: 'DeepSeek 搜索', en: 'DeepSeek search' },
  fetch: { zh: 'DeepSeek 读网页', en: 'DeepSeek page reader' },
  ocr: { zh: 'DeepSeek 识字', en: 'DeepSeek OCR' },
};

function detailSuffix(detail: string | undefined, lang: McpUiLanguage): string {
  if (!detail) return '';
  return pick(lang, { zh: `（${detail}）`, en: ` (${detail})` });
}

/** HTTP 状态码 → 人话 */
export function deepseekHttpError(
  op: DeepseekOp,
  status: number,
  lang: McpUiLanguage = 'zh',
  detail?: string,
): DeepseekToolError {
  const label = pick(lang, OP_LABEL[op]);
  const d = detailSuffix(detail, lang);
  const make = (code: DeepseekErrorCode, zh: string, en: string) => new DeepseekToolError(code, pick(lang, { zh, en }), status);
  if (status === 401) {
    return make('auth', `${label}失败：DeepSeek API Key 无效或已失效，请在设置里重新填写。`,
      `${label} failed: the DeepSeek API key is invalid or expired; please re-enter it in Settings.`);
  }
  if (status === 402) {
    return make('balance', `${label}失败：DeepSeek 账户余额不足，请到 DeepSeek 开放平台（platform.deepseek.com）充值后再试。`,
      `${label} failed: your DeepSeek balance is insufficient; please top up at platform.deepseek.com and try again.`);
  }
  if (status === 403) {
    return op === 'fetch'
      ? make('forbidden', `${label}失败：这个网页被 DeepSeek 的安全策略拒绝读取${d}。`,
        `${label} failed: DeepSeek's safety policy refused to read this page${d}.`)
      : make('forbidden', `${label}失败：DeepSeek 拒绝了这次请求${d}。`, `${label} failed: DeepSeek refused the request${d}.`);
  }
  if (status === 404) {
    return op === 'fetch'
      ? make('not_found', `${label}失败：DeepSeek 在这个网页上没有取到可用的内容。`,
        `${label} failed: DeepSeek found no usable content on this page.`)
      : make('not_found', `${label}失败：接口不存在（404），可能是接口地址变了。`,
        `${label} failed: endpoint not found (404); the API address may have changed.`);
  }
  if (status === 408) {
    return make('timeout', `${label}失败：DeepSeek 处理超时，请稍后再试。`, `${label} failed: DeepSeek timed out; please try again later.`);
  }
  if (status === 413) {
    return make('too_large', `${label}失败：文件太大，识字最多 100 MiB、1000 页。`,
      `${label} failed: the file is too large; OCR accepts up to 100 MiB and 1000 pages.`);
  }
  if (status === 429) {
    return make('rate_limit', `${label}失败：请求太频繁${op === 'ocr' ? '（或同时识字的文件太多）' : ''}，请稍后再试。`,
      `${label} failed: too many requests${op === 'ocr' ? ' (or too many OCR jobs at once)' : ''}; please try again later.`);
  }
  if (status >= 500) {
    return make('server', `${label}失败：DeepSeek 服务暂时出错（${status}），请稍后再试。`,
      `${label} failed: DeepSeek had a server error (${status}); please try again later.`);
  }
  if (status === 400 || status === 422) {
    return make('bad_request', `${label}失败：请求参数不对${d}。`, `${label} failed: invalid request${d}.`);
  }
  return make('other', `${label}失败：HTTP ${status}${d}。`, `${label} failed: HTTP ${status}${d}.`);
}

/** 错误体里的说明（`{ error: { message } }` 或 `{ message }`），读不到返回 undefined */
function errorDetail(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const b = body as { error?: unknown; message?: unknown };
  if (typeof b.error === 'string') return b.error.slice(0, 200);
  if (b.error && typeof b.error === 'object') {
    const m = (b.error as { message?: unknown }).message;
    if (typeof m === 'string' && m.trim()) return m.trim().slice(0, 200);
  }
  if (typeof b.message === 'string' && b.message.trim()) return b.message.trim().slice(0, 200);
  return undefined;
}

function parseJson(text: string): unknown {
  // 识字处理中先发空行保活，整个 body 仍是合法 JSON，前后空白去掉再解析
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

async function call(op: DeepseekOp, init: RequestInit, opts: DeepseekCallOptions, defaultTimeout: number): Promise<unknown> {
  const lang = opts.lang ?? 'zh';
  const label = pick(lang, OP_LABEL[op]);
  if (!opts.apiKey?.trim()) {
    throw new DeepseekToolError('auth', pick(lang, {
      zh: `${label}失败：还没有填 DeepSeek API Key，请在设置里填写。`,
      en: `${label} failed: no DeepSeek API key yet; please add one in Settings.`,
    }));
  }
  const timeoutMs = opts.timeoutMs ?? defaultTimeout;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const fetcher = opts.fetcher ?? fetch;
  const headers = { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${opts.apiKey.trim()}` };
  const timedOut = () => new DeepseekToolError('timeout', pick(lang, {
    zh: `${label}失败：${Math.round(timeoutMs / 1000)} 秒内没有响应，请稍后再试。`,
    en: `${label} failed: no response within ${Math.round(timeoutMs / 1000)} seconds; please try again later.`,
  }));
  let res: Response;
  let text: string;
  try {
    res = await fetcher(`${DEEPSEEK_TOOLS_BASE_URL}/${op}`, { ...init, headers, signal });
    text = await res.text();
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    if (timeout.aborted) throw timedOut();
    throw new DeepseekToolError('network', pick(lang, {
      zh: `${label}失败：连不上 DeepSeek（${(e as Error).message}）。`,
      en: `${label} failed: could not reach DeepSeek (${(e as Error).message}).`,
    }));
  }
  const body = parseJson(text);
  if (!res.ok) throw deepseekHttpError(op, res.status, lang, errorDetail(body));
  if (body === undefined || typeof body !== 'object' || body === null) {
    throw new DeepseekToolError('bad_response', pick(lang, {
      zh: `${label}失败：返回的内容看不懂。`,
      en: `${label} failed: the response could not be understood.`,
    }), res.status);
  }
  // HTTP 200 里也可能带 error 对象
  const embedded = (body as { error?: unknown }).error;
  if (embedded) {
    const detail = errorDetail(body);
    const code = typeof embedded === 'object' ? Number((embedded as { code?: unknown; status?: unknown }).status ?? (embedded as { code?: unknown }).code) : NaN;
    if (Number.isFinite(code) && code >= 400) throw deepseekHttpError(op, code, lang, detail);
    throw new DeepseekToolError('other', pick(lang, {
      zh: `${label}失败${detailSuffix(detail, lang)}。`,
      en: `${label} failed${detailSuffix(detail, lang)}.`,
    }), res.status);
  }
  return body;
}

// ── 搜索 ──────────────────────────────────────────────────────────────────

export interface DeepseekSearchParams {
  /** 1–128 字符，支持 site: / lang: / after: / before: */
  query: string;
  /** 默认 10，1–50 */
  count?: number;
  needContent?: boolean;
}

export interface DeepseekSearchResult {
  /** 0–3，≥ 1.5 质量高 */
  rerankScore: number;
  title: string;
  url: string;
  snippet: string;
  summary: string;
  content: string;
  siteName: string;
  date: string;
  authority: string;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

export async function deepseekSearch(params: DeepseekSearchParams, opts: DeepseekCallOptions): Promise<DeepseekSearchResult[]> {
  const lang = opts.lang ?? 'zh';
  const query = params.query.trim();
  if (!query || query.length > DEEPSEEK_SEARCH_MAX_QUERY) {
    throw new DeepseekToolError('invalid_input', pick(lang, {
      zh: `搜索词要 1–${DEEPSEEK_SEARCH_MAX_QUERY} 个字符，现在是 ${query.length} 个。`,
      en: `The search query must be 1–${DEEPSEEK_SEARCH_MAX_QUERY} characters; it is ${query.length}.`,
    }));
  }
  const count = Math.min(DEEPSEEK_SEARCH_MAX_COUNT, Math.max(1, Math.floor(params.count ?? 10)));
  const body = await call('search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, count, need_content: Boolean(params.needContent) }),
  }, opts, DEEPSEEK_SEARCH_TIMEOUT_MS) as { results?: unknown };
  const rows = Array.isArray(body.results) ? body.results : [];
  return rows.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object').map(r => ({
    rerankScore: Number(r.rerank_score) || 0,
    title: str(r.title),
    url: str(r.url),
    snippet: str(r.snippet),
    summary: str(r.summary),
    content: str(r.content),
    siteName: str(r.site_name),
    date: str(r.date),
    authority: str(r.authority),
  }));
}

// ── 读网页 ────────────────────────────────────────────────────────────────

export interface DeepseekFetchResult {
  title: string;
  /** Markdown */
  content: string;
}

export async function deepseekFetch(url: string, opts: DeepseekCallOptions): Promise<DeepseekFetchResult> {
  const lang = opts.lang ?? 'zh';
  if (!url || url.length > DEEPSEEK_FETCH_MAX_URL) {
    throw new DeepseekToolError('invalid_input', pick(lang, {
      zh: `网址太长（DeepSeek 读网页最多 ${DEEPSEEK_FETCH_MAX_URL} 个字符）。`,
      en: `The URL is too long (DeepSeek's page reader takes up to ${DEEPSEEK_FETCH_MAX_URL} characters).`,
    }));
  }
  const body = await call('fetch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  }, opts, DEEPSEEK_FETCH_TIMEOUT_MS) as { title?: unknown; content?: unknown };
  return { title: str(body.title), content: str(body.content) };
}

// ── 识字 ──────────────────────────────────────────────────────────────────

export interface DeepseekOcrPage {
  /** 从 0 起 */
  index: number;
  text: string;
  /** stop = 识别完；length = 这一页没识别完（输出被截断） */
  finishReason: string;
}

export interface DeepseekOcrResult {
  pageCount: number;
  pages: DeepseekOcrPage[];
}

export interface DeepseekOcrFile {
  data: Uint8Array;
  name: string;
  /** 默认 application/pdf */
  mime?: string;
}

export async function deepseekOcr(
  file: DeepseekOcrFile,
  opts: DeepseekCallOptions & { purpose?: 'text_recognition' | 'rich_layout_recognition' },
): Promise<DeepseekOcrResult> {
  const lang = opts.lang ?? 'zh';
  if (file.data.byteLength > DEEPSEEK_OCR_MAX_BYTES) throw deepseekHttpError('ocr', 413, lang);
  const form = new FormData();
  form.append('file', new Blob([file.data], { type: file.mime ?? 'application/pdf' }), file.name);
  form.append('purpose', opts.purpose ?? 'text_recognition');
  const body = await call('ocr', { method: 'POST', body: form }, opts, DEEPSEEK_OCR_TIMEOUT_MS) as {
    page_count?: unknown;
    pages?: unknown;
  };
  const pages = (Array.isArray(body.pages) ? body.pages : [])
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
    .map((p, i) => ({
      index: Number.isFinite(Number(p.index)) ? Number(p.index) : i,
      text: str(p.text),
      finishReason: str(p.finish_reason) || 'stop',
    }));
  return { pageCount: Number(body.page_count) || pages.length, pages };
}

/**
 * 识字结果里的标记清掉：`<｜ref｜>…<｜/ref｜>`、`<｜det｜>…<｜/det｜>`、`<｜box｜>…` 这类特殊记号（全角、半角竖线都认）
 * 与 `[[x1, y1, x2, y2]]` 坐标。det / box 里面只有坐标，整段去掉；ref 里是英文版面类型（text、title…）的去掉，
 * 是正文的留下。
 */
export function cleanOcrText(text: string): string {
  const bar = '[｜|]';
  const tag = (name: string, close = false) => `<${bar}${close ? '/' : ''}${name}${bar}>`;
  return text
    .replace(new RegExp(`${tag('(det|box)')}[\\s\\S]*?${tag('\\1', true)}`, 'g'), '')
    .replace(new RegExp(`${tag('ref')}([a-z_]+)${tag('ref', true)}`, 'g'), '')
    .replace(new RegExp(`<${bar}/?[a-z_]+${bar}>`, 'gi'), '')
    .replace(/\[\[\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?){3}\s*\](?:\s*,\s*\[\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?){3}\s*\])*\]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
