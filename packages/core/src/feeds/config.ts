/**
 * feeds/config.ts — 订阅抓取在哪个宿主里跑，就由那个宿主配一次：发请求用什么 fetch、RSSHub 实例是哪个。
 *
 * - 知识库服务（定时拉取、关注、速递拉新都在这里）：用 Node 自带的 fetch（主进程原来转发界面请求用的也是它，
 *   代理口径一致），RSSHub 实例读设置 rsshub_instance。
 * - 界面（添加订阅面板的预览）：用平台层的 appFetch（Electron 里经主进程发，绕开跨域、能设 UA），实例读本机偏好。
 * 没配时退回全局 fetch 与公共实例（测试、无头脚本）。
 */
import { DEFAULT_RSSHUB_INSTANCE } from './rsshub.js';

export type FetchImpl = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface FeedHostConfig {
  fetch: FetchImpl;
  rssHubInstance: () => string;
}

const config: FeedHostConfig = {
  fetch: (input, init) => fetch(input, init),
  rssHubInstance: () => DEFAULT_RSSHUB_INSTANCE,
};

export function configureFeeds(next: Partial<FeedHostConfig>): void {
  if (next.fetch) config.fetch = next.fetch;
  if (next.rssHubInstance) config.rssHubInstance = next.rssHubInstance;
}

/** 当前宿主的 fetch（各模块的 fetchImpl 缺省值；调用时现取，配置晚于 import 也生效） */
export const feedFetch: FetchImpl = (input, init) => config.fetch(input, init);

export function currentRssHubInstance(): string {
  return config.rssHubInstance();
}
