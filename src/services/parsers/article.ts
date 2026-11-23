import { Readability } from '@mozilla/readability';
import i18n from '@/i18n';
import { appFetch } from '../httpClient';
import { fetchZhihuAnswer, isZhihuAnswerUrl } from '../zhihuFetch';
import { sanitizeArticleHtml } from '../htmlSanitize';
import { clampTitle } from '@/utils/titleUtils';
import { RemotePdfError } from '../remotePdf';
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
  width?: number;
  height?: number;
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

/** 纯文本拼进 HTML 前的转义（推文正文里的 < & 会被当标签解析） */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 推文纯文本按换行拆 <p>（空行丢弃） */
function textToParagraphs(text: string): string {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

// X 图床地址里的 name= 是尺寸参数（small/medium/360x360…），统一升到 large 拿清晰原图
function upgradeXMediaUrl(src: string): string {
  return src.replace(/([?&]name=)[^&]*/, '$1large');
}

function photosToFigures(photos: FxTweetPhoto[]): string {
  return photos
    .filter(p => p.url)
    .map(p => `<figure><img src="${escapeHtml(p.url)}" alt=""></figure>`)
    .join('');
}

// ── X 整页 DOM → 主推文 + 作者连发 ────────────────────────────────────────────

interface XThreadExtract {
  html: string;
  /** 首条推文首行，用来拼标题 */
  firstLine: string;
  handle: string;
  displayName: string;
}

// 形如 /elonmusk 或 /elonmusk/status/123 的站内链接；X 的 handle 限 15 位字母数字下划线
const X_HANDLE_HREF_RE = /^\/([A-Za-z0-9_]{1,15})(?:\/status\/\d+)?(?:[/?#]|$)/;
// 这些一级路径是 X 自己的功能页，不是用户主页，别误当作者
const X_RESERVED_PATHS = new Set(['i', 'home', 'explore', 'search', 'hashtag', 'notifications', 'messages', 'settings', 'compose']);

/** 取链接的站内路径（X 的 href 通常是相对路径，绝对地址也兼容） */
function hrefPath(a: Element): string {
  const href = a.getAttribute('href') ?? '';
  if (!href.startsWith('http')) return href;
  try { return new URL(href).pathname; } catch { return ''; }
}

function extractHandle(article: Element): string {
  for (const a of Array.from(article.querySelectorAll('a[href]'))) {
    const handle = hrefPath(a).match(X_HANDLE_HREF_RE)?.[1];
    if (handle && !X_RESERVED_PATHS.has(handle.toLowerCase())) return handle;
  }
  return '';
}

function extractDisplayName(article: Element, handle: string): string {
  for (const a of Array.from(article.querySelectorAll('a[href]'))) {
    if (hrefPath(a) !== `/${handle}`) continue;
    // 头像链接没有文字；用户名链接的文字后面常连着 @handle，截到 @ 之前
    const text = (a.textContent ?? '').trim();
    if (text && !text.startsWith('@')) return text.split('@')[0].trim();
  }
  return '';
}

function tweetTextOf(article: Element): string {
  const node = article.querySelector('[data-testid="tweetText"]');
  if (!node) return '';
  const clone = node.cloneNode(true) as Element;
  // emoji 在 X 里是 <img alt="🥶">，直接取 textContent 会整个丢掉，先还原成 alt 文字
  clone.querySelectorAll('img[alt]').forEach(img => {
    img.replaceWith(clone.ownerDocument.createTextNode(img.getAttribute('alt') ?? ''));
  });
  // 换行同理，<br> 在 textContent 里不留痕，先显式补出来才能按行拆段
  clone.querySelectorAll('br').forEach(br => {
    br.replaceWith(clone.ownerDocument.createTextNode('\n'));
  });
  return (clone.textContent ?? '').trim();
}

function tweetImagesOf(article: Element): string {
  // 只认图床下的 media 路径，头像（profile_images）和 emoji（svg）天然被排除在外
  return Array.from(article.querySelectorAll('img[src*="pbs.twimg.com/media"]'))
    .map(img => upgradeXMediaUrl(img.getAttribute('src') ?? ''))
    .filter(Boolean)
    .map(src => `<figure><img src="${escapeHtml(src)}" alt=""></figure>`)
    .join('');
}

/**
 * 从插件送来的 X 整页 HTML 里抠出「主推文 + 同作者连发」。
 *
 * 整页直接消毒入库的话，界面文字（「帖子」「发布你的回复」）、路人回复、头像全都成了正文，
 * 所以这里只认推文节点自带的结构化标记。X 的 DOM 不受我们控制，任何一步选不中都返回
 * null 交给上层降级链，绝不让异常穿透成导入失败。
 */
function extractXThreadFromDom(html: string, url: string): XThreadExtract | null {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tagged = Array.from(doc.querySelectorAll('article[data-testid="tweet"]'));
    const articles = tagged.length ? tagged : Array.from(doc.querySelectorAll('article'));
    if (!articles.length) return null;

    // 主推文 = 内含指向 URL 里那条 status ID 的链接的 article；认不出就退化取第一条
    const statusId = url.match(/\/status\/(\d+)/)?.[1] ?? '';
    const mainIndex = statusId
      ? articles.findIndex(a => a.querySelector(`a[href*="/status/${statusId}"]`))
      : -1;
    const start = mainIndex >= 0 ? mainIndex : 0;

    const handle = extractHandle(articles[start]);
    if (!handle) return null;

    // 主推文 + 紧随其后的同作者连发；遇到第一个别人的 article（回复）即停，后面全部丢弃
    const thread: Element[] = [articles[start]];
    for (let i = start + 1; i < articles.length; i++) {
      if (extractHandle(articles[i]) !== handle) break;
      thread.push(articles[i]);
    }

    const parts: string[] = [];
    let firstLine = '';
    for (const article of thread) {
      const text = tweetTextOf(article);
      if (text && !firstLine) firstLine = text.split('\n')[0].trim();
      const body = textToParagraphs(text) + tweetImagesOf(article);
      if (body) parts.push(body);
    }
    // 一条推文文字都没抠到，多半是选择器失配，交给降级链走 API
    if (!firstLine) return null;

    return {
      html: sanitizeArticleHtml(parts.join('<hr>')),
      firstLine,
      handle,
      displayName: extractDisplayName(articles[start], handle) || handle,
    };
  } catch {
    return null;
  }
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
    if (source.type === 'extension') {
      const payload = source.extensionPayload;
      // X 例外：整页消毒会把界面文字和路人回复当正文，单独走推文提取（订阅拼好的成品除外）
      return isXTwitterUrl(payload.url) && !payload.prebuilt
        ? this.parseXFromExtension(payload)
        : this.parseExtensionPayload(payload);
    }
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

  // ── 插件导入的 X 页面：DOM 提取 → fxtwitter → 整页消毒，三级降级 ──────────────

  private async parseXFromExtension(payload: ExtensionPayload): Promise<QuickParseResult> {
    const thread = extractXThreadFromDom(payload.html, payload.url);
    if (thread) {
      return {
        // 标题口径与 parseXTweet 一致：作者名 + 首行
        title: clampTitle(`${thread.displayName}: ${thread.firstLine.slice(0, 60)}`),
        author: `${thread.displayName} (@${thread.handle})`,
        language: 'zh',
        coverData: null,
        toc: [],
        format: 'article',
        rawText: thread.html,
      };
    }
    // DOM 结构变了就退回 API；API 也拿不到（挂了 / 私密推文）再退回整页消毒，导入永不失败
    return this.parseXTweet(payload.url).catch(() => this.parseExtensionPayload(payload));
  }

  // ── 知乎回答 via 隐藏 WebView（过 zse-ck 风控，读 js-initialData）──────────────

  private async parseZhihuAnswer(url: string): Promise<QuickParseResult> {
    const answer = await fetchZhihuAnswer(url);
    const title = answer.title?.trim() || '知乎回答'; // i18n-exception: 落库的标题兜底值，不随界面语言变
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
      throw new Error(`HTTP ${response.status}: ${i18n.t('import:parser.tweetFetchFailed')}`);
    }

    const data: FxTweetResponse = await response.json();

    if (data.code !== 200 || !data.tweet) {
      throw new Error(`fxtwitter: ${data.message ?? i18n.t('import:parser.tweetFailed')}`);
    }

    const { tweet } = data;
    const author = `${tweet.author.name} (@${tweet.author.screen_name})`;

    // Extract text — Twitter Articles store body in tweet.article.content.blocks
    const text = tweet.text?.trim() ?? '';
    const photos = tweet.media?.photos ?? [];
    // 正文按 HTML 落库：文字拆段 + 配图内嵌。只把首图当封面的话，正文里就看不到图了
    let rawText = textToParagraphs(text) + photosToFigures(photos);
    let title = `${tweet.author.name}: ${text.split('\n')[0].trim().slice(0, 60)}`;

    // 长文优先：X 长文的 tweet.text 往往就是那条文章链接本身，不能拿「text 为空」当判据
    const articleBlocks = tweet.article?.content?.blocks ?? [];
    if (tweet.article && articleBlocks.length > 0) {
      rawText = twitterBlocksToHtml(articleBlocks) + photosToFigures(photos);
      title = tweet.article.title || `${tweet.author.name}: ${tweet.article.preview_text ?? ''}`;
    }

    const imageUrl = photos[0]?.url ?? tweet.author.avatar_url ?? '';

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
      rawText: sanitizeArticleHtml(rawText),
    };
  }

  // ── General article via Readability ───────────────────────────────────────

  private async parseArticle(url: string): Promise<QuickParseResult> {
    const response = await appFetch(url, {
      method: 'GET',
      headers: { 'User-Agent': UA },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${i18n.t('import:parser.urlUnreachable', { url })}`);
    }

    // 网址其实指向 PDF：交回 importBook 改走 PDF 导入，不能把二进制当网页正文存下
    // （也兜住服务器把 PDF 报成 text/html、octet-stream 的情况）
    if ((response.headers?.get('content-type') ?? '').toLowerCase().includes('application/pdf')) {
      throw new RemotePdfError(url);
    }
    const html = await response.text();
    if (html.startsWith('%PDF-')) throw new RemotePdfError(url);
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
      try { return new URL(url).hostname; } catch { return '未知文章'; } // i18n-exception: 落库的标题兜底值，不随界面语言变
    })();
    const author   = wechatName || article?.byline || metaAuthor || twCreator || '';
    const language = langAttr.toLowerCase().slice(0, 2) || 'zh';

    if (!rawText && !ogTitle && !twTitle) {
      throw new Error(`READABILITY_FAILED: ${i18n.t('import:parser.readabilityFailed')}`);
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
