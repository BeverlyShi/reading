/**
 * extensionImportService.ts — 浏览器插件导入的前端接收端（插件导入批次 1）
 *
 * Rust 侧 extension_server 只做「收 + 校验 token + 转发」，入库全部落在这里，走的是
 * 既有文章导入链路（bookStore.importBooks → bookService.importBook → ArticleParser），
 * 消毒与 title 净化因此自动衔接，本文件不新增任何旁路。
 *
 * 同 URL 重复导入按产品口径「更新已有条目，不新建」：查 books.source_url 命中即整篇
 * 替换正文与标题。YouTube 视频是音视频资料（按视频认、正文是纯文本简介）：重存只更新标题与简介，
 * 简介转纯文本、送来的为空就不动，不把 HTML 写进去，也不跑图片本地化。
 */

import { listen } from '@/platform';
import { isDesktop } from './env';
import { findBookBySourceUrl, updateArticleContent, updateBookMeta } from './bookService';
import { sanitizeArticleHtml } from './htmlSanitize';
import { localizeArticleImages } from './articleImageService';
import { clampTitle } from '@/utils/titleUtils';
import { useBookStore } from '@/stores/bookStore';
import type { ExtensionPayload } from './parsers/base';
import { isYouTubeUrl } from './youtube';
import { htmlToPlainText } from './podcast/util';

/** 本次导入的落点：新建一本 / 更新已有 / payload 不合法被忽略 */
export type ExtensionImportOutcome = 'created' | 'updated' | 'ignored';

// 模块级防重：App 挂载/热更新可能多跑一次 init，监听只该注册一次
let listenerStarted = false;

/** 注册插件导入事件监听（App 启动处调一次） */
export function initExtensionImportListener(): void {
  if (listenerStarted || !isDesktop()) return;
  listenerStarted = true;
  void listen<unknown>('extension-import', event => {
    void handleExtensionImport(event.payload).catch(err =>
      console.error('[extensionImport] failed to save:', err),
    );
  }).catch(err => {
    listenerStarted = false;
    console.warn('[extensionImport] failed to register listener:', err);
  });
}

/** payload 形状校验：普通文章的 url / html 必须非空；有效 YouTube 可没有描述。 */
function normalizePayload(raw: unknown): ExtensionPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const url = typeof p.url === 'string' ? p.url.trim() : '';
  const html = typeof p.html === 'string' ? p.html : '';
  if (!url || (!html.trim() && !isYouTubeUrl(url))) return null;
  return {
    url,
    title: typeof p.title === 'string' ? p.title : '',
    html,
    siteName: typeof p.siteName === 'string' ? p.siteName : undefined,
    capturedAt: typeof p.capturedAt === 'number' ? p.capturedAt : undefined,
  };
}

export async function handleExtensionImport(raw: unknown): Promise<ExtensionImportOutcome> {
  const payload = normalizePayload(raw);
  if (!payload) {
    console.warn('[extensionImport] invalid payload (missing url, or missing html for a regular page), ignored:', raw);
    return 'ignored';
  }

  const existing = await findBookBySourceUrl(payload.url);

  if (!existing) {
    // 新建：整条链路由 importBooks 负责（落库 → 进「未归类」），此处不旁路
    const [result] = await useBookStore.getState().importBooks([
      { type: 'extension', path: payload.url, extensionPayload: payload },
    ]);
    if (result?.error) {
      console.error('[extensionImport] import failed:', result.error, result.errorMessage);
      return 'ignored';
    }
    console.log(`[extensionImport] created "${result?.book?.title ?? payload.title}"`);
    // 图片本地化 fire-and-forget：失败不影响导入，打开阅读器时还会补跑（YouTube 简介是纯文本，没有图片）
    if (result?.book?.id && !isYouTubeUrl(payload.url)) void localizeArticleImages(result.book.id, payload.url);
    return 'created';
  }

  if (isYouTubeUrl(payload.url)) {
    const title = clampTitle(payload.title || existing.title);
    const description = payload.html.trim() ? htmlToPlainText(payload.html) : '';
    if (description) await updateArticleContent(existing.id, title, description);
    else await updateBookMeta(existing.id, { title });
    useBookStore.getState().patchBook(existing.id, { title });
    console.log(`[extensionImport] updated "${title}" (re-saved same YouTube video)`);
    return 'updated';
  }

  // 命中同 URL：整篇替换正文 + 标题。索引不动——写侧触发已断，旧索引留着变陈旧也不删数据
  const title = clampTitle(payload.title || existing.title);
  const html = sanitizeArticleHtml(payload.html);
  await updateArticleContent(existing.id, title, html);
  useBookStore.getState().patchBook(existing.id, { title });
  void localizeArticleImages(existing.id, payload.url);
  console.log(`[extensionImport] updated "${title}" (re-saved same URL)`);
  return 'updated';
}
