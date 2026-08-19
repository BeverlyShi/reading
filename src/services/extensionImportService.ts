/**
 * extensionImportService.ts — 浏览器插件导入的前端接收端（插件导入批次 1）
 *
 * Rust 侧 extension_server 只做「收 + 校验 token + 转发」，入库全部落在这里，走的是
 * 既有文章导入链路（bookStore.importBooks → bookService.importBook → ArticleParser），
 * 消毒、title 净化、AI 归类、语义索引因此自动衔接，本文件不新增任何旁路。
 *
 * 同 URL 重复导入按产品口径「更新已有条目，不新建」：查 books.source_url 命中即整篇
 * 替换正文与标题，并清掉旧索引重跑（见 indexingService.resetBookIndex）。
 */

import { listen } from '@tauri-apps/api/event';
import { isTauri } from './env';
import { findBookBySourceUrl, updateArticleContent } from './bookService';
import { sanitizeArticleHtml } from './htmlSanitize';
import { ensureBookIndexed, resetBookIndex } from './indexingService';
import { localizeArticleImages } from './articleImageService';
import { clampTitle } from '@/utils/titleUtils';
import { useBookStore } from '@/stores/bookStore';
import type { ExtensionPayload } from './parsers/base';

/** 本次导入的落点：新建一本 / 更新已有 / payload 不合法被忽略 */
export type ExtensionImportOutcome = 'created' | 'updated' | 'ignored';

// 模块级防重：App 挂载/热更新可能多跑一次 init，监听只该注册一次
let listenerStarted = false;

/** 注册插件导入事件监听（App 启动处调一次） */
export function initExtensionImportListener(): void {
  if (listenerStarted || !isTauri()) return;
  listenerStarted = true;
  void listen<unknown>('extension-import', event => {
    void handleExtensionImport(event.payload).catch(err =>
      console.error('[extensionImport] 入库失败:', err),
    );
  }).catch(err => {
    listenerStarted = false;
    console.warn('[extensionImport] 监听注册失败:', err);
  });
}

/** payload 形状校验：url / html 必须是非空字符串，其余字段缺失可兜底 */
function normalizePayload(raw: unknown): ExtensionPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const url = typeof p.url === 'string' ? p.url.trim() : '';
  const html = typeof p.html === 'string' ? p.html : '';
  if (!url || !html.trim()) return null;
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
    console.warn('[extensionImport] payload 不合法（缺 url 或 html），已忽略:', raw);
    return 'ignored';
  }

  const existing = await findBookBySourceUrl(payload.url);

  if (!existing) {
    // 新建：整条链路由 importBooks 负责（落库 → 归类动效 → 索引触发），此处不旁路
    const [result] = await useBookStore.getState().importBooks([
      { type: 'extension', path: payload.url, extensionPayload: payload },
    ]);
    if (result?.error) {
      console.error('[extensionImport] 导入失败:', result.error, result.errorMessage);
      return 'ignored';
    }
    console.log(`[extensionImport] 已新建《${result?.book?.title ?? payload.title}》`);
    // 图片本地化 fire-and-forget：失败不影响导入，打开阅读器时还会补跑
    if (result?.book?.id) void localizeArticleImages(result.book.id, payload.url);
    return 'created';
  }

  // 命中同 URL：整篇替换正文 + 标题，旧索引作废重跑
  const title = clampTitle(payload.title || existing.title);
  const html = sanitizeArticleHtml(payload.html);
  await updateArticleContent(existing.id, title, html);
  useBookStore.getState().patchBook(existing.id, { title });
  await resetBookIndex(existing.id);
  void ensureBookIndexed({ ...existing, title }).catch(err =>
    console.warn('[extensionImport] 重复导入后重索引异常:', err),
  );
  void localizeArticleImages(existing.id, payload.url);
  console.log(`[extensionImport] 已更新《${title}》（同 URL 重存）`);
  return 'updated';
}
