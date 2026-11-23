/**
 * podcast.test.ts — 播客适配器（BEV-250）
 *
 * 覆盖：① 链接分流（isPodcastUrl / isUnsupportedPodcastUrl，纯函数）；
 *       ② 小宇宙 / Fireside-RSS 适配器的解析逻辑（mock fetchText，不联网）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// mock 网络层：解析逻辑用样本字符串驱动，封面抓取一律跳过
vi.mock('../podcast/util', async (orig) => {
  const actual = await orig<typeof import('../podcast/util')>();
  return {
    ...actual,
    fetchText: vi.fn(),
    fetchImageAsBase64: vi.fn(async () => null),
  };
});

import { fetchText } from '../podcast/util';
import { isPodcastUrl, isUnsupportedPodcastUrl, probeMediaEpisode, resolvePodcastEpisode } from '../podcast';
import { htmlToPlainText } from '../podcast/util';

const mockFetchText = fetchText as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => mockFetchText.mockReset());

describe('链接分流', () => {
  it('小宇宙单集 / 晚点(Fireside vanity) / RSS feed → 命中播客', () => {
    expect(isPodcastUrl('https://www.xiaoyuzhoufm.com/episode/670a025626fe2954b1a092f3')).toBe(true);
    expect(isPodcastUrl('https://podcast.latepost.com/169')).toBe(true);
    expect(isPodcastUrl('https://feeds.fireside.fm/latetalk/rss')).toBe(true);
  });

  it('普通文章链接 → 不命中（回落文章导入）', () => {
    expect(isPodcastUrl('https://example.com/some-article')).toBe(false);
    expect(isPodcastUrl('https://mp.weixin.qq.com/s/abc')).toBe(false);
  });

  it('Apple / Spotify → 已知但暂不支持', () => {
    expect(isUnsupportedPodcastUrl('https://podcasts.apple.com/cn/podcast/x/id123')).toBe(true);
    expect(isUnsupportedPodcastUrl('https://open.spotify.com/episode/abc')).toBe(true);
    expect(isPodcastUrl('https://podcasts.apple.com/cn/podcast/x/id123')).toBe(false);
  });

  it('暂不支持来源 → resolvePodcastEpisode 抛 UNSUPPORTED_PODCAST_SOURCE', async () => {
    await expect(resolvePodcastEpisode('https://open.spotify.com/episode/abc')).rejects.toThrow(
      'UNSUPPORTED_PODCAST_SOURCE',
    );
  });
});

describe('小宇宙适配器', () => {
  const xyzHtml = `<!doctype html><html><head>
    <meta property="og:audio" content="https://media.xyzcdn.net/fallback.m4a"/>
    <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          episode: {
            title: 'E33 财富规划',
            duration: 1285,
            image: 'https://image.xyzcdn.net/cover.png',
            enclosure: { url: 'https://media.xyzcdn.net/real.m4a' },
            media: { source: { mode: 'PUBLIC', url: 'https://media.xyzcdn.net/real.m4a' } },
            isPrivateMedia: false,
            payType: 'FREE',
            podcast: { title: '投资ABC' },
          },
        },
      },
    })}</script></head><body></body></html>`;

  it('从 __NEXT_DATA__ 解析音频直链 + 标题 + 时长 + 节目名', async () => {
    mockFetchText.mockResolvedValue(xyzHtml);
    const ep = await resolvePodcastEpisode('https://www.xiaoyuzhoufm.com/episode/670a025626fe2954b1a092f3');
    expect(ep.audioUrl).toBe('https://media.xyzcdn.net/real.m4a');
    expect(ep.title).toBe('E33 财富规划');
    expect(ep.durationMs).toBe(1285 * 1000);
    expect(ep.podcastName).toBe('投资ABC');
    expect(ep.episodeUrl).toContain('/episode/');
  });

  it('付费 / 私密单集 → 抛 XIAOYUZHOU_PRIVATE_MEDIA', async () => {
    const paid = xyzHtml.replace('"payType":"FREE"', '"payType":"PAID"');
    mockFetchText.mockResolvedValue(paid);
    await expect(
      resolvePodcastEpisode('https://www.xiaoyuzhoufm.com/episode/abc123'),
    ).rejects.toThrow('XIAOYUZHOU_PRIVATE_MEDIA');
  });
});

describe('Fireside / 标准 RSS 适配器', () => {
  const pageHtml = `<!doctype html><html><head>
    <link rel="alternate" type="application/rss+xml" href="https://feeds.fireside.fm/latetalk/rss"/>
    </head><body></body></html>`;

  const rssXml = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
    <channel>
      <title>晚点聊 LateTalk</title>
      <itunes:image href="https://assets.fireside.fm/channel.jpg"/>
      <item>
        <title>169 嘉宾周楠</title>
        <link>https://podcast.latepost.com/169</link>
        <itunes:duration>1:39:15</itunes:duration>
        <enclosure url="https://aphid.fireside.fm/d/x/y/169.mp3" length="95285079" type="audio/mpeg"/>
        <itunes:image href="https://assets.fireside.fm/ep169.jpg"/>
      </item>
      <item>
        <title>168 另一期</title>
        <link>https://podcast.latepost.com/168</link>
        <enclosure url="https://aphid.fireside.fm/d/x/y/168.mp3" type="audio/mpeg"/>
      </item>
    </channel></rss>`;

  it('单集页 → 找 RSS → 按 link 路径匹配对应 item', async () => {
    // resolve() 顺序调用 fetchText：① 单集页 HTML ② RSS XML
    mockFetchText.mockResolvedValueOnce(pageHtml).mockResolvedValueOnce(rssXml);
    const ep = await resolvePodcastEpisode('https://podcast.latepost.com/169');
    expect(ep.audioUrl).toBe('https://aphid.fireside.fm/d/x/y/169.mp3');
    expect(ep.title).toBe('169 嘉宾周楠');
    expect(ep.podcastName).toBe('晚点聊 LateTalk');
    expect(ep.durationMs).toBe((1 * 3600 + 39 * 60 + 15) * 1000);
  });

  it('直接 RSS feed 链接 → 取最新一期（首个 item）', async () => {
    mockFetchText.mockResolvedValue(rssXml);
    const ep = await resolvePodcastEpisode('https://feeds.fireside.fm/latetalk/rss');
    expect(ep.audioUrl).toBe('https://aphid.fireside.fm/d/x/y/169.mp3');
    expect(ep.title).toBe('169 嘉宾周楠');
  });

  it('RSS 中找不到该单集 → 抛 RSS_EPISODE_NOT_FOUND', async () => {
    mockFetchText.mockResolvedValueOnce(pageHtml).mockResolvedValueOnce(rssXml);
    await expect(resolvePodcastEpisode('https://podcast.latepost.com/999')).rejects.toThrow(
      'RSS_EPISODE_NOT_FOUND',
    );
  });
});

describe('通用探测（不认识的站点）', () => {
  const PAGE = 'https://radio.example.org/shows/42';

  it('页面只有一个 <audio>（<source> 子元素）→ 当音视频，带标题与简介', async () => {
    mockFetchText.mockResolvedValueOnce(`<html><head>
      <title>站内标题</title>
      <meta property="og:title" content="第 42 期 慢慢聊"/>
      <meta property="og:site_name" content="慢电台"/>
      <meta property="og:description" content="00:00 开场&#10;04:25 正题"/>
      </head><body><audio controls><source src="/media/42.mp3" type="audio/mpeg"/><source src="/media/42.ogg"/></audio></body></html>`);
    const ep = await probeMediaEpisode(PAGE);
    expect(ep?.audioUrl).toBe('https://radio.example.org/media/42.mp3');
    expect(ep?.title).toBe('第 42 期 慢慢聊');
    expect(ep?.podcastName).toBe('慢电台');
    expect(ep?.episodeUrl).toBe(PAGE);
    expect(ep?.description).toContain('04:25 正题');
    expect(mockFetchText).toHaveBeenCalledTimes(1);
  });

  it('页面没有媒体标签、有 RSS → RSS 里按页面路径匹配本集取 enclosure 与简介', async () => {
    mockFetchText
      .mockResolvedValueOnce(`<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"/></head><body></body></html>`)
      .mockResolvedValueOnce(`<?xml version="1.0"?>
        <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
        <channel><title>慢电台</title>
          <item><title>第 43 期</title><link>https://radio.example.org/shows/43</link>
            <enclosure url="https://cdn.example.org/43.mp3" type="audio/mpeg"/></item>
          <item><title>第 42 期</title><link>https://radio.example.org/shows/42/</link>
            <content:encoded><![CDATA[<p>本期话题</p><p>04:25 正题<br/>1:02:10 收尾</p>]]></content:encoded>
            <enclosure url="https://cdn.example.org/42.mp3" type="audio/mpeg"/></item>
        </channel></rss>`);
    const ep = await probeMediaEpisode(PAGE);
    expect(ep?.audioUrl).toBe('https://cdn.example.org/42.mp3');
    expect(ep?.title).toBe('第 42 期');
    expect(ep?.podcastName).toBe('慢电台');
    expect(ep?.description).toBe('本期话题\n\n04:25 正题\n1:02:10 收尾');
  });

  it('零个候选（没有媒体也没有 RSS）→ null，回落文章导入', async () => {
    mockFetchText.mockResolvedValueOnce('<html><body><p>一篇普通文章</p></body></html>');
    expect(await probeMediaEpisode(PAGE)).toBeNull();
  });

  it('多个媒体候选 → null（不替用户挑）', async () => {
    mockFetchText.mockResolvedValueOnce(`<html><body>
      <audio src="https://cdn.example.org/a.mp3"></audio>
      <video src="https://cdn.example.org/b.mp4"></video></body></html>`);
    expect(await probeMediaEpisode(PAGE)).toBeNull();
  });

  it('RSS 里对不上本集 → null', async () => {
    mockFetchText
      .mockResolvedValueOnce('<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"/></head></html>')
      .mockResolvedValueOnce(`<rss><channel><title>x</title><item><link>https://radio.example.org/shows/1</link>
        <enclosure url="https://cdn.example.org/1.mp3"/></item></channel></rss>`);
    expect(await probeMediaEpisode(PAGE)).toBeNull();
  });

  it('抓取失败 → null，不抛错', async () => {
    mockFetchText.mockRejectedValueOnce(new Error('HTTP 500'));
    expect(await probeMediaEpisode(PAGE)).toBeNull();
  });

  it('isPodcastUrl 仍只认已知平台（通用探测要联网，不在此列）', () => {
    expect(isPodcastUrl(PAGE)).toBe(false);
  });

  it('resolvePodcastEpisode 对通用链接走探测；探测不出抛 NOT_A_PODCAST', async () => {
    mockFetchText.mockResolvedValueOnce('<html><body><video src="/v.mp4"></video></body></html>');
    await expect(resolvePodcastEpisode(PAGE)).resolves.toMatchObject({ audioUrl: 'https://radio.example.org/v.mp4' });
    mockFetchText.mockResolvedValueOnce('<html><body></body></html>');
    await expect(resolvePodcastEpisode(PAGE)).rejects.toThrow('NOT_A_PODCAST');
  });
});

describe('简介 HTML 转纯文本', () => {
  it('块级元素与 <br> 换行，连续空行压成一个', () => {
    expect(htmlToPlainText('<p>一</p><p></p><p></p><p>二<br>三</p>')).toBe('一\n\n二\n三');
  });
  it('纯文本原样', () => {
    expect(htmlToPlainText('  04:25 正题\n05:00 下一题 ')).toBe('04:25 正题\n05:00 下一题');
  });
});

describe('音频直链（订阅里的单集收进主题后，转写从它重新解析）', () => {
  it('音频文件链接命中，排在 Fireside 前面；网页与音频后缀以外的不算', () => {
    expect(isPodcastUrl('https://cdn.example.com/ep1.mp3')).toBe(true);
    expect(isPodcastUrl('https://traffic.libsyn.com/secure/x/ep.m4a?dest-id=1')).toBe(true);
    expect(isPodcastUrl('https://anchor.fm/s/1/podcast/play/2/https%3A%2F%2Fcdn.example.com%2Fa.m4a')).toBe(true);
    expect(isPodcastUrl('https://example.com/ep1.html')).toBe(false);
  });

  it('解析不联网：音频地址就是来源本身，托管在 fireside.fm 上也不当单集页抓', async () => {
    const url = 'https://media24.fireside.fm/file/fireside-uploads/podcasts/audio/a/ep%20one.mp3';
    const ep = await resolvePodcastEpisode(url);
    expect(ep).toMatchObject({ episodeUrl: url, audioUrl: url, title: 'ep one', podcastName: 'media24.fireside.fm' });
    expect(mockFetchText).not.toHaveBeenCalled();
  });
});
