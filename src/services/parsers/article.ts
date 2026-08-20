import { Readability } from '@mozilla/readability';
import { appFetch } from '../httpClient';
import { fetchZhihuAnswer, isZhihuAnswerUrl } from '../zhihuFetch';
import { sanitizeArticleHtml } from '../htmlSanitize';
import { clampTitle } from '@/utils/titleUtils';
import type { BookParser, ExtensionPayload, ParseSource, QuickParseResult, DeepParseResult } from './base';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// ── fxtwitter API types ───────────────────────────────────────────────────────

interface FxTweetAuthor {
  name: string;
  screen_name: string;
  avatar_url: string;
}

interface FxTweetPhoto {
  url: string;
}

interface FxArticleBlock {
  text: string;
  type: string;
}

interface FxArticle {
  title: string;
  preview_text?: string;
  content?: { blocks: FxArticleBlock[] };
}

interface FxTweet {
  text: string;
  lang: string;
  author: FxTweetAuthor;
  media?: { photos?: FxTweetPhoto[] };
  article?: FxArticle;
}

interface FxTweetResponse {
  code: number;
  message: string;
  tweet: FxTweet;
}

// ── helpers ───────────────────────────────────────────────────────────────────

function isXTwitterUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return ['x.com', 'twitter.com', 'www.x.com', 'www.twitter.com'].includes(hostname);
  } catch {
    return false;
  }
}

function toFxTwitterApiUrl(url: string): string {
  const u = new URL(url);
  return `https://api.fxtwitter.com${u.pathname}`;
}

function isWeChatUrl(url: string): boolean {
  try {
    return new URL(url).hostname === 'mp.weixin.qq.com';
  } catch {
    return false;
  }
}

// 微信图文页在交给 Readability 之前需要两处修正（微信靠自己的 JS 完成这些，我们不跑它的 JS）：
//   1. 图片懒加载：真实地址在 data-src，src 为空或占位 → 提升 data-src 到 src，否则正文图全丢
//   2. 正文容器默认 visibility:hidden;opacity:0，靠 JS 解除 → 这里直接清掉，保证正文可见
// 防盗链（mmbiz 图片拒绝外站 Referer）在渲染层用 referrerpolicy="no-referrer" 解决，不在此处。
function preprocessWeChatDoc(doc: Document): void {
  doc.querySelectorAll('img[data-src]').forEach(img => {
    const real = img.getAttribute('data-src');
    if (real && !img.getAttribute('src')?.startsWith('http')) {
      img.setAttribute('src', real);
    }
  });
  const content = doc.querySelector('#js_content');
  if (content instanceof HTMLElement) {
    content.style.visibility = 'visible';
    content.style.opacity = '1';
  }
}

/** 取 HTML 的纯文本长度（插件导入的字数统计，不落库只作展示） */
function htmlTextLength(html: string): number {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body?.textContent ?? '').trim().length;
}

// ── helpers ───────────────────────────────────────────────────────────────────

const DRAFT_TAG_MAP: Record<string, string> = {
  'header-one':   'h1',
  'header-two':   'h2',
  'header-three': 'h3',
  'header-four':  'h4',
  'header-five':  'h5',
  'header-six':   'h6',
  'blockquote':   'blockquote',
  'code-block':   'pre',
  'unstyled':     'p',
};

