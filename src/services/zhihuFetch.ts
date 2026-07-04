/**
 * 知乎回答抓取（BEV-201）。
 *
 * 知乎对无 Cookie 的纯 HTTP 请求一律返回 403 + zse-ck JS 挑战页，`appFetch` 无法拿到正文。
 * 这里调用 Rust 的 `zhihu_fetch_run` 开一个隐藏 WebView 加载回答页，让知乎自己的 JS 过
 * zse-ck 风控 + 渲染，页内脚本再把正文经 `zhihu-fetch-progress` 事件回传。本模块把这套
 * 事件流封装成一个 Promise：拿到正文即 resolve，超时/登录墙/风控则以带错误码的异常 reject。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import DOMPurify from 'dompurify';
import { isTauri } from './env';

export interface ZhihuAnswer {
  title: string;
  author: string;
  voteup?: number;
  contentHtml: string;
  language: string;
}

/** 页内脚本回传的单条状态。content 阶段（且来自事件通道）才带 contentHtml。 */
interface ProgressEntry {
  stage: 'init' | 'waiting' | 'content' | 'timeout';
  title?: string;
  author?: string;
  voteup?: number;
  contentHtml?: string;
  wall?: 'zse-ck-challenge' | 'risk-wall' | 'login-wall' | null;
}

/** 整体兜底超时：页内轮询 ~30s，留足余量到 45s。 */
const OVERALL_TIMEOUT_MS = 45_000;

/** zhihu.com/question/{qid}/answer/{aid}（含 www / 移动端 zhuanlan 域名外的回答页）。 */
export function isZhihuAnswerUrl(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return /(^|\.)zhihu\.com$/.test(u.hostname) && /\/answer\/\d+/.test(u.pathname);
  } catch {
    return false;
  }
}

/** 把页内 wall 提示映射成对上层有意义的错误码（ImportModal 据此给针对性文案）。 */
function wallToError(wall: ProgressEntry['wall']): Error {
  switch (wall) {
    case 'login-wall':
      return new Error('ZHIHU_LOGIN_REQUIRED');
    case 'risk-wall':
      return new Error('ZHIHU_RISK_WALL');
    case 'zse-ck-challenge':
      return new Error('ZHIHU_CHALLENGE_FAILED');
    default:
      return new Error('ZHIHU_TIMEOUT');
  }
}

export async function fetchZhihuAnswer(url: string): Promise<ZhihuAnswer> {
  if (!isTauri()) throw new Error('ZHIHU_TAURI_ONLY');

  return new Promise<ZhihuAnswer>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (unlisten) unlisten();
      invoke('zhihu_fetch_close').catch(() => {});
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    listen<string>('zhihu-fetch-progress', e => {
      let entry: ProgressEntry;
      try {
        entry = JSON.parse(decodeURIComponent(e.payload)) as ProgressEntry;
      } catch {
        return;
      }
      // content 经事件与标题双通道送达；标题通道剥掉了正文，只认带 contentHtml 的那条
      if (entry.stage === 'content' && entry.contentHtml) {
        // 消毒 HTML（防 XSS / 恶意内容，使用 ArticleReader 的同款配置）
        const sanitized = DOMPurify.sanitize(entry.contentHtml, {
          ALLOWED_TAGS: [
            'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
            'p', 'br', 'hr',
            'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
            'ul', 'ol', 'li',
            'blockquote', 'pre', 'code',
            'figure', 'figcaption', 'img',
            'a', 'abbr', 'cite', 'time',
            'table', 'thead', 'tbody', 'tr', 'th', 'td',
            'div', 'span', 'section', 'article', 'aside',
          ],
          ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'id', 'target', 'rel', 'width', 'height', 'loading', 'referrerpolicy'],
          FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'button', 'select', 'textarea'],
        });
        finish(() =>
          resolve({
            title: entry.title ?? '',
            author: entry.author ?? '',
            voteup: entry.voteup,
            contentHtml: sanitized as string,
            language: 'zh',
          }),
        );
      } else if (entry.stage === 'timeout') {
        finish(() => reject(wallToError(entry.wall)));
      }
    })
      .then(fn => {
        if (settled) {
          fn(); // 已在监听就绪前结束，立即注销
          return;
        }
        unlisten = fn;
      })
      .catch(() => finish(() => reject(new Error('ZHIHU_LISTEN_FAILED'))));

    timer = setTimeout(() => finish(() => reject(new Error('ZHIHU_TIMEOUT'))), OVERALL_TIMEOUT_MS);

    invoke('zhihu_fetch_run', { answerUrl: url.trim(), visible: false }).catch(err =>
      finish(() => reject(new Error(`ZHIHU_LAUNCH_FAILED: ${err}`))),
    );
  });
}
