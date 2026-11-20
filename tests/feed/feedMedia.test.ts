/**
 * 订阅 · 播客音频与 YouTube 简介进正文（不加列，信息放进 content_html）
 *
 * 覆盖：RSS enclosure / media:content / JSON Feed 附件 / Atom rel=enclosure 读出音频，插到正文最前面
 * （过消毒器后仍在）；只有 description 的用「音频链接 + 简介」当正文；非音频附件不算；
 * YouTube 条目的 media:description 转成段落正文与摘要；小宇宙节目页条目带音频、付费单集不带；
 * 阅读面板取音频地址与去掉音频段。固定样本，不联网。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFeed } from '../../src/services/feed/parseFeed';
import { feedAudioUrl, plainTextToParagraphs, stripFeedAudio } from '../../src/services/feed/feedMedia';
import { parseXiaoyuzhouPodcastPage } from '../../src/services/feed/platformFeeds';

const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests/fixtures/feed', name), 'utf-8');

const PODCAST_RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>三五环</title><link>https://35huan.example.com</link>
<item><title>No.1 只有简介</title><link>https://35huan.example.com/1</link><guid>g1</guid>
  <description><![CDATA[<p>本期聊了 <b>AI</b></p>]]></description>
  <enclosure url="https://cdn.example.com/e1.mp3?x=1&amp;y=2" length="100" type="audio/mpeg"/>
  <pubDate>Mon, 10 Nov 2026 08:00:00 +0800</pubDate></item>
<item><title>No.2 有全文</title><guid>g2</guid>
  <description>摘要</description>
  <content:encoded><![CDATA[<p>完整 shownotes</p>]]></content:encoded>
  <media:content url="https://cdn.example.com/e2.m4a" type="audio/mp4"/></item>
<item><title>No.3 没写 type</title><guid>g3</guid>
  <enclosure url="https://cdn.example.com/e3.mp3" length="0"/></item>
<item><title>普通文章带图片附件</title><guid>g4</guid>
  <description><![CDATA[<p>正文</p>]]></description>
  <enclosure url="https://cdn.example.com/cover.jpg" length="100" type="image/jpeg"/></item>
</channel></rss>`;

describe('播客：音频地址写进正文', () => {
  const items = parseFeed(PODCAST_RSS).items;

  it('enclosure：音频链接在正文最前面，过消毒器后 class 和地址都在', () => {
    const html = items[0].contentHtml!;
    expect(html.startsWith('<p><a class="feed-audio"')).toBe(true);
    expect(feedAudioUrl(html)).toBe('https://cdn.example.com/e1.mp3?x=1&y=2');
    // 原来只有 description：「音频链接 + 简介」当正文，摘要照旧
    expect(html).toContain('<b>AI</b>');
    expect(items[0].summary).toBe('本期聊了 AI');
  });

  it('media:content 也认；有全文的拼在音频后面', () => {
    expect(feedAudioUrl(items[1].contentHtml)).toBe('https://cdn.example.com/e2.m4a');
    expect(items[1].contentHtml).toContain('完整 shownotes');
  });

  it('附件没写 type 时按后缀判断', () => {
    expect(feedAudioUrl(items[2].contentHtml)).toBe('https://cdn.example.com/e3.mp3');
  });

  it('非音频附件不算，普通文章不变（只有 description 的照旧没有正文，打开时现抓全文）', () => {
    expect(items[3].contentHtml).toBeNull();
    expect(items[3].summary).toBe('正文');
    expect(feedAudioUrl(items[3].contentHtml)).toBeNull();
  });

  it('JSON Feed 附件与 Atom rel=enclosure', () => {
    const json = JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1', title: 'J',
      items: [{ id: '1', title: 'ep', content_text: '简介', attachments: [{ url: 'https://cdn.example.com/j.mp3', mime_type: 'audio/mpeg' }] }],
    });
    expect(feedAudioUrl(parseFeed(json).items[0].contentHtml)).toBe('https://cdn.example.com/j.mp3');

    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><id>a</id><updated>2026-11-01T00:00:00Z</updated>
      <entry><id>e1</id><title>ep</title><updated>2026-11-01T00:00:00Z</updated><summary>简介</summary>
      <link rel="alternate" href="https://a.example.com/1"/><link rel="enclosure" type="audio/mpeg" href="https://cdn.example.com/a.mp3"/></entry></feed>`;
    expect(feedAudioUrl(parseFeed(atom).items[0].contentHtml)).toBe('https://cdn.example.com/a.mp3');
  });

  it('阅读面板：去掉音频那一段，剩下的正文照常显示', () => {
    expect(stripFeedAudio(items[0].contentHtml!)).toBe('<p>本期聊了 <b>AI</b></p>');
    expect(stripFeedAudio('<p>正文</p>')).toBe('<p>正文</p>');
  });
});

describe('YouTube：视频简介当正文', () => {
  const parsed = parseFeed(fixture('youtube-uploads.xml'));

  it('media:description 转成段落正文，网址变链接、尖括号转义；摘要也有', () => {
    const [first] = parsed.items;
    expect(first.contentHtml).toContain('<p>Guest bio and links.</p>');
    expect(first.contentHtml).toContain('&lt;outline&gt;');
    expect(first.contentHtml).not.toContain('feed-audio');
    expect(first.summary).toContain('Guest bio and links.');
  });

  it('简介为空的视频：没有正文（阅读面板只放播放器，不现抓全文）', () => {
    expect(parsed.items[1].contentHtml).toBeNull();
  });

  it('纯文本转段落', () => {
    expect(plainTextToParagraphs('a\n\nsee https://x.com/a?b=1 now'))
      .toBe('<p>a</p><p>see <a href="https://x.com/a?b=1">https://x.com/a?b=1</a> now</p>');
  });
});

describe('小宇宙节目页：条目带音频', () => {
  const parsed = parseXiaoyuzhouPodcastPage(fixture('xiaoyuzhou-podcast.html'), 'https://www.xiaoyuzhoufm.com/podcast/5e5c52c9418a84a04625e6cc');

  it('免费单集带音频链接，付费 / 私密单集不带', () => {
    expect(feedAudioUrl(parsed.items[0].contentHtml))
      .toBe('https://media.xyzcdn.net/5e5c52c9418a84a04625e6cc/lpPyvjuLkuqNz52ibYdQPWIFXDdp.mp3');
    expect(feedAudioUrl(parsed.items[1].contentHtml)).toBeNull();
  });
});
