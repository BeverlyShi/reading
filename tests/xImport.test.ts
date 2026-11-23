/**
 * X/Twitter 导入 · 正文提纯
 *
 * 覆盖：
 *   - 插件导入 X 页：只留主推文 + 同作者连发，界面文字 / 路人回复 / 头像全部剔除，配图升到 large
 *   - 降级链：DOM 选不中 → fxtwitter API → 整页消毒兜底，导入永不失败
 *   - parseXTweet：正文内嵌配图，文字转义
 *   - 非 X 的插件导入不受影响
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── httpClient mock（parseXTweet 走 appFetch）─────────────────────────────────
const mockAppFetch = vi.fn();
vi.mock('../src/services/httpClient', () => ({
  appFetch: (...args: unknown[]) => mockAppFetch(...args),
}));

import { ArticleParser } from '../src/services/parsers/article';
import type { ExtensionPayload, ParseSource } from '../src/services/parsers/base';

const TWEET_URL = 'https://x.com/alice/status/1234567890';

// 简化的 X 页面：界面文字 + 主推文（含头像、emoji、两张配图）+ 同作者连发 + 路人回复
const X_PAGE_HTML = `
<div>
  <nav><span>帖子</span><span>对话</span></nav>
  <article data-testid="tweet">
    <a href="/alice"><img src="https://pbs.twimg.com/profile_images/999/alice_normal.jpg" alt=""></a>
    <a href="/alice"><span>爱丽丝</span><span>@alice</span></a>
    <a href="/alice/status/1234567890"><time>1小时</time></a>
    <div data-testid="tweetText">
      <span>主推文第一行</span><br><span>主推文第二行</span><img src="https://abs.twimg.com/emoji/1f976.svg" alt="🥶">
    </div>
    <img src="https://pbs.twimg.com/media/AAA?format=jpg&amp;name=small" alt="">
    <img src="https://pbs.twimg.com/media/BBB?format=jpg&amp;name=360x360" alt="">
  </article>
  <article data-testid="tweet">
    <a href="/alice"><img src="https://pbs.twimg.com/profile_images/999/alice_normal.jpg" alt=""></a>
    <a href="/alice"><span>爱丽丝</span><span>@alice</span></a>
    <a href="/alice/status/1234567891"><time>1小时</time></a>
    <div data-testid="tweetText"><span>连发第二条</span></div>
  </article>
  <article data-testid="tweet">
    <a href="/bob"><img src="https://pbs.twimg.com/profile_images/888/bob_normal.jpg" alt=""></a>
    <a href="/bob"><span>鲍勃</span><span>@bob</span></a>
    <div data-testid="tweetText"><span>路人回复不该进正文</span></div>
  </article>
  <div><span>发布你的回复</span></div>
</div>`;

function extSource(patch: Partial<ExtensionPayload> = {}): ParseSource {
  const payload: ExtensionPayload = {
    url: TWEET_URL,
    title: '爱丽丝 在 X 上',
    html: X_PAGE_HTML,
    siteName: 'X',
    ...patch,
  };
  return { type: 'extension', path: payload.url, extensionPayload: payload };
}

function fxResponse(tweet: Record<string, unknown>): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 200, message: 'OK', tweet }),
    blob: async () => new Blob(),
  } as unknown as Response;
}

const parser = new ArticleParser();

beforeEach(() => {
  vi.clearAllMocks();
});

describe('插件导入 X 页 · DOM 提取', () => {
  it('剔除界面文字与路人回复，保留主推文和同作者连发', async () => {
    const r = await parser.quickParse(extSource());

    expect(mockAppFetch).not.toHaveBeenCalled();
    expect(r.rawText).not.toContain('帖子');
    expect(r.rawText).not.toContain('对话');
    expect(r.rawText).not.toContain('发布你的回复');
    expect(r.rawText).not.toContain('路人回复不该进正文');

    expect(r.rawText).toContain('主推文第一行');
    expect(r.rawText).toContain('主推文第二行');
    expect(r.rawText).toContain('连发第二条');
    expect(r.rawText!.indexOf('主推文第一行')).toBeLessThan(r.rawText!.indexOf('连发第二条'));

    expect(r.author).toBe('爱丽丝 (@alice)');
    expect(r.title).toBe('爱丽丝: 主推文第一行');
    expect(r.format).toBe('article');
  });

  it('配图升到 large，头像与 emoji 图不进正文', async () => {
    const r = await parser.quickParse(extSource());

    expect(r.rawText).toContain('https://pbs.twimg.com/media/AAA?format=jpg&amp;name=large');
    expect(r.rawText).toContain('https://pbs.twimg.com/media/BBB?format=jpg&amp;name=large');
    expect(r.rawText).not.toContain('name=small');
    expect(r.rawText).not.toContain('name=360x360');
    expect(r.rawText).not.toContain('profile_images');
    expect(r.rawText).not.toContain('emoji');
    expect(r.rawText).toContain('<figure>');
    // emoji 的 alt 文字仍留在正文里
    expect(r.rawText).toContain('🥶');
  });
});

describe('插件导入 X 页 · 降级链', () => {
  const NO_ARTICLE_HTML = '<div><span>帖子</span><div>整页没有 article 节点</div></div>';

  it('DOM 选不中 → 退回 fxtwitter API', async () => {
    mockAppFetch.mockResolvedValueOnce(
      fxResponse({
        text: 'API 兜底正文',
        lang: 'zh',
        author: { name: '爱丽丝', screen_name: 'alice', avatar_url: '' },
      }),
    );

    const r = await parser.quickParse(extSource({ html: NO_ARTICLE_HTML }));

    expect(mockAppFetch).toHaveBeenCalledWith(
      'https://api.fxtwitter.com/alice/status/1234567890',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(r.rawText).toContain('<p>API 兜底正文</p>');
    expect(r.rawText).not.toContain('整页没有 article 节点');
    expect(r.author).toBe('爱丽丝 (@alice)');
  });

  it('API 也失败 → 兜底为整页消毒，导入不失败', async () => {
    mockAppFetch.mockRejectedValue(new Error('network down'));

    const r = await parser.quickParse(extSource({ html: NO_ARTICLE_HTML }));

    // 杂质回来了，证明兜底生效
    expect(r.rawText).toContain('整页没有 article 节点');
    expect(r.rawText).toContain('帖子');
    expect(r.author).toBe('X');
  });
});

describe('parseXTweet · 正文内嵌配图', () => {
  it('rawText 是 HTML，两张配图各一个 figure，特殊字符被转义', async () => {
    mockAppFetch.mockResolvedValueOnce(
      fxResponse({
        text: '<script>alert(1)</script> & 折行\n第二段',
        lang: 'en',
        author: { name: 'Alice', screen_name: 'alice', avatar_url: '' },
        media: {
          photos: [
            { url: 'https://pbs.twimg.com/media/AAA?name=large', width: 1200, height: 800 },
            { url: 'https://pbs.twimg.com/media/BBB?name=large', width: 900, height: 600 },
          ],
        },
      }),
    );
    // 封面下载：第二次 appFetch 直接失败，coverData 落 null（不影响正文断言）
    mockAppFetch.mockRejectedValueOnce(new Error('no cover'));

    const r = await parser.quickParse({ type: 'path', path: TWEET_URL });

    expect(r.rawText!.match(/<figure><img/g)).toHaveLength(2);
    expect(r.rawText).toContain('AAA?name=large');
    expect(r.rawText).toContain('BBB?name=large');
    expect(r.rawText).toContain('<p>第二段</p>');
    // 推文文字里的标签是纯文本，转义后原样展示而不是被当标签解析
    expect(r.rawText).not.toContain('<script>');
    expect(r.rawText).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; 折行');
    expect(r.language).toBe('en');
  });
});

describe('parseXTweet · 长文（Twitter Article）', () => {
  const ARTICLE_URL = 'https://x.com/i/article/1999888777';

  function articleTweet() {
    return {
      // 长文的推文正文往往就是那条文章链接本身，不能拿「text 为空」当判据
      text: 'https://t.co/abc123',
      lang: 'zh',
      author: { name: '爱丽丝', screen_name: 'alice', avatar_url: '' },
      article: {
        title: '长文标题',
        preview_text: '预览文字',
        content: {
          blocks: [
            { type: 'header-one', text: '第一章' },
            { type: 'unstyled', text: '长文第一段' },
            { type: 'unordered-list-item', text: '要点甲' },
            { type: 'unordered-list-item', text: '要点乙' },
          ],
        },
      },
    };
  }

  it('推文正文只是链接时，仍走长文分支：标题取长文标题，正文取 blocks', async () => {
    mockAppFetch.mockResolvedValueOnce(fxResponse(articleTweet()));

    const r = await parser.quickParse({ type: 'path', path: ARTICLE_URL });

    expect(r.title).toBe('长文标题');
    expect(r.rawText).toContain('<h1>第一章</h1>');
    expect(r.rawText).toContain('<p>长文第一段</p>');
    expect(r.rawText).toContain('<ul><li>要点甲</li><li>要点乙</li></ul>');
    // 裸链接的推文正文不该是入库正文
    expect(r.rawText).not.toContain('t.co/abc123');
    expect(r.author).toBe('爱丽丝 (@alice)');
  });

  it('article 存在但 blocks 为空 → 退回推文正文那条路', async () => {
    mockAppFetch.mockResolvedValueOnce(
      fxResponse({
        text: '只有一条普通推文',
        lang: 'zh',
        author: { name: '爱丽丝', screen_name: 'alice', avatar_url: '' },
        article: { title: '长文标题', content: { blocks: [] } },
      }),
    );

    const r = await parser.quickParse({ type: 'path', path: TWEET_URL });

    expect(r.title).toBe('爱丽丝: 只有一条普通推文');
    expect(r.rawText).toContain('<p>只有一条普通推文</p>');
  });
});

describe('订阅里拼好的 X 串推（prebuilt）', () => {
  it('正文照单收下：不走 DOM 提取、不打 fxtwitter，串推每一条都在', async () => {
    const html = '<p>第一条</p><hr><p>第二条</p><hr><p>第三条</p>';
    const r = await parser.quickParse(
      extSource({ title: '串推标题', html, siteName: '爱丽丝 (@alice)', prebuilt: true }),
    );

    expect(mockAppFetch).not.toHaveBeenCalled();
    expect(r.title).toBe('串推标题');
    expect(r.author).toBe('爱丽丝 (@alice)');
    expect(r.rawText).toContain('第一条');
    expect(r.rawText).toContain('第三条');
  });
});

describe('非 X 的插件导入', () => {
  it('维持原样：整页消毒后入库', async () => {
    const r = await parser.quickParse(
      extSource({ url: 'https://example.com/a', title: '一篇文章', html: '<h2>小标题</h2><p>正文段落</p>', siteName: '少数派' }),
    );

    expect(mockAppFetch).not.toHaveBeenCalled();
    expect(r.title).toBe('一篇文章');
    expect(r.author).toBe('少数派');
    expect(r.rawText).toContain('<h2>小标题</h2>');
  });
});
