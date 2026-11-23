// @vitest-environment node
/**
 * reading-mcp 的分发选路（packages/mcp/src/dispatch.ts）。
 *
 * 覆盖：edit_page 的速递 create（kind=速递）与读三件同一条路——app 开着转发给 app，app 不在时在本进程里
 * 执行（速递直接写进 wiki 目录）；edit_page 别的调用本地不执行；browse_topics 的 map 本地没有降级版；
 * 其余写工具只转发；get_app_context 没开回「没有现场」、开着转发；未知工具列出全部七件。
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

const DIGEST = { action: 'create', kind: '速递', body: '今天就一条[[feed:abcd1234]]。' };

describe('reading-mcp 分发', () => {
  it('edit_page 写速递：app 不在 → 本进程直接写速递，不转发', async () => {
    const p = ports(false);
    const result = await execute('edit_page', DIGEST, p) as { date: string };
    expect(p.callApp).not.toHaveBeenCalled();
    expect(p.deps.written).toHaveLength(1);
    expect(p.deps.written[0][0]).toBe(result.date);
    expect(p.deps.written[0][1]).toContain('[[feed:abcd1234-full]]');
  });

  it('edit_page 写速递：app 开着 → 转发给 app（落盘后订阅页立刻刷新）', async () => {
    const p = ports(true);
    expect(await execute('edit_page', DIGEST, p)).toEqual({ forwarded: true });
    expect(p.callApp).toHaveBeenCalledWith('edit_page', DIGEST);
    expect(p.deps.written).toHaveLength(0);
  });

  it('runLocally 的 edit_page 只服务速递：别的 kind 走到本地说「app 没开」', async () => {
    const { runLocally } = await import('../packages/mcp/src/dispatch');
    await expect(runLocally('edit_page', { action: 'create', kind: '概念页', body: 'x' }, localDeps()))
      .rejects.toThrow(/Reading app 未在运行，edit_page 用不了/);
  });

  it('读工具同理：app 不在本地跑；browse_topics 的 map 本地没有降级版', async () => {
    const p = ports(false);
    await expect(execute('check_feeds', { action: 'list' }, p)).resolves.toMatchObject({ total_feeds: 1 });
    await expect(execute('browse_topics', { action: 'map', title: 'x' }, p)).rejects.toThrow(/app/);
    expect(p.callApp).not.toHaveBeenCalled();
  });

  it('其余写工具（含 edit_page 速递以外的调用）不看 app 在不在，一律转发', async () => {
    const p = ports(false);
    await execute('edit_page', { action: 'edit' }, p);
    expect(p.callApp).toHaveBeenCalledWith('edit_page', { action: 'edit' });
    await execute('edit_page', { action: 'edit', kind: '速递', title: 'x' }, p);
    expect(p.callApp).toHaveBeenCalledWith('edit_page', { action: 'edit', kind: '速递', title: 'x' });
    expect(p.isAppRunning).not.toHaveBeenCalled();
  });

  it('transcribe_media 只在 app 里跑：不看 app 在不在，整件转发', async () => {
    const p = ports(false);
    await execute('transcribe_media', { book_id: 'b_pod001' }, p);
    expect(p.callApp).toHaveBeenCalledWith('transcribe_media', { book_id: 'b_pod001' });
    expect(p.isAppRunning).not.toHaveBeenCalled();
  });

  it('get_app_context：app 没开 → 本进程回 app_running: false 与一句「要问清楚」，不转发', async () => {
    const p = ports(false);
    const result = await execute('get_app_context', {}, p) as Record<string, unknown>;
    expect(p.callApp).not.toHaveBeenCalled();
    expect(result.app_running).toBe(false);
    expect(Number.isNaN(Date.parse(result.captured_at as string))).toBe(false);
    expect(result.note).toMatch(/app 没开/);
    expect(Object.keys(result).sort()).toEqual(['app_running', 'captured_at', 'note']);
  });

  it('get_app_context：app 开着 → 转发给 app（现场在界面里）', async () => {
    const p = ports(true);
    expect(await execute('get_app_context', {}, p)).toEqual({ forwarded: true });
    expect(p.callApp).toHaveBeenCalledWith('get_app_context', {});
  });

  it('未知工具列出全部六件', async () => {
    await expect(execute('nope', {}, ports(false))).rejects.toThrow(/check_feeds \/ manage_feeds \/ browse_topics/);
    await expect(execute('nope', {}, ports(false))).rejects.toThrow(/get_app_context/);
    await expect(execute('nope', {}, ports(false))).rejects.not.toThrow(/write_feed_digest|get_relation_map/);
  });
});

describe('内置助手独有的两件：换成对外工具的同一份实现再选路', () => {
  it('import_file → manage_files import 转发给 app；check_maps → browse_topics map（app 开着转发）', async () => {
    const p = ports(true);
    await execute('import_file', { items: ['https://a.test'], to: '主题' }, p);
    expect(p.callApp).toHaveBeenCalledWith('manage_files', { items: ['https://a.test'], to: '主题', action: 'import' });
    await execute('check_maps', { title: 'A', hops: 2 }, p);
    expect(p.callApp).toHaveBeenCalledWith('browse_topics', { title: 'A', hops: 2, action: 'map' });
  });
});
