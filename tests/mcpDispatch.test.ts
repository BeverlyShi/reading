/**
 * reading-mcp 的分发选路（packages/mcp/src/dispatch.ts）。
 *
 * 覆盖：write_feed_digest 与读三件同一条路——app 开着转发给 app，app 不在时在本进程里执行
 * （速递直接写进 wiki 目录）；get_relation_map 本地没有降级版；其余写工具只转发；未知工具列出全部七件。
 */

import { describe, it, expect, vi } from 'vitest';

import { execute, type DispatchPorts } from '../packages/mcp/src/dispatch';
import type { McpToolDeps } from '@reading/core/tools';

/** 一套最小的本地依赖：窗口里一条条目，wiki 写入记下来 */
function localDeps(): McpToolDeps & { written: Array<[string, string]> } {
  const latest = Date.now() - 60_000;
  const item = {
    id: 'abcd1234-full', feedId: 'f1', title: '一条', fetchedAt: latest, status: 'unseen' as const,
  };
  const written: Array<[string, string]> = [];
  return {
    written,
    uiLanguage: async () => 'zh',
    listBooks: async () => [],
    listTopics: async () => [],
    listIndexStatus: async () => [],
    getBookRawText: async () => '',
    findChunk: async () => null,
    listChapterChunks: async () => [],
    searchBooks: async () => [],
    findBookBySourceUrl: async () => null,
    listFeeds: async () => [{ id: 'f1', title: '源', url: 'https://x.test/feed' }],
    listFeedItems: async () => [],
    countFeedUpdates: async () => [],
    findFeedItemsByIdPrefix: async prefix => (item.id.startsWith(prefix) ? [item] : []),
    countFeedItems: async () => ({ total: 0, saved: 0 }),
    setFeedItemStatus: async () => {},
    updateFeedItemContent: async () => {},
    listFeedFolders: async () => [],
    listFeedItemsFetchedBetween: async () => [item],
    latestFeedItemFetchedAt: async () => latest,
    listDigests: async () => [],
    readDigest: async () => null,
    writeDigest: async (date, text) => { written.push([date, text]); },
    readTopicIntro: async () => null,
    listResearchTopics: async () => [],
    listTopicSummaries: async () => [],
  };
}

function ports(appRunning: boolean, deps = localDeps()): DispatchPorts & { deps: ReturnType<typeof localDeps> } {
  return {
    deps,
    isAppRunning: vi.fn().mockResolvedValue(appRunning),
    callApp: vi.fn().mockResolvedValue({ forwarded: true }),
  };
}

const DIGEST = { markdown: '今天就一条[[feed:abcd1234]]。' };

describe('reading-mcp 分发', () => {
  it('write_feed_digest：app 不在 → 本进程直接写速递，不转发', async () => {
    const p = ports(false);
    const result = await execute('write_feed_digest', DIGEST, p) as { date: string };
    expect(p.callApp).not.toHaveBeenCalled();
    expect(p.deps.written).toHaveLength(1);
    expect(p.deps.written[0][0]).toBe(result.date);
    expect(p.deps.written[0][1]).toContain('[[feed:abcd1234-full]]');
  });

  it('write_feed_digest：app 开着 → 转发给 app（落盘后订阅页立刻刷新）', async () => {
    const p = ports(true);
    expect(await execute('write_feed_digest', DIGEST, p)).toEqual({ forwarded: true });
    expect(p.callApp).toHaveBeenCalledWith('write_feed_digest', DIGEST);
    expect(p.deps.written).toHaveLength(0);
  });

  it('读工具同理：app 不在本地跑；get_relation_map 本地没有降级版', async () => {
    const p = ports(false);
    await expect(execute('check_feeds', {}, p)).resolves.toMatchObject({ total_feeds: 1 });
    await expect(execute('get_relation_map', {}, p)).rejects.toThrow(/app/);
    expect(p.callApp).not.toHaveBeenCalled();
  });

  it('其余写工具不看 app 在不在，一律转发', async () => {
    const p = ports(false);
    await execute('edit_page', { action: 'edit' }, p);
    expect(p.callApp).toHaveBeenCalledWith('edit_page', { action: 'edit' });
    expect(p.isAppRunning).not.toHaveBeenCalled();
  });

  it('未知工具列出全部七件', async () => {
    await expect(execute('nope', {}, ports(false))).rejects.toThrow(/write_feed_digest/);
  });
});
