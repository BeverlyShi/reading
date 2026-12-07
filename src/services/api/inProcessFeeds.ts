/**
 * 没有知识库服务进程时（测试、浏览器预览）的 feeds.* / digests.*：跑 core 的同一份实现（core/service/feeds.ts），
 * 连接用界面的数据库连接，不起定时拉取（feeds.refreshDue 照样能跑一轮）。按需加载：抓取与解析不进首包。
 * 速递文件：wiki 根取界面当前打开的那个，文件经 wikiService。
 */
import type { ChangeBus, PartialHandlers } from '@reading/core/api';
import type { SqlExecutor } from '@reading/core/db';
import type { FeedRepoDeps } from '@reading/core/feeds/repo';
import { createFeedService, type DigestStore } from '@reading/core/service/feeds';
import { DIGEST_DIR, digestRel, isDigestDate, parseDigestFile, type McpDigestEntry } from '@reading/core/tools';
import '@/services/feed/coreFeeds';
import { sanitizeArticleHtml } from '@/services/htmlSanitize';
import { McpToolError } from '@reading/core/tools';

/** wiki 根：速递落在它下面，没设根就读写不了 */
async function wikiRoot(): Promise<string> {
  const root = (await import('@/stores/wikiStore')).useWikiStore.getState().root;
  // i18n-exception: 返回给 Claude 的 MCP 结果
  if (!root) throw new McpToolError('还没有设置知识库目录，请用户先在 app 里选一个 wiki 根目录。');
  return root;
}

export function createInProcessFeedHandlers(db: SqlExecutor, batch: FeedRepoDeps['batch'], bus: ChangeBus): PartialHandlers {
  return createFeedService({
    db,
    batch,
    sanitizeHtml: sanitizeArticleHtml,
    bus,
    digests: inProcessDigestStore(),
  }).handlers;
}

/** 进程内的速递文件读写（没有服务进程时） */
export function inProcessDigestStore(): DigestStore {
  const wiki = () => import('@/services/wiki/wikiService');
  return {
    async list(): Promise<McpDigestEntry[]> {
      const root = await wikiRoot();
      const w = await wiki();
      const dates = (await w.listTree(root))
        .map(entry => new RegExp(`^${DIGEST_DIR}/(\\d{4}-\\d{2}-\\d{2})\\.md$`).exec(entry.relPath)?.[1])
        .filter((date): date is string => !!date && isDigestDate(date))
        .sort();
      const entries: McpDigestEntry[] = [];
      for (const date of dates) entries.push({ date, meta: parseDigestFile(await w.readFile(root, digestRel(date)), date).meta });
      return entries;
    },
    async read(date) {
      const root = await wikiRoot();
      const w = await wiki();
      const rel = digestRel(date);
      try {
        return await w.readFile(root, rel);
      } catch (e) {
        const tree = await w.listTree(root).catch(() => null);
        if (!tree || tree.some(entry => entry.relPath === rel)) throw e;
        return null;
      }
    },
    async write(date, text) {
      const root = await wikiRoot();
      const w = await wiki();
      await w.ensureDir(root, DIGEST_DIR);
      await w.writeFile(root, digestRel(date), text);
    },
  };
}
