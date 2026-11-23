/**
 * 订阅 · X 账号当订阅源（fxtwitter 公开接口，不用登录）
 *
 * 用真实接口裁出来的样本（tests/fixtures/feed/fxtwitter-*.json），假 fetch 按 URL 查表，不联网。
 * 覆盖：链接识别（账号 / 各种域名写法 / 二级页 / 单条推文 / 站内功能页 / @handle）、账号不存在报错、
 * 拉取对 x.com 地址和 RSSHub 推特路由都改走 fxtwitter、parseXStatuses 的取舍与正文拼法。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  NOT_A_FEED,
  PlatformFeedError,
  fetchFeedDocument,
  isXAccountFeedUrl,
  parseXStatuses,
  resolvePlatformFeed,
  xFeedShowsReposts,
  xFeedUrl,
  xHandleOf,
} from '../../src/services/feed/platformFeeds';
import { discoverFeed } from '../../src/services/feed/discoverFeed';
import { looksLikeFeedAddress, normalizeFeedAddress, previewFeed } from '../../src/services/feed/previewFeed';

const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests/fixtures/feed', name), 'utf-8');

const PROFILE = fixture('fxtwitter-profile-dotey.json');
const DOTEY = JSON.parse(fixture('fxtwitter-statuses-dotey.json'));
const OPENAI = JSON.parse(fixture('fxtwitter-statuses-openai.json'));
const NOT_FOUND = fixture('fxtwitter-404.json');

const PROFILE_API = 'https://api.fxtwitter.com/2/profile/dotey';
const STATUSES_API = 'https://api.fxtwitter.com/2/profile/dotey/statuses?groupthreads=true';

const json = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });

/** 按 URL 查表的假 fetch：表里没有的一律 404 */
function fakeFetch(routes: Record<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const hit = routes[String(input)];
    return hit ? hit() : new Response('', { status: 404 });
  });
}

