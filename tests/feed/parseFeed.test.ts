/**
 * 收件箱 · feed 解析
 *
 * 覆盖：
 *   - RSS 2.0 / Atom / JSON Feed 三种格式抹平成同一结构（标题、链接、时间、正文）
 *   - guid 缺失退化为 link 归一化哈希（去 utm_* / hash / 尾斜杠后同一篇算同一条）
 *   - 日期解析不出来给 null，不抛；摘要一律纯文本且 ≤ 300 字
 *   - 畸形输入抛错，由拉取侧接住
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { parseFeed, normalizeLink, hashString, toSummary } from '@reading/core/feeds/parseFeed';

const fixture = (name: string) =>
  readFileSync(resolve(process.cwd(), 'tests/fixtures/feed', name), 'utf-8');

describe('parseFeed · RSS 2.0', () => {
  const feed = parseFeed(fixture('rss2.xml'));

  it('抹平成统一结构：标题、站点地址、条目数', () => {
    expect(feed.title).toBe('灯下漫笔');
    expect(feed.siteUrl).toBe('https://dengxia.example.com');
    expect(feed.items).toHaveLength(3);
  });

  it('第一条：guid / link / 发布时间 / 正文', () => {
    const item = feed.items[0];
    expect(item.guid).toBe('dengxia-0001');
    expect(item.title).toBe('为什么我们记不住读过的书');
    expect(item.link).toContain('/posts/why-we-forget');
    expect(item.publishedAt).toBe(Date.parse('Tue, 09 Sep 2026 08:30:00 GMT'));
    // content:encoded 原样进 contentHtml：消毒在入库那一步（repo.insertItemsIgnore，见 feedRepo / feedServiceSanitize 的测试）
    expect(item.contentHtml).toContain('<p>');
  });

  it('摘要是纯文本、超长截到 300 字加省略号', () => {
    const summary = feed.items[0].summary!;
    expect(summary).not.toContain('<');
    expect(summary.endsWith('…')).toBe(true);
    expect(summary.length).toBe(301);
  });

  it('缺 guid 的条目用 link 归一化后的哈希兜底', () => {
    const item = feed.items[1];
    expect(item.guid).toBe(`link:${hashString('https://dengxia.example.com/posts/no-guid')}`);
  });

  it('日期是坏的不抛，publishedAt 给 null', () => {
    const item = feed.items[2];
    expect(item.publishedAt).toBeNull();
    expect(item.title).toBe('日期是坏的一条');
  });
});

describe('parseFeed · Atom', () => {
  const feed = parseFeed(fixture('atom.xml'));

  it('取 rel=alternate 的链接，不取 rel=self', () => {
    expect(feed.title).toBe('山雨工作室');
    expect(feed.siteUrl).toBe('https://shanyu.example.org/');
    expect(feed.items[0].link).toBe('https://shanyu.example.org/2026/09/tools');
  });

  it('published 优先，缺了退回 updated', () => {
    expect(feed.items[0].publishedAt).toBe(Date.parse('2026-09-09T09:15:00Z'));
    expect(feed.items[1].publishedAt).toBe(Date.parse('2026-09-08T07:00:00Z'));
  });

  it('entry.id 直接当 guid', () => {
    expect(feed.items[0].guid).toBe('urn:uuid:shanyu-entry-1');
  });
});

describe('parseFeed · JSON Feed', () => {
  const feed = parseFeed(fixture('jsonfeed.json'));

  it('id / url / date_published 各就各位', () => {
    expect(feed.title).toBe('近观');
    expect(feed.siteUrl).toBe('https://jinguan.example.net');
    expect(feed.items[0].guid).toBe('jinguan-2026-09-09');
    expect(feed.items[0].link).toBe('https://jinguan.example.net/2026/09/09/reading-machines');
    expect(feed.items[0].publishedAt).toBe(Date.parse('2026-09-09T02:00:00Z'));
  });

  it('没有 summary 时从正文里截一句', () => {
    expect(feed.items[1].summary).toBe('摘要缺席时，列表页那一句从正文里截。');
  });
});

describe('parseFeed · 容错', () => {
  it('不是 feed 的东西抛错（由拉取侧记进 last_error）', () => {
    expect(() => parseFeed('<not-a-feed></not-a-feed>')).toThrow();
  });
});

describe('parseFeed · HTML 实体', () => {
  it('Atom 的 type="html" CDATA 标题里的实体被解码，feed 级标题也一样', () => {
    const feed = parseFeed(`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title type="html"><![CDATA[The Verge&#8217;s feed]]></title>
  <id>urn:verge</id>
  <updated>2026-09-09T09:15:00Z</updated>
  <entry>
    <title type="html"><![CDATA[The Verge&#8217;s guide]]></title>
    <id>urn:verge:1</id>
    <link rel="alternate" href="https://verge.example.com/1"/>
    <updated>2026-09-09T09:15:00Z</updated>
  </entry>
</feed>`);
    expect(feed.title).toBe('The Verge’s feed');
    expect(feed.items[0].title).toBe('The Verge’s guide');
  });

  it('RSS 双重转义的标题、摘要与 feed 级标题都解到底', () => {
    const feed = parseFeed(`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>Bob&amp;#8217;s blog</title>
    <link>https://bob.example.com</link>
    <description>x</description>
    <item>
      <title>A&amp;#8217;s</title>
      <link>https://bob.example.com/1</link>
      <description>D&amp;#8217;s</description>
    </item>
  </channel>
</rss>`);
    expect(feed.title).toBe('Bob’s blog');
    expect(feed.items[0].title).toBe('A’s');
    expect(feed.items[0].summary).toBe('D’s');
  });
});

describe('link 归一化', () => {
  it('去 utm_* / 去 hash / 去尾斜杠后，同一篇文章算同一条', () => {
    const canonical = 'https://a.example.com/posts/1';
    expect(normalizeLink('https://a.example.com/posts/1?utm_source=rss&utm_medium=feed')).toBe(canonical);
    expect(normalizeLink('https://a.example.com/posts/1#comments')).toBe(canonical);
    expect(normalizeLink('https://a.example.com/posts/1/')).toBe(canonical);
  });

  it('保留非跟踪参数', () => {
    expect(normalizeLink('https://a.example.com/p?id=7&utm_campaign=x')).toBe('https://a.example.com/p?id=7');
  });
});

describe('摘要截断', () => {
  it('空正文给 null', () => {
    expect(toSummary('')).toBeNull();
    expect(toSummary('<p> </p>')).toBeNull();
    expect(toSummary(null)).toBeNull();
  });

  it('短文本原样返回，标签与多余空白剥掉', () => {
    expect(toSummary('<p>一句话  摘要</p>')).toBe('一句话 摘要');
  });

  it('字面的 \\n 转义序列当空白折掉，不原样显示在列表里', () => {
    expect(toSummary('第一段\\n\\n第二段')).toBe('第一段 第二段');
    expect(toSummary('<p>标题\\r\\n正文\\t结尾</p>')).toBe('标题 正文 结尾');
    expect(toSummary('真换行\n也一样')).toBe('真换行 也一样');
  });
});
