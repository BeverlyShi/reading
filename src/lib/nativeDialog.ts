/**
 * nativeDialog — 原生确认框的跨环境封装（问题导向知识库 · 批 0a 修）
 *
 * Tauri 的 WKWebView 不支持 window.confirm（永远返回假），离开确认会把用户卡在页面里。
 * 桌面版走 plugin-dialog 的原生确认框，浏览器预览 / vitest 回退 window.confirm。
 */

import { isTauri } from '@/services/env';
import i18n from '@/i18n';

/** 二次确认：确定返回 true，取消返回 false。 */
export async function confirmDialog(message: string): Promise<boolean> {
  if (!isTauri()) return window.confirm(message);
  const { confirmDialog: confirm } = await import('@/platform');
  return confirm(message, { okLabel: i18n.t('app:common.ok'), cancelLabel: i18n.t('app:common.cancel') });
}