describe('X 链接识别', () => {
  const fetchImpl = () => fakeFetch({ [PROFILE_API]: () => json(PROFILE) });
  const EXPECTED = {
    feedUrl: 'https://x.com/dotey',
    title: '宝玉 (@dotey)',
    iconUrl: 'https://pbs.twimg.com/profile_images/561086911561736192/6_g58vEs_normal.jpeg',
  };

  it('账号页：x.com / www / twitter.com / mobile，都规范成小写的 x.com/<handle>，带上名字与头像', async () => {
    for (const url of [
      'https://x.com/dotey',
      'https://x.com/Dotey/',
      'https://www.x.com/dotey',
      'https://twitter.com/dotey',
      'https://www.twitter.com/DOTEY',
      'https://mobile.twitter.com/dotey',
    ]) {
      expect(await resolvePlatformFeed(url, fetchImpl())).toEqual(EXPECTED);
    }
  });

  it('二级页（with_replies / media）也当这个账号', async () => {
    expect(await resolvePlatformFeed('https://x.com/dotey/with_replies', fetchImpl())).toEqual(EXPECTED);
    expect(await resolvePlatformFeed('https://twitter.com/dotey/media', fetchImpl())).toEqual(EXPECTED);
  });

  it('单条推文不是订阅源：NOT_A_FEED，不打接口', async () => {
    const f = fetchImpl();
    expect(await resolvePlatformFeed('https://x.com/dotey/status/2124052093971624234', f)).toBe(NOT_A_FEED);
    expect(f).not.toHaveBeenCalled();
    expect(await discoverFeed('https://twitter.com/dotey/status/1', f)).toBeNull();
  });

  it('站内功能页不是账号：返回 null 交回原流程', async () => {
    const f = fetchImpl();
    for (const path of ['home', 'explore', 'search?q=ai', 'i/bookmarks', 'settings', 'notifications', 'messages', 'compose/post', 'hashtag/ai', 'intent/tweet']) {
      expect(await resolvePlatformFeed(`https://x.com/${path}`, f)).toBeNull();
    }
    expect(await resolvePlatformFeed('https://x.com/', f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('账号不存在（404）：带 handle 的原因', async () => {
    const f = fakeFetch({ 'https://api.fxtwitter.com/2/profile/nobody_here': () => json(NOT_FOUND, 404) });
    const err = await resolvePlatformFeed('https://x.com/nobody_here', f).catch(e => e);
    expect(err).toBeInstanceOf(PlatformFeedError);
    expect(err.message).toContain('@nobody_here');
  });

  it('接口打不通：PlatformFeedError 带原因', async () => {
    const f = vi.fn(async () => { throw new Error('network down'); });
    const err = await resolvePlatformFeed('https://x.com/dotey', f).catch(e => e);
    expect(err).toBeInstanceOf(PlatformFeedError);
    expect(err.message).toContain('network down');
  });

  it('订阅地址工具：xFeedUrl / isXAccountFeedUrl / xHandleOf / xFeedShowsReposts', () => {
    expect(xFeedUrl('Dotey')).toBe('https://x.com/dotey');
    expect(xFeedUrl('dotey', { reposts: true })).toBe('https://x.com/dotey?reposts=1');
    expect(isXAccountFeedUrl('https://x.com/dotey?reposts=1')).toBe(true);
    expect(isXAccountFeedUrl('rsshub://twitter/user/dotey')).toBe(false);
    expect(isXAccountFeedUrl('https://x.com/dotey/status/1')).toBe(false);
    expect(xHandleOf('https://x.com/dotey?reposts=1')).toBe('dotey');
    expect(xHandleOf('rsshub://twitter/user/Dotey')).toBe('dotey');
    expect(xHandleOf('rsshub://twitter/user/dotey/excludeReplies=1')).toBe('dotey');
    expect(xHandleOf('rsshub://x/user/dotey')).toBe('dotey');
    expect(xHandleOf('rsshub://twitter/list/123')).toBeNull();
    expect(xHandleOf('https://example.com/dotey')).toBeNull();
    expect(xFeedShowsReposts('https://x.com/dotey?reposts=1')).toBe(true);
    expect(xFeedShowsReposts('https://x.com/dotey')).toBe(false);
    expect(xFeedShowsReposts('rsshub://twitter/user/dotey')).toBe(false);
  });
});

describe('@handle 粘贴', () => {
  it('当成地址，归一成 x.com 账号页', () => {
    expect(looksLikeFeedAddress('@dotey')).toBe(true);
    expect(looksLikeFeedAddress(' @Dotey ')).toBe(true);
    expect(looksLikeFeedAddress('@this_handle_is_too_long')).toBe(false);
    expect(looksLikeFeedAddress('@')).toBe(false);
    expect(normalizeFeedAddress('@Dotey')).toBe('https://x.com/dotey');
  });

  it('预览：名字、头像、最近几篇（转推默认不在里面）', async () => {
    const f = fakeFetch({ [PROFILE_API]: () => json(PROFILE), [STATUSES_API]: () => json(JSON.stringify(DOTEY)) });
    const preview = await previewFeed('@dotey', { fetchImpl: f, discover: url => discoverFeed(url, f) });
    expect(preview).toMatchObject({
      kind: 'feed',
      feedUrl: 'https://x.com/dotey',
      title: '宝玉 (@dotey)',
      siteUrl: 'https://x.com/dotey',
      iconUrl: expect.stringContaining('pbs.twimg.com/profile_images'),
    });
    if (preview.kind !== 'feed') throw new Error('unreachable');
    expect(preview.items.length).toBeGreaterThan(0);
    expect(preview.items.every(item => !item.title.startsWith('转推'))).toBe(true);
  });
});

describe('拉取：都改走 fxtwitter', () => {
  it('x.com 账号地址 → 推文列表接口（groupthreads）', async () => {
    const f = fakeFetch({ [STATUSES_API]: () => json(JSON.stringify(DOTEY)) });
    const { res, parse } = await fetchFeedDocument('https://x.com/dotey', f);
    expect(res.ok).toBe(true);
    expect(f).toHaveBeenCalledWith(STATUSES_API, expect.anything());
    const parsed = await parse();
    expect(parsed.title).toBe('宝玉 (@dotey)');
    expect(parsed.items.some(item => item.title.startsWith('转推'))).toBe(false);
  });

  it('显示转推的订阅（?reposts=1）：同一个接口，转推带上', async () => {
    const f = fakeFetch({ [STATUSES_API]: () => json(JSON.stringify(DOTEY)) });
    const { parse } = await fetchFeedDocument('https://x.com/dotey?reposts=1', f);
    expect((await parse()).items.some(item => item.title.startsWith('转推'))).toBe(true);
  });

  it('库里已有的 RSSHub 推特路由也走 fxtwitter，不再请求 RSSHub 实例；默认不显示转推', async () => {
    const f = fakeFetch({ [STATUSES_API]: () => json(JSON.stringify(DOTEY)) });
    const { parse } = await fetchFeedDocument('rsshub://twitter/user/dotey', f);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(STATUSES_API, expect.anything());
    expect((await parse()).items.some(item => item.title.startsWith('转推'))).toBe(false);
    await fetchFeedDocument('rsshub://x/user/Dotey', f);
    expect(f).toHaveBeenLastCalledWith(STATUSES_API, expect.anything());
  });

  it('账号没了：原样把 404 交给拉取侧记错误', async () => {
    const f = fakeFetch({});
    const { res } = await fetchFeedDocument('https://x.com/dotey', f);
    expect(res.status).toBe(404);
  });
});

describe('parseXStatuses', () => {
  const parsed = parseXStatuses(DOTEY, 'dotey');
  const byGuid = (guid: string, feed = parsed) => feed.items.find(item => item.guid === guid);

  it('源名「名字 (@handle)」、主页 x.com/<handle>；guid 形如 x:<id>', () => {
    expect(parsed.title).toBe('宝玉 (@dotey)');
    expect(parsed.siteUrl).toBe('https://x.com/dotey');
    expect(parsed.items.length).toBeGreaterThan(0);
    expect(parsed.items.every(item => /^x:\d+$/.test(item.guid))).toBe(true);
  });

  it('转推默认跳过；reposts 打开才带上，标题前缀「转推 @原作者：」，link 指原推文', () => {
    expect(byGuid('x:2124648451518738686')).toBeUndefined();
    const withReposts = parseXStatuses(DOTEY, 'dotey', { reposts: true });
    const repost = byGuid('x:2124648451518738686', withReposts)!;
    expect(repost.title.startsWith('转推 @kingluffywang：布伦南')).toBe(true);
    expect(repost.link).toBe('https://x.com/kingluffywang/status/2124648451518738686');
    // 源名仍取账号本人，不被排在前面的转推带偏
    expect(withReposts.title).toBe('宝玉 (@dotey)');
  });

  it('回复别人的单条跳过', () => {
    expect(byGuid('x:2124574720628531999')).toBeUndefined();
  });

  it('串推合成一条：guid / link 取第一条，正文按顺序含每一条', () => {
    const thread = byGuid('x:2124603209394078089')!;
    expect(thread.link).toBe('https://x.com/dotey/status/2124603209394078089');
    expect(thread.title).toBe('Agent 说“验证完了”，怎么才能真的信它？');
    expect(byGuid('x:2124638072981643530')).toBeUndefined();
    const html = thread.contentHtml!;
    expect(html).toContain('Agent 说“验证完了”');
    expect(html).toContain('谢谢 yangyi 补充');
    expect(html.indexOf('Agent 说“验证完了”')).toBeLessThan(html.indexOf('谢谢 yangyi 补充'));
  });

  it('三条的串推也全在（OpenAI 样本）', () => {
    const feed = parseXStatuses(OPENAI, 'OpenAI');
    expect(feed.title).toBe('OpenAI (@OpenAI)');
    const thread = feed.items.find(item => item.guid === 'x:2120216592395174382')!;
    const texts = OPENAI.results[1].statuses.map((s: { text: string }) => s.text.split('\n')[0].slice(0, 20));
    for (const text of texts) expect(thread.contentHtml).toContain(text);
  });

  it('图片写成 img；视频放缩略图 + 回推文看视频的链接；引用推文进 blockquote', () => {
    const photo = byGuid('x:2124606755569090997')!;
    expect(photo.contentHtml).toContain('<img src="https://pbs.twimg.com/media/HXweg6AWMAAyNVd.jpg?name=orig"');

    const video = byGuid('x:2124052093971624234')!;
    expect(video.contentHtml).toContain('amplify_video_thumb/2124051685551058944');
    expect(video.contentHtml).toContain('<a href="https://x.com/dotey/status/2124052093971624234">查看视频</a>');
    expect(video.contentHtml).not.toContain('.mp4');

    const quoting = byGuid('x:2124756676607627434')!;
    expect(quoting.contentHtml).toMatch(/<blockquote>[\s\S]*<strong>[\s\S]*<\/blockquote>/);
  });

  it('长推正文完整；标题取第一行、截到 80 字', () => {
    const long = byGuid('x:2124756676607627434')!;
    const source = DOTEY.results[0].text as string;
    const lastLine = source.trim().split('\n').filter(Boolean).pop()!.trim().slice(0, 15);
    expect(long.contentHtml).toContain(lastLine);
    expect(long.title.length).toBeLessThanOrEqual(81);
  });

  it('正文按纯文本转义，<script> 之类不会当标签；纯图推文标题兜底「图片」', () => {
    const feed = parseXStatuses({
      code: 200,
      results: [
        {
          type: 'status', id: '1', url: 'https://x.com/dotey/status/1',
          text: '<script>alert(1)</script> <b>粗</b> & 更多', author: { screen_name: 'dotey', name: '宝玉' },
          created_timestamp: 1795248456,
        },
        {
          type: 'status', id: '2', url: 'https://x.com/dotey/status/2', text: '',
          author: { screen_name: 'dotey', name: '宝玉' },
          media: { all: [{ type: 'photo', url: 'https://pbs.twimg.com/media/A.jpg' }] },
        },
      ],
    }, 'dotey');
    const [script, photoOnly] = feed.items;
    expect(script.contentHtml).not.toContain('<script');
    expect(script.contentHtml).not.toContain('<b>');
    expect(script.contentHtml).toContain('&lt;script&gt;');
    expect(script.title).toBe('<script>alert(1)</script> <b>粗</b> & 更多');
    expect(script.publishedAt).toBe(1795248456 * 1000);
    expect(photoOnly.title).toBe('图片');
  });

  it('接口说不行（code 不是 200）：抛错交给拉取侧', () => {
    expect(() => parseXStatuses(JSON.parse(NOT_FOUND), 'nobody')).toThrow(PlatformFeedError);
  });
});
