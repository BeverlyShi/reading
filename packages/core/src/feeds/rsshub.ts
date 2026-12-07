/**
 * feed/rsshub.ts — `rsshub://` 订阅地址的存与解。
 *
 * Folo 一类阅读器把 RSSHub 路由写成 `rsshub://twitter/user/xxx`，导出的 OPML 里也是这种
 * 地址。库里**存原始 rsshub:// 地址**（它才是规范形式，换实例不用动数据），只在真正发请求
 * 那一刻临时映射成 `https://<实例>/<路由>`。
 *
 * 实例地址是单机偏好，落 localStorage——settings 表没有通用 kv，而这只是一个地址串，
 * 丢了退回公共实例即可（与 OnboardingKeyDialog 的「简单状态走 localStorage」同一口径）。
 */

/** 官方公共实例；限流较严，重度使用建议自建。 */
export const DEFAULT_RSSHUB_INSTANCE = 'https://rsshub.app';

const STORAGE_KEY = 'inbox.rsshubInstance';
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
  return `${normalizeInstance(instance ?? getRssHubInstance())}/${route}`;
}

export function getRssHubInstance(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || DEFAULT_RSSHUB_INSTANCE;
  } catch {
    // 无痕模式/禁用存储时读不到，用默认实例照样能拉
    return DEFAULT_RSSHUB_INSTANCE;
  }
}

/** 写入并返回规范化后的值——UI 拿它回填输入框，用户就能看见自己那串被收拾成了什么样。 */
export function setRssHubInstance(value: string): string {
  const normalized = normalizeInstance(value);
  try {
    localStorage.setItem(STORAGE_KEY, normalized);
  } catch {
    /* 存不下就只在本次会话内生效，不值得为它报错 */
  }
  return normalized;
}
