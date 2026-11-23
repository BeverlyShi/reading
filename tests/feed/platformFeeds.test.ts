/**
 * 订阅 · 平台识别（YouTube / Apple Podcasts / 小宇宙 → RSS）
 *
 * 用固定的页面与 JSON 样本（tests/fixtures/feed/），假 fetch 按 URL 查表，不联网。
 * 覆盖：各种链接形态换成的订阅地址、单个视频不当订阅源、认出了平台但取不到时报带原因的错、
 * 小宇宙节目页拼出的条目、拉取 / 预览 / 发现三处都走同一套。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  NOT_A_FEED,
  extractYouTubeChannelId,
  fetchFeedDocument,
  isXiaoyuzhouPodcastUrl,
  parseXiaoyuzhouPodcastPage,
  resolvePlatformFeed,
  youtubeChannelFeed,
} from '../../src/services/feed/platformFeeds';
import { discoverFeed } from '../../src/services/feed/discoverFeed';
import { parseFeed } from '../../src/services/feed/parseFeed';
import { previewFeed } from '../../src/services/feed/previewFeed';

const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests/fixtures/feed', name), 'utf-8');

const YT_CHANNEL_HTML = fixture('youtube-channel.html');
const YT_UPLOADS = fixture('youtube-uploads.xml');
const XYZ_HTML = fixture('xiaoyuzhou-podcast.html');
const RSS = fixture('rss2.xml');

const CHANNEL = 'UCSHZKyawb77ixDdsGog4iWA';
const UPLOADS_FEED = 'https://www.youtube.com/feeds/videos.xml?playlist_id=UULFSHZKyawb77ixDdsGog4iWA';
const XYZ_PAGE = 'https://www.xiaoyuzhoufm.com/podcast/5e5c52c9418a84a04625e6cc';

const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/xml' } });

/** 按 URL 查表的假 fetch：表里没有的一律 404 */
function fakeFetch(routes: Record<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const hit = routes[String(input)];
    return hit ? hit() : new Response('', { status: 404 });
  });
}

