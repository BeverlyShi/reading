/**
 * 订阅与速递在知识库服务里（架构 v2 任务 B2）：真起服务（内存库），网络换成桩。
 *
 * 覆盖：关注（发现 → 登记 → 首次拉取，历史条目标已看、正文入库消毒）、定时拉取不靠界面（服务自己的定时器拉到新条目，
 * 发 feed / feedItems 变更）、feeds.add + feeds.refresh、收录 / 撤销收录、红点计数、换地址清掉条件请求头、
 * 设置里的 RSSHub 实例、速递文件读写（服务持有的 wiki 根）；以及服务这边的消毒白名单。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs, type ChangeMessage } from '../../api/index.js';
import { configureFeeds } from '../../feeds/config.js';
import type { FeedItem } from '../../feeds/types.js';
import { memoryEndpointPair } from '../endpoint.js';
import { sanitizeFeedHtml } from '../node/feedService.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { createPortApiClient } from '../portClient.js';

const rss = (items: Array<{ guid: string; title: string; body?: string }>) => `<?xml version="1.0"?>
<rss version="2.0"><channel><title>灯下</title><link>https://a.example.com</link>
${items.map(i => `<item><guid>${i.guid}</guid><title>${i.title}</title><link>https://a.example.com/${i.guid}</link>
<description>摘要 ${i.title}</description>${i.body ? `<content:encoded><![CDATA[${i.body}]]></content:encoded>` : ''}</item>`).join('\n')}
</channel></rss>`;

/** 「网上」的源：url → 正文；requested 记下真发出去的地址 */
let web: Map<string, string>;
let requested: string[];

let dataDir: string;
let wikiRoot: string;
let svc: KnowledgeService;

function connect(s: KnowledgeService) {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, 'ui');
  const client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

const until = async (check: () => boolean | Promise<boolean>, ms = 2000) => {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error('等不到');
    await new Promise(r => setTimeout(r, 10));
  }
};

beforeEach(async () => {
  web = new Map();
  requested = [];
  configureFeeds({
    fetch: async input => {
      const url = String(input instanceof Request ? input.url : input);
      requested.push(url);
      const body = web.get(url);
      return body === undefined ? new Response('nope', { status: 404 }) : new Response(body, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    },
  });
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-feeds-'));
  wikiRoot = path.join(dataDir, 'wiki');
  await fs.mkdir(wikiRoot);
  svc = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: ':memory:',
    wikiIndex: { watch: false },
    contentMigrations: false,
    feeds: { tickMs: 30 },
  });
});