function twitterBlocksToHtml(blocks: FxArticleBlock[]): string {
  const parts: string[] = [];
  let i = 0;

  while (i < blocks.length) {
    const { type, text } = blocks[i];

    // Skip media placeholders and empty blocks
    if (type === 'atomic' || !text.trim()) { i++; continue; }

    // Group consecutive unordered list items into <ul>
    if (type === 'unordered-list-item') {
      const items: string[] = [];
      while (i < blocks.length && blocks[i].type === 'unordered-list-item') {
        if (blocks[i].text.trim()) items.push(`<li>${blocks[i].text}</li>`);
        i++;
      }
      if (items.length) parts.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Group consecutive ordered list items into <ol>
    if (type === 'ordered-list-item') {
      const items: string[] = [];
      while (i < blocks.length && blocks[i].type === 'ordered-list-item') {
        if (blocks[i].text.trim()) items.push(`<li>${blocks[i].text}</li>`);
        i++;
      }
      if (items.length) parts.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const tag = DRAFT_TAG_MAP[type] ?? 'p';
    if (tag === 'pre') {
      parts.push(`<pre><code>${text}</code></pre>`);
    } else {
      parts.push(`<${tag}>${text}</${tag}>`);
    }

    i++;
  }

  return parts.join('');
}

// ── parser ────────────────────────────────────────────────────────────────────

export class ArticleParser implements BookParser {
  readonly supportedExtensions = [] as const;

  async quickParse(source: ParseSource): Promise<QuickParseResult> {
    // 插件导入：浏览器已在登录态下抽好正文，一律不再回网络抓（本路线的立身之本）
    if (source.type === 'extension') return this.parseExtensionPayload(source.extensionPayload);
    const url = source.path;
    if (isZhihuAnswerUrl(url)) return this.parseZhihuAnswer(url);
    return isXTwitterUrl(url)
      ? this.parseXTweet(url)
      : this.parseArticle(url);
  }

  async deepParse(source: ParseSource): Promise<DeepParseResult> {
    // 插件导入：正文已在手，字数就地算（其余链接类文章沿用 0，字数由索引侧另行统计）
    if (source.type === 'extension') {
      return { totalChars: htmlTextLength(source.extensionPayload.html) };
    }
    return { totalChars: 0 };
  }

  // ── 浏览器插件导入（插件导入批次 1）──────────────────────────────────────────

  private parseExtensionPayload(payload: ExtensionPayload): QuickParseResult {
    return {
      // 正文可能整段被塞进 title（X 短内容尤甚，BEV-300），一律过 clampTitle
      title: clampTitle(payload.title),
      // 站点名比作者名更好认（同微信路径取公众号名的口径）
      author: payload.siteName?.trim() ?? '',
      language: 'zh',
      coverData: null,
      toc: [],
      format: 'article',
      // 入库侧一次把关：与 zhihuFetch 共用 htmlSanitize 的同一份白名单
      rawText: sanitizeArticleHtml(payload.html),
    };
  }

  // ── 知乎回答 via 隐藏 WebView（过 zse-ck 风控，读 js-initialData）──────────────

  private async parseZhihuAnswer(url: string): Promise<QuickParseResult> {
    const answer = await fetchZhihuAnswer(url);
    const title = answer.title?.trim() || '知乎回答';
    return {
      title,
      author: answer.author || '',
      language: answer.language || 'zh',
      coverData: null,
      toc: [],
      format: 'article',
      // 正文为 HTML；bookService 原样存 content_raw，喂 AI 前再剥标签
      rawText: answer.contentHtml,
    };
  }

  // ── X/Twitter via fxtwitter API ────────────────────────────────────────────

  private async parseXTweet(originalUrl: string): Promise<QuickParseResult> {
    const apiUrl = toFxTwitterApiUrl(originalUrl);
    const response = await appFetch(apiUrl, {
      method: 'GET',
      headers: { 'User-Agent': UA },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: 无法获取推文数据`);
    }

    const data: FxTweetResponse = await response.json();

    if (data.code !== 200 || !data.tweet) {
      throw new Error(`fxtwitter: ${data.message ?? '获取推文失败'}`);
    }

    const { tweet } = data;
    const author = `${tweet.author.name} (@${tweet.author.screen_name})`;

    // Extract text — Twitter Articles store body in tweet.article.content.blocks
    let rawText = tweet.text?.trim() ?? '';
    let title = `${tweet.author.name}: ${rawText.split('\n')[0].trim().slice(0, 60)}`;

    if (!rawText && tweet.article) {
      const blocks = tweet.article.content?.blocks ?? [];
      rawText = twitterBlocksToHtml(blocks);
      title = tweet.article.title || `${tweet.author.name}: ${tweet.article.preview_text ?? ''}`;
    }

    const imageUrl = tweet.media?.photos?.[0]?.url ?? tweet.author.avatar_url ?? '';

    let coverData: string | null = null;
    if (imageUrl) {
      coverData = await this.fetchImageAsBase64(imageUrl).catch(() => null);
    }

    return {
      title,
      author,
      language: tweet.lang?.slice(0, 2) || 'zh',
      coverData,
      toc: [],
      format: 'article',
      rawText,
    };
  }

  // ── General article via Readability ───────────────────────────────────────

  private async parseArticle(url: string): Promise<QuickParseResult> {
    const response = await appFetch(url, {
      method: 'GET',
      headers: { 'User-Agent': UA },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: 无法访问 ${url}`);
    }

    const html = await response.text();
    const domParser = new DOMParser();
    const doc = domParser.parseFromString(html, 'text/html');

    const base = doc.createElement('base');
    base.href = url;
    doc.head.prepend(base);

    const isWeChat = isWeChatUrl(url);
    if (isWeChat) preprocessWeChatDoc(doc);

    const ogTitle    = doc.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? '';
    const ogDesc     = doc.querySelector('meta[property="og:description"]')?.getAttribute('content') ?? '';
    const ogImage    = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ?? '';
    const twTitle    = doc.querySelector('meta[name="twitter:title"]')?.getAttribute('content') ?? '';
    const twDesc     = doc.querySelector('meta[name="twitter:description"]')?.getAttribute('content') ?? '';
    const twCreator  = doc.querySelector('meta[name="twitter:creator"]')?.getAttribute('content') ?? '';
    const metaAuthor = doc.querySelector('meta[name="author"]')?.getAttribute('content') ?? '';
    const langAttr   = doc.documentElement.getAttribute('lang') ?? '';
    // 微信优先取公众号名（用户认得），Readability 可能在 parse 时移除该节点，故提前读
    const wechatName = isWeChat ? (doc.querySelector('#js_name')?.textContent?.trim() ?? '') : '';

    const reader = new Readability(doc);
    const article = reader.parse();

    const rawText  = article?.textContent?.trim() || ogDesc || twDesc;
    const rawHtml  = article?.content?.trim() ?? null;
    const title    = article?.title || ogTitle || twTitle || (() => {
      try { return new URL(url).hostname; } catch { return '未知文章'; }
    })();
    const author   = wechatName || article?.byline || metaAuthor || twCreator || '';
    const language = langAttr.toLowerCase().slice(0, 2) || 'zh';

    if (!rawText && !ogTitle && !twTitle) {
      throw new Error('READABILITY_FAILED: 无法提取文章正文，该页面可能需要登录或 JavaScript 渲染');
    }

    let coverData: string | null = null;
    if (ogImage) {
      coverData = await this.fetchImageAsBase64(ogImage).catch(() => null);
    }

    // Store HTML when Readability produces it; AI pipeline strips tags before use
    return {
      title,
      author,
      language,
      coverData,
      toc: [],
      format: 'article',
      rawText: rawHtml || rawText || '',
    };
  }

  // ── shared ────────────────────────────────────────────────────────────────

  private async fetchImageAsBase64(url: string): Promise<string | null> {
    const response = await appFetch(url, { method: 'GET' });
    if (!response.ok) return null;
    const blob = await response.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  }
}
