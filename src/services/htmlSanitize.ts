import DOMPurify from 'dompurify';

/**
 * 文章 HTML 消毒的**唯一**配置源：ArticleReader（渲染侧兜底）与 zhihuFetch（入库侧把关）
 * 共用同一份白名单——改标签/属性只改这里，两侧永不漂移。
 */
export const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
    'ul', 'ol', 'li',
    'blockquote', 'pre', 'code',
    'figure', 'figcaption', 'img',
    'a', 'abbr', 'cite', 'time',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'div', 'span', 'section', 'article', 'aside',
  ],
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'id', 'target', 'rel', 'width', 'height', 'loading', 'referrerpolicy'],
  FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'button', 'select', 'textarea'],
  // 在 DOMPurify 默认协议白名单（http/https/mailto/tel/... ）基础上补 asset：图片本地化后
  // convertFileSrc 产出的 src 在 macOS 上是 `asset://localhost/<路径>`（Windows 侧是
  // `http://asset.localhost/...`，走 http 分支本就放行），不放行会被消毒成空图。
  ALLOWED_URI_REGEXP:
    /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|asset):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

// 微信图床（mmbiz.qpic.cn）防盗链：拒绝外站 Referer、放行无 Referer。
// 给所有正文图片强制 referrerpolicy="no-referrer"，请求便不带来源，图床返回真图。
// 对非微信图片同样无害，故统一处理。DOMPurify hook 是全局的——收口在本模块加载时
// 注册一次，任何 import 本模块的消毒路径（渲染侧 / 入库侧）都生效，不再依赖
// ArticleReader 先加载的隐式顺序。
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'IMG') {
    node.setAttribute('referrerpolicy', 'no-referrer');
  }
});

/** 按文章白名单消毒 HTML（入库侧与渲染侧同款口径） */
export function sanitizeArticleHtml(html: string): string {
  return DOMPurify.sanitize(html, PURIFY_CONFIG) as unknown as string;
}