afterEach(async () => {
  svc.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('订阅在服务里', () => {
  it('关注：发现 → 登记 → 首次拉取（历史条目标已看）；正文入库前消毒', async () => {
    web.set('https://a.example.com/feed.xml', rss([
      { guid: 'g1', title: '一', body: '<p>正文</p><script>alert(1)</script><img src="https://img/x.png">' },
      { guid: 'g2', title: '二' },
    ]));
    const client = connect(svc);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange(m => seen.push(m));

    const result = await client.call('feeds.follow', { url: 'https://a.example.com/feed.xml' });
    expect(result).toMatchObject({ title: '灯下', itemCount: 2 });
    const items = (await client.call('feeds.items', { feedId: result.feedId, orderBy: 'published' })) as unknown as FeedItem[];
    expect(items.map(i => i.status)).toEqual(['seen', 'seen']);
    const first = items.find(i => i.guid === 'g1')!;
    expect(first.contentHtml).toContain('<p>正文</p>');
    expect(first.contentHtml).not.toContain('script');
    expect(first.contentHtml).toContain('referrerpolicy="no-referrer"');
    expect(seen.some(m => m.type === 'changes' && m.changes.some(c => c.entity === 'feed' && c.key === result.feedId))).toBe(true);
  });

  it('定时拉取不靠界面：到期的源由服务自己的定时器拉，新条目标未看并发变更', async () => {
    const url = 'https://b.example.com/feed.xml';
    web.set(url, rss([{ guid: 'g1', title: '旧' }]));
    const client = connect(svc);
    await client.ready();
    const feed = await client.call('feeds.add', { title: 'B', url });
    await client.call('feeds.refresh', { feedIds: [feed.id] });
    expect(await client.call('feeds.unseenCount', { since: 0 })).toBe(0);

    // 间隔压到「已到期」：上次拉取时间往前挪
    await svc.repo.db.execute('UPDATE feeds SET last_fetched_at = 0, interval_min = 1 WHERE id = ?', [feed.id]);
    web.set(url, rss([{ guid: 'g1', title: '旧' }, { guid: 'g2', title: '新' }]));
    const batches: ChangeMessage[] = [];
    client.onChange(m => batches.push(m));
    await until(async () => (await client.call('feeds.unseenCount', { since: 0 })) === 1);
    await until(() => batches.some(m => m.type === 'changes' && m.origin === 'service' && m.changes.some(c => c.entity === 'feedItems' && c.key === feed.id)));
  });

  it('feeds.add 重复地址报 conflict；收录与撤销收录；换地址清掉 ETag', async () => {
    const client = connect(svc);
    await client.ready();
    const feed = await client.call('feeds.add', { title: 'C', url: 'https://c.example.com/feed' });
    await expect(client.call('feeds.add', { title: 'C', url: 'https://c.example.com/feed' })).rejects.toMatchObject({ code: 'conflict' });

    await svc.repo.db.execute(
      "INSERT INTO feed_items (id, feed_id, guid, title, fetched_at, status) VALUES ('i1', ?, 'g', 't', 1, 'unseen')",
      [feed.id],
    );
    await client.call('feeds.setItemSaved', { itemId: 'i1', bookId: 'b1' });
    let [item] = (await client.call('feeds.itemsByIdPrefix', { prefix: 'i1' })) as unknown as FeedItem[];
    expect(item).toMatchObject({ status: 'saved', savedBookId: 'b1' });
    await client.call('feeds.setItemSaved', { itemId: 'i1', bookId: null, status: 'unseen' });
    [item] = (await client.call('feeds.itemsByIdPrefix', { prefix: 'i1' })) as unknown as FeedItem[];
    expect(item).toMatchObject({ status: 'unseen', savedBookId: null });

    await svc.repo.db.execute("UPDATE feeds SET etag = 'W/1' WHERE id = ?", [feed.id]);
    await client.call('feeds.update', { feedIds: [feed.id], patch: { url: 'https://c.example.com/feed2' } });
    const [after] = (await client.call('feeds.list', {})) as unknown as Array<{ url: string; etag: string | null }>;
    expect(after).toMatchObject({ url: 'https://c.example.com/feed2', etag: null });
  });

  it('rsshub:// 源按设置里的实例去拉', async () => {
    const client = connect(svc);
    await client.ready();
    await client.call('settings.set', { key: 'rsshub_instance', value: 'https://hub.example.com/' });
    web.set('https://hub.example.com/foo/bar', rss([{ guid: 'g1', title: '一' }]));
    const feed = await client.call('feeds.add', { title: 'R', url: 'rsshub://foo/bar' });
    await client.call('feeds.refresh', { feedIds: [feed.id] });
    expect(requested).toContain('https://hub.example.com/foo/bar');
  });

  it('速递：写进服务持有的 wiki 根，读回、列出，发 digest 变更', async () => {
    const client = connect(svc);
    await client.ready();
    await client.call('system.setWikiRoot', { path: wikiRoot });
    await until(() => svc.wiki.currentRoot !== null);
    const seen: ChangeMessage[] = [];
    client.onChange(m => seen.push(m));
    const text = '---\nkind: digest\n---\n今天的速递\n';
    await client.call('digests.write', { date: '2026-12-07', text });
    expect(await fs.readFile(path.join(svc.wiki.currentRoot!, 'digests', '2026-12-07.md'), 'utf8')).toBe(text);
    expect(await client.call('digests.read', { date: '2026-12-07' })).toBe(text);
    expect(await client.call('digests.read', { date: '2026-12-06' })).toBeNull();
    expect((await client.call('digests.list', {})).map(d => d.date)).toEqual(['2026-12-07']);
    expect(seen.some(m => m.type === 'changes' && m.changes.some(c => c.entity === 'digest' && c.key === '2026-12-07'))).toBe(true);
  });
});

describe('服务这边的正文消毒（与界面 htmlSanitize 同一份白名单口径）', () => {
  it('去脚本与事件属性，留排版；样式只留白名单声明；图片不带 Referer；asset: 协议放行', () => {
    const out = sanitizeFeedHtml(
      '<p style="text-align:center;color:red;position:fixed" onclick="x()">字</p>' +
        '<script>bad()</script><iframe src="https://e"></iframe><font>留字</font>' +
        '<a href="javascript:alert(1)">链</a><img src="asset://localhost/a.png">',
    );
    expect(out).toContain('<p style="text-align:center">字</p>');
    expect(out).not.toMatch(/script|onclick|iframe|javascript|color|position/);
    expect(out).toContain('留字');
    expect(out).toContain('<img src="asset://localhost/a.png" referrerpolicy="no-referrer" />');
  });
});
