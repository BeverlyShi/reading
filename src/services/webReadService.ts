/**
 * webReadService.ts — 网页内容读取服务（BEV-329）
 * 优先使用 Tavily extract（直连），失败降级客户端原生 HTTP 抓取。
 */

import { appFetch } from './httpClient';
import { getKeychainKey } from './apiKeyStore';

const MAX_CONTENT_LENGTH = 8000; // 截断上限

export interface ReadWebpageResult {
  content: string;
  title?: string;
  truncated: boolean;
}

/** 尝试使用 Tavily extract 读取网页（直连 https://api.tavily.com） */
async function readPageWithTavily(url: string): Promise<ReadWebpageResult | null> {
  try {
    const key = await getKeychainKey('tavily', 'tavily_api_key');
    if (!key) {
      console.warn('[webpage] 无 Tavily API key，跳过 extract');
      return null;
    }

    const apiUrl = 'https://api.tavily.com/extract';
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

/** 降级：客户端原生 HTTP 抓取并粗剥 HTML */
async function readPageWithFetch(url: string): Promise<ReadWebpageResult | null> {
  try {
    const res = await appFetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
    });

    if (!res.ok) {
      console.warn(`[webpage] native fetch failed: ${res.status}`);
      return null;
    }

    const html = await res.text();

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
    console.warn('[webpage] native fetch error:', err);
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
