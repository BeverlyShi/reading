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
import { isPodcastUrl, isUnsupportedPodcastUrl, resolvePodcastEpisode } from '../podcast';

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
