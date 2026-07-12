/**
 * webReadService.ts — 网页内容读取服务（BEV-329）
 * 优先使用 Tavily extract，失败降级 /v1/fetch。
 */

import { appFetch } from './httpClient';
import { getSiliconflowKey } from './embeddingService';

const MAX_CONTENT_LENGTH = 8000; // 截断上限

export interface ReadWebpageResult {
  content: string;
  title?: string;
  truncated: boolean;
}

/** 尝试使用 Tavily extract 读取网页 */
async function readPageWithTavily(url: string): Promise<ReadWebpageResult | null> {
  try {
    const key = await getSiliconflowKey();
    if (!key) {
      console.warn('[webpage] 无代理 token，跳过 Tavily extract');
      return null;
    }

    const apiUrl = `${import.meta.env.VITE_EMBEDDING_PROXY_URL}/v1/tavily/extract`;
    const res = await appFetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ urls: [url] }),
    });

    if (!res.ok) {
      console.warn(`[webpage] Tavily extract failed: ${res.status}`);
      return null;
    }

    const data = await res.json() as any;
    const extracted = data.results?.[0];
    if (!extracted) return null;

    let content = extracted.raw_content || '';
    let truncated = false;

    if (content.length > MAX_CONTENT_LENGTH) {
      content = content.substring(0, MAX_CONTENT_LENGTH);
      truncated = true;
    }

    return {
      content,
      title: extracted.title,
      truncated,
    };
  } catch (err) {
    console.warn('[webpage] Tavily extract error:', err);
    return null;
  }
}

/** 降级：使用通用 /v1/fetch 抓取并粗剥 HTML */
async function readPageWithFetch(url: string): Promise<ReadWebpageResult | null> {
  try {
    const key = await getSiliconflowKey();
    if (!key) {
      console.warn('[webpage] 无代理 token，跳过通用 fetch');
      return null;
    }

    const apiUrl = `${import.meta.env.VITE_EMBEDDING_PROXY_URL}/v1/fetch`;
    const res = await appFetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url }),
    });

    if (!res.ok) {
      console.warn(`[webpage] fetch failed: ${res.status}`);
      return null;
    }

    const data = await res.json() as any;
    let html = data.content || '';

    // 粗剥 HTML 标签
    let content = html
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();

    let truncated = false;
    if (content.length > MAX_CONTENT_LENGTH) {
      content = content.substring(0, MAX_CONTENT_LENGTH);
      truncated = true;
    }

    return {
      content,
      truncated,
    };
  } catch (err) {
    console.warn('[webpage] fetch error:', err);
    return null;
  }
}

/**
 * 读取网页内容。
 * 优先 Tavily extract，失败降级通用 fetch。
 * @param url 网页 URL
 * @returns 内容对象或 null（全失败）
 */
export async function readWebpage(url: string): Promise<ReadWebpageResult | null> {
  if (!url.trim()) return null;

  // 尝试 Tavily extract
  const tavilyResult = await readPageWithTavily(url);
  if (tavilyResult) return tavilyResult;

  // 降级 /v1/fetch
  const fetchResult = await readPageWithFetch(url);
  return fetchResult;
}