describe('YouTube', () => {
  it('频道 ID → 长视频列表（UULF + 去掉 UC）', () => {
    expect(youtubeChannelFeed(CHANNEL)).toBe(UPLOADS_FEED);
  });

  it('/channel/UC… 直接取频道 ID，不抓页面', async () => {
    const fetchImpl = fakeFetch({});
    expect(await resolvePlatformFeed(`https://www.youtube.com/channel/${CHANNEL}/videos`, fetchImpl))
      .toEqual({ feedUrl: UPLOADS_FEED });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('@handle：抓频道页，canonical 优先（不被页面里别的 channelId 带偏）', async () => {
    const fetchImpl = fakeFetch({ 'https://www.youtube.com/@lexfridman': () => html(YT_CHANNEL_HTML) });
    expect(await resolvePlatformFeed('https://www.youtube.com/@lexfridman/videos?view=0', fetchImpl))
      .toEqual({ feedUrl: UPLOADS_FEED });
  });

  it('/c/ 与 /user/ 也按频道页抓', async () => {
    const fetchImpl = fakeFetch({
      'https://www.youtube.com/c/lexfridman': () => html(YT_CHANNEL_HTML),
      'https://www.youtube.com/user/lexfridman': () => html(YT_CHANNEL_HTML),
    });
    expect(await resolvePlatformFeed('https://youtube.com/c/lexfridman', fetchImpl)).toEqual({ feedUrl: UPLOADS_FEED });
    expect(await resolvePlatformFeed('https://m.youtube.com/user/lexfridman/featured', fetchImpl)).toEqual({ feedUrl: UPLOADS_FEED });
  });

  it('频道 ID 的兜底顺序：canonical → externalId → channelId', () => {
    expect(extractYouTubeChannelId(YT_CHANNEL_HTML)).toBe(CHANNEL);
    expect(extractYouTubeChannelId(`{"externalId":"${CHANNEL}","channelId":"UCJIfeSCssxSC_Dhc5s7woww"}`)).toBe(CHANNEL);
    expect(extractYouTubeChannelId('{"channelId":"UCJIfeSCssxSC_Dhc5s7woww"}')).toBe('UCJIfeSCssxSC_Dhc5s7woww');
    expect(extractYouTubeChannelId('<html>nothing</html>')).toBeNull();
  });

  it('播放列表：playlist?list= 与带 list= 的 watch 都订播放列表', async () => {
    const fetchImpl = fakeFetch({});
    const feed = { feedUrl: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf' };
    expect(await resolvePlatformFeed('https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf', fetchImpl)).toEqual(feed);
    expect(await resolvePlatformFeed('https://www.youtube.com/watch?v=2hJkprFnzhY&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf', fetchImpl)).toEqual(feed);
  });

  it('单个视频（watch / shorts / youtu.be / 自动合辑）不当订阅源', async () => {
    const fetchImpl = fakeFetch({});
    for (const url of [
      'https://www.youtube.com/watch?v=2hJkprFnzhY',
      'https://www.youtube.com/shorts/2hJkprFnzhY',
      'https://youtu.be/2hJkprFnzhY',
      'https://www.youtube.com/watch?v=2hJkprFnzhY&list=RD2hJkprFnzhY',
    ]) {
      expect(await resolvePlatformFeed(url, fetchImpl)).toBe(NOT_A_FEED);
    }
    // discoverFeed 对单个视频给 null（面板上是「没找到」+「导入为资料」），也不去探常见路径
    expect(await discoverFeed('https://www.youtube.com/watch?v=2hJkprFnzhY', fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('已经是 feed 地址：交回原来的发现步骤', async () => {
    expect(await resolvePlatformFeed(UPLOADS_FEED, fakeFetch({}))).toBeNull();
  });

  it('频道页里找不到频道 ID / 打不开：报带原因的错', async () => {
    await expect(resolvePlatformFeed('https://www.youtube.com/@nobody', fakeFetch({
      'https://www.youtube.com/@nobody': () => html('<html>consent page</html>'),
    }))).rejects.toThrow(/频道|channel/i);
    await expect(resolvePlatformFeed('https://www.youtube.com/@gone', fakeFetch({}))).rejects.toThrow(/404/);
  });

  it('长视频列表的标题用频道名，网站用频道主页', () => {
    const parsed = parseFeed(YT_UPLOADS);
    expect(parsed.title).toBe('Lex Fridman');
    expect(parsed.siteUrl).toBe(`https://www.youtube.com/channel/${CHANNEL}`);
    expect(parsed.items[0].link).toBe('https://www.youtube.com/watch?v=2hJkprFnzhY');
  });
});

describe('Apple Podcasts', () => {
  const LOOKUP = 'https://itunes.apple.com/lookup?id=1475113228&entity=podcast';

  it('节目页 → lookup 的 feedUrl，带回节目名', async () => {
    const fetchImpl = fakeFetch({
      [LOOKUP]: () => json({ resultCount: 1, results: [{ wrapperType: 'track', kind: 'podcast', collectionName: '三五环', feedUrl: 'https://proxy.wavpub.com/35huan.xml' }] }),
    });
    expect(await resolvePlatformFeed('https://podcasts.apple.com/cn/podcast/%E4%B8%89%E4%BA%94%E7%8E%AF/id1475113228', fetchImpl))
      .toEqual({ feedUrl: 'https://proxy.wavpub.com/35huan.xml', title: '三五环' });
    // 单集链接（?i=）也订整档节目
    expect(await resolvePlatformFeed('https://podcasts.apple.com/us/podcast/x/id1475113228?i=1000600000000', fetchImpl))
      .toEqual({ feedUrl: 'https://proxy.wavpub.com/35huan.xml', title: '三五环' });
  });

  it('没有公开 RSS（苹果独家）：报清楚的错', async () => {
    const fetchImpl = fakeFetch({ [LOOKUP]: () => json({ resultCount: 1, results: [{ collectionName: '独家节目' }] }) });
    await expect(resolvePlatformFeed('https://podcasts.apple.com/cn/podcast/x/id1475113228', fetchImpl))
      .rejects.toThrow(/苹果独家|Apple exclusive/);
  });

  it('查询失败：报带原因的错', async () => {
    await expect(resolvePlatformFeed('https://podcasts.apple.com/cn/podcast/x/id1475113228', fakeFetch({})))
      .rejects.toThrow(/404/);
  });
});

describe('小宇宙', () => {
  it('只认节目页', () => {
    expect(isXiaoyuzhouPodcastUrl(XYZ_PAGE)).toBe(true);
    expect(isXiaoyuzhouPodcastUrl('https://xiaoyuzhoufm.com/podcast/5e5c52c9418a84a04625e6cc/')).toBe(true);
    expect(isXiaoyuzhouPodcastUrl('https://www.xiaoyuzhoufm.com/episode/6af250f830b2f21e46c12fa0')).toBe(false);
    expect(isXiaoyuzhouPodcastUrl('https://example.com/podcast/abc')).toBe(false);
  });

  it('页面里没有公开 RSS：订阅地址存节目页本身（统一成 www 写法）', async () => {
    const fetchImpl = fakeFetch({ [XYZ_PAGE]: () => html(XYZ_HTML) });
    expect(await resolvePlatformFeed('https://xiaoyuzhoufm.com/podcast/5e5c52c9418a84a04625e6cc?s=share', fetchImpl))
      .toEqual({ feedUrl: XYZ_PAGE, title: '硅谷101' });
  });

  it('页面数据里带了公开 RSS：直接订那个', async () => {
    const withRss = XYZ_HTML.replace('"syncMode": "RSS"', '"syncMode": "RSS", "rssUrl": "https://feeds.example.com/sv101.xml"');
    expect(withRss).not.toBe(XYZ_HTML);
    const fetchImpl = fakeFetch({ [XYZ_PAGE]: () => html(withRss) });
    expect(await resolvePlatformFeed(XYZ_PAGE, fetchImpl))
      .toEqual({ feedUrl: 'https://feeds.example.com/sv101.xml', title: '硅谷101' });
  });

  it('节目页拼出条目：link 指向单集页，guid 稳定，简介转成段落', () => {
    const parsed = parseXiaoyuzhouPodcastPage(XYZ_HTML, XYZ_PAGE);
    expect(parsed.title).toBe('硅谷101');
    expect(parsed.siteUrl).toBe(XYZ_PAGE);
    expect(parsed.items).toHaveLength(2);
    const [first, second] = parsed.items;
    expect(first.guid).toBe('xiaoyuzhou:6af250f830b2f21e46c12fa0');
    expect(first.link).toBe('https://www.xiaoyuzhoufm.com/episode/6af250f830b2f21e46c12fa0');
    expect(first.publishedAt).toBe(Date.parse('2026-11-09T23:00:00.000Z'));
    expect(first.contentHtml).toContain('<p>HF0正在成为硅谷最难进入的“孵化器”。</p>');
    expect(first.contentHtml).toContain('&lt;不是标签&gt;');
    expect(second.contentHtml).toContain('<b>shownotes</b>');
  });

  it('小宇宙改版（取不到数据）：报错，不静默返回空', async () => {
    expect(() => parseXiaoyuzhouPodcastPage('<html>new layout</html>', XYZ_PAGE)).toThrow(/小宇宙|Xiaoyuzhou/);
    await expect(resolvePlatformFeed(XYZ_PAGE, fakeFetch({ [XYZ_PAGE]: () => html('<html></html>') })))
      .rejects.toThrow(/小宇宙|Xiaoyuzhou/);
  });

  it('拉取：节目页地址走页面分支，其余照常解析 feed', async () => {
    const fetchImpl = fakeFetch({ [XYZ_PAGE]: () => html(XYZ_HTML), 'https://a.com/feed': () => xml(RSS) });
    const page = await fetchFeedDocument(XYZ_PAGE, fetchImpl);
    expect((await page.parse()).items).toHaveLength(2);
    const rss = await fetchFeedDocument('https://a.com/feed', fetchImpl);
    expect((await rss.parse()).items.length).toBeGreaterThan(0);
  });
});

describe('发现与预览接上平台识别', () => {
  it('普通网站不受影响：认不出平台就走原来的发现', async () => {
    expect(await resolvePlatformFeed('https://dengxia.example.com/', fakeFetch({}))).toBeNull();
  });

  it('预览：认出了平台但取不到 → error 带原因；取到了 → 平台给的名字优先', async () => {
    const LOOKUP = 'https://itunes.apple.com/lookup?id=1&entity=podcast';
    const noFeed = await previewFeed('https://podcasts.apple.com/cn/podcast/x/id1', {
      discover: url => discoverFeed(url, fakeFetch({ [LOOKUP]: () => json({ results: [] }) })),
    });
    expect(noFeed.kind).toBe('error');

    const fetchImpl = fakeFetch({ [XYZ_PAGE]: () => html(XYZ_HTML) });
    const result = await previewFeed(XYZ_PAGE, { discover: url => discoverFeed(url, fetchImpl), fetchImpl });
    expect(result.kind).toBe('feed');
    if (result.kind !== 'feed') return;
    expect(result.title).toBe('硅谷101');
    expect(result.items[0].title).toContain('E258');
  });
});
