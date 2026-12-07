/**
 * 订阅留在界面的两个查询（架构 v2 任务 B2 起，其余 feeds.* / digests.* 由知识库服务实现，见 core/service/feeds.ts；
 * 没有服务进程时的进程内实现见 inProcessFeeds.ts）。
 *
 * 两个查询（不碰数据，只是抓取 / 静态数据）：feeds.directory（内置目录，跟着界面语言出）、
 *   feeds.fetchFullContent（现抓全文走界面的正文解析器，要 DOM）。有服务时也在这里跑（见 index.ts 的 UI_FEED_OPS）。
 */
import type { PartialHandlers } from '@reading/core/api';

/** 有服务时也留在界面跑的订阅操作 */
export const UI_FEED_OPS: ReadonlySet<string> = new Set(['feeds.directory', 'feeds.fetchFullContent']);

export function createUiFeedHandlers(): PartialHandlers {
  return {
    'feeds.directory': async () => {
      const { loadFeedDirectory } = await import('@/services/feed/directory');
      return loadFeedDirectory().categories.flatMap(category =>
        category.feeds.map(feed => ({ category: category.title, title: feed.title, url: feed.url, desc: feed.desc })));
    },
    'feeds.fetchFullContent': async ({ url }) => (await import('@/services/feed/fetchFullContent')).fetchFullContent(url),
  };
}
