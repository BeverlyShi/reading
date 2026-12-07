/**
 * 订阅类工具走契约（任务 13；架构 v2 任务 B2 起 handler 在 core/service/feeds.ts，服务与进程内同一份）
 *
 * 覆盖：
 *   - feeds.* / digests.* 的 handler：写入落仓储 / 速递文件，并在同一批里发对应实体的变更
 *     （origin 与 requestId 回填）；查询不发变更；byFetchedAt 走速递窗口那句；refreshDue 限时跑调度器的一轮。
 *   - 经 feeds.* 命令（工具在服务里执行时调的同一组）关注 / 取关 / 标记已看 / 删分类后，订阅页的 inboxStore 跟着变更即时重读；
 *     取关的源从订阅源筛选里拿掉，正看着被删的分类就退回「全部」。
 *   - 速递写入发 digest 变更，取代 reading:digest-written 窗口事件。
 * 仓储（createFeedRepo）、界面的 feedRepo 壳、wikiService、followFeed 全部桩掉，不碰库与网络。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeMessage } from '@reading/core/api';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';

const db = vi.hoisted(() => ({
  feeds: [] as unknown[],
  folders: [] as unknown[],
  items: [] as unknown[],
}));

const repo = vi.hoisted(() => ({
  listFeeds: vi.fn(async () => db.feeds),
  listFolders: vi.fn(async () => db.folders),
  listItems: vi.fn(async () => db.items),
  searchItems: vi.fn(async () => db.items),
  listItemsFetchedBetween: vi.fn(async () => []),
  findItemsByIdPrefix: vi.fn(async (prefix: string) => (db.items as Array<{ id: string }>).filter(i => i.id.startsWith(prefix))),
  countUnseenSince: vi.fn(async () => (db.items as Array<{ status: string }>).filter(i => i.status === 'unseen').length),
  countItemsByFeed: vi.fn(async () => ({ total: 3, saved: 0 })),
  deleteFeed: vi.fn(async (id: string) => {
    db.feeds = (db.feeds as Array<{ id: string }>).filter(f => f.id !== id);
    db.items = (db.items as Array<{ feedId: string }>).filter(i => i.feedId !== id);
  }),
  setItemsStatus: vi.fn(async (ids: string[], status: string) => {
    db.items = (db.items as Array<{ id: string }>).map(i => (ids.includes(i.id) ? { ...i, status } : i));
  }),
  updateItemContent: vi.fn(async () => undefined),
  setFeedsEnabled: vi.fn(async () => undefined),
  setFeedsFolder: vi.fn(async () => undefined),
  updateFeed: vi.fn(async () => undefined),
  insertFolder: vi.fn(async (name: string) => ({ id: 'new', name, sortOrder: 5, createdAt: 0 })),
  renameFolder: vi.fn(async () => undefined),
  deleteFolder: vi.fn(async (id: string) => {
    db.folders = (db.folders as Array<{ id: string }>).filter(f => f.id !== id);
    db.feeds = (db.feeds as Array<{ folderId: string | null }>).map(f => (f.folderId === id ? { ...f, folderId: null } : f));
  }),
  listDueFeeds: vi.fn(async (): Promise<unknown[]> => []),
  archiveOlderThan: vi.fn(async () => 0),
  // 界面 feedRepo 壳多出来的几样
  ownFeedWritesInFlight: () => 0,
  refreshFeeds: vi.fn(async () => undefined),
  refreshDueFeeds: vi.fn(async () => undefined),
}));
// 服务（这里是进程内）那份仓储与界面的壳都指向同一个桩
vi.mock('@reading/core/feeds/repo', () => ({ createFeedRepo: () => repo }));
vi.mock('@/services/feed/feedRepo', () => repo);

const follow = vi.hoisted(() => ({ followFeed: vi.fn() }));
vi.mock('@reading/core/feeds/followFeed', () => follow);

const wiki = vi.hoisted(() => ({
  files: new Map<string, string>(),
  ensureDir: vi.fn(async () => undefined),
  writeFile: vi.fn(async (_root: string, rel: string, text: string) => { wiki.files.set(rel, text); }),
  readFile: vi.fn(async (_root: string, rel: string) => {
    const text = wiki.files.get(rel);
    if (text === undefined) throw new Error(`ENOENT ${rel}`);
    return text;
  }),
  listTree: vi.fn(async () => [...wiki.files.keys()].map(relPath => ({ relPath }))),
}));
vi.mock('@/services/wiki/wikiService', () => wiki);

import { ChangeBus, createInProcessApi } from '@reading/core/api';
import { createFeedService } from '@reading/core/service/feeds';
import { inProcessDigestStore } from '@/services/api/inProcessFeeds';
import { getApi } from '@/services/api';
import { useInboxStore } from '@/stores/inboxStore';
import { useWikiStore } from '@/stores/wikiStore';
import { defaultFilters } from '@/services/feed/feedTable';

const feed = (id: string, folderId: string | null = null): Feed => ({
  id, title: id, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true,
  etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId, createdAt: 0,
});
const folder = (id: string): FeedFolder => ({ id, name: id, sortOrder: 0, createdAt: 0 });
const item = (id: string, feedId: string, status: FeedItem['status'] = 'unseen'): FeedItem => ({
  id, feedId, guid: id, title: id, link: null, summary: null, contentHtml: null,
  publishedAt: null, fetchedAt: 0, status, savedBookId: null,
});

/** 等变更触发的异步重读落定 */
const settle = () => new Promise(r => setTimeout(r, 0));

