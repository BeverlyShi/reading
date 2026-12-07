/**
 * feed/rsshub.ts — `rsshub://` 订阅地址的存与解。
 *
 * Folo 一类阅读器把 RSSHub 路由写成 `rsshub://twitter/user/xxx`，导出的 OPML 里也是这种
 * 地址。库里**存原始 rsshub:// 地址**（它才是规范形式，换实例不用动数据），只在真正发请求
 * 那一刻临时映射成 `https://<实例>/<路由>`。
 *
 * 实例地址存在设置 rsshub_instance（定时拉取在知识库服务里跑，服务要读）；宿主经 configureFeeds 给出当前值，
 * 见 config.ts。界面那边的读写与一次性搬迁见 src/services/feed/rsshub.ts。
 */
import { currentRssHubInstance } from './config.js';

/** 官方公共实例；限流较严，重度使用建议自建。 */
export const DEFAULT_RSSHUB_INSTANCE = 'https://rsshub.app';

const SCHEME = 'rsshub://';

export function isRssHubUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith(SCHEME);
}

/** 用户手打的实例地址收拾干净：去空白、补 https://、削掉末尾斜杠；空串退回默认。 */
export function normalizeInstance(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return DEFAULT_RSSHUB_INSTANCE;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

/** rsshub:// 换成实例地址；不是 rsshub 地址就原样还回去（调用方可以无脑套一层）。 */
export function resolveFeedUrl(url: string, instance?: string): string {
  if (!isRssHubUrl(url)) return url;
  const route = url.trim().slice(SCHEME.length).replace(/^\/+/, '');
  return `${normalizeInstance(instance ?? currentRssHubInstance())}/${route}`;
}