function makeApi(origin: 'ui' | 'agent' = 'agent') {
  const bus = new ChangeBus('t');
  const seen: ChangeMessage[] = [];
  bus.subscribe(m => seen.push(m));
  const service = createFeedService({
    db: { execute: vi.fn(), select: vi.fn() },
    batch: vi.fn(),
    sanitizeHtml: html => html,
    bus,
    digests: inProcessDigestStore(),
  });
  return { api: createInProcessApi(service.handlers, bus, origin), seen, bus };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.feeds = [feed('a', 'd1'), feed('b')];
  db.folders = [folder('d1')];
  db.items = [item('a1', 'a'), item('a2', 'a'), item('b1', 'b')];
  wiki.files.clear();
  useWikiStore.setState({ root: '/w' });
});

describe('feeds.* / digests.* handler', () => {
  it('查询不发变更；byFetchedAt 走按到达时间那句', async () => {
    const { api, seen } = makeApi();
    expect(await api.call('feeds.list', {})).toHaveLength(2);
    expect(await api.call('feeds.folders', {})).toEqual([{ id: 'd1', name: 'd1', position: 0 }]);
    await api.call('feeds.items', { since: 1, until: 2, byFetchedAt: true });
    expect(repo.listItemsFetchedBetween).toHaveBeenCalledWith(1, 2);
    await api.call('feeds.items', { feedIds: ['a'], statuses: ['unseen'] });
    expect(repo.searchItems).toHaveBeenCalledWith({ feedIds: ['a'], statuses: ['unseen'] });
    expect(seen).toEqual([]);
  });

  it('批量改条目状态：一批里按源分组发 feedItems，origin 与 requestId 回填', async () => {
    const { api, seen } = makeApi('agent');
    await api.call('feeds.setItemsStatus', { itemIds: ['a1', 'b1', 'a2'], status: 'seen' });
    expect(repo.setItemsStatus).toHaveBeenCalledWith(['a1', 'b1', 'a2'], 'seen');
    expect(seen).toHaveLength(1);
    const batch = seen[0];
    expect(batch.type).toBe('changes');
    if (batch.type !== 'changes') return;
    expect(batch.origin).toBe('agent');
    expect(batch.requestId).toBe(1);
    expect(batch.changes).toEqual([
      { entity: 'feedItems', op: 'upsert', key: 'a', itemIds: ['a1', 'a2'] },
      { entity: 'feedItems', op: 'upsert', key: 'b', itemIds: ['b1'] },
    ]);
  });

  it('关注：走 followFeed，回执带条目数，发 feed + feedItems；图标晚到再补一批 feed', async () => {
    let onIcon: ((id: string, icon: string) => void) | undefined;
    follow.followFeed.mockImplementation(async (_url: string, opts: { onIcon?: typeof onIcon; folderId: string | null }) => {
      onIcon = opts.onIcon;
      return { ...feed('n', opts.folderId), title: 'New', siteUrl: 'https://n.example.com' };
    });
    const { api, seen } = makeApi();
    const result = await api.call('feeds.follow', { url: 'n.example.com', folderId: 'd1' });
    expect(result).toEqual({ feedId: 'n', title: 'New', siteUrl: 'https://n.example.com', itemCount: 3 });
    expect(follow.followFeed.mock.calls[0][1]).toMatchObject({ folderId: 'd1' });
    onIcon?.('n', 'data:');
    expect(seen.map(m => (m.type === 'changes' ? m.changes.map(c => `${c.entity}:${c.op}:${c.key}`) : []))).toEqual([
      ['feed:upsert:n', 'feedItems:upsert:n'],
      ['feed:upsert:n'],
    ]);
  });

  it('删分类：feedFolder remove 与退回未分类的源在同一批', async () => {
    const { api, seen } = makeApi();
    await api.call('feeds.deleteFolder', { folderId: 'd1' });
    expect(seen).toHaveLength(1);
    expect(seen[0].type === 'changes' && seen[0].changes).toEqual([
      { entity: 'feedFolder', op: 'remove', key: 'd1' },
      { entity: 'feed', op: 'upsert', key: 'a' },
    ]);
  });

  it('速递写入：建目录、落盘、发 digest 变更；读回同一份', async () => {
    const { api, seen } = makeApi();
    await api.call('digests.write', { date: '2026-12-05', text: '---\nkind: digest\n---\n正文\n' });
    expect(wiki.ensureDir).toHaveBeenCalledWith('/w', 'digests');
    expect(await api.call('digests.read', { date: '2026-12-05' })).toContain('正文');
    expect(await api.call('digests.read', { date: '2026-12-04' })).toBeNull();
    expect(seen[0].type === 'changes' && seen[0].changes).toEqual([{ entity: 'digest', op: 'upsert', key: '2026-12-05' }]);
  });

  it('拉新：跑调度器的一轮；拉不完到点按库里现有的答', async () => {
    const { api } = makeApi();
    await expect(api.call('feeds.refreshDue', {})).resolves.toEqual({ jobId: null });
    expect(repo.listDueFeeds).toHaveBeenCalledTimes(1);
    expect(repo.archiveOlderThan).toHaveBeenCalledTimes(1);
    repo.listDueFeeds.mockImplementationOnce(() => new Promise<unknown[]>(() => {})); // 永远拉不完
    await expect(api.call('feeds.refreshDue', { timeoutMs: 5 })).resolves.toEqual({ jobId: null });
  });

  it('参数不合格在边界拦下（invalid_args），不碰库', async () => {
    const { api } = makeApi();
    await expect(api.call('feeds.setItemsStatus', { itemIds: [], status: 'seen' })).rejects.toMatchObject({ code: 'invalid_args' });
    expect(repo.setItemsStatus).not.toHaveBeenCalled();
  });
});

// 订阅页只在 init 时订阅一次界面的 ApiClient 单例，所以这一组共用同一个单例（不重置）
describe('经 feeds.* / digests.* 命令写入（工具在服务里也调这一组）→ 订阅页即时更新', () => {
  beforeEach(async () => {
    useInboxStore.setState({
      feeds: [], folders: [], items: [], scope: { kind: 'all' }, filters: defaultFilters(), unseenTodayCount: 0,
    });
    await useInboxStore.getState().init();
    vi.clearAllMocks();
  });

  it('标记已看：条目状态与红点跟着变', async () => {
    expect(useInboxStore.getState().unseenTodayCount).toBe(3);
    await getApi().call('feeds.setItemsStatus', { itemIds: ['a1', 'a2'], status: 'seen' });
    await settle();
    expect(useInboxStore.getState().items.filter(i => i.status === 'unseen').map(i => i.id)).toEqual(['b1']);
    expect(useInboxStore.getState().unseenTodayCount).toBe(1);
  });

  it('取关：源与条目从订阅页消失，也从订阅源筛选里拿掉', async () => {
    useInboxStore.setState({ filters: { ...defaultFilters(), feedIds: ['a', 'b'] } });
    await getApi().call('feeds.unfollow', { feedId: 'a' });
    await settle();
    const state = useInboxStore.getState();
    expect(state.feeds.map(f => f.id)).toEqual(['b']);
    expect(state.items.map(i => i.id)).toEqual(['b1']);
    expect(state.filters.feedIds).toEqual(['b']);
  });

  it('关注：新源出现在订阅页', async () => {
    follow.followFeed.mockImplementation(async () => {
      const added = feed('n');
      db.feeds = [...db.feeds, added];
      db.items = [...db.items, item('n1', 'n')];
      return added;
    });
    await getApi().call('feeds.follow', { url: 'n.example.com' });
    await settle();
    expect(useInboxStore.getState().feeds.map(f => f.id)).toContain('n');
    expect(useInboxStore.getState().items.map(i => i.id)).toContain('n1');
  });

  it('删分类：正看着它就退回「全部」，里面的源退回未分类', async () => {
    useInboxStore.getState().setScope({ kind: 'folder', folderId: 'd1' });
    await getApi().call('feeds.deleteFolder', { folderId: 'd1' });
    await settle();
    const state = useInboxStore.getState();
    expect(state.scope).toEqual({ kind: 'all' });
    expect(state.folders).toEqual([]);
    expect(state.feeds.find(f => f.id === 'a')?.folderId).toBeNull();
  });

  it('速递写入：发 digest 变更，开着的 wiki 编辑器收到外部写入（followDigestWrites）', async () => {
    const seen: ChangeMessage[] = [];
    getApi().onChange(m => seen.push(m));
    await getApi().call('digests.write', { date: '2026-12-05', text: '---\nkind: digest\n---\n' });
    await settle();
    expect(seen.some(m => m.type === 'changes' && m.changes.some(c => c.entity === 'digest' && c.key === '2026-12-05'))).toBe(true);
    expect(useWikiStore.getState().lastExternalWrite?.rel).toBe('digests/2026-12-05.md');
  });
});
