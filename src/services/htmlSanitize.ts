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
  // style 在白名单里，但只是「允许这个属性存在」——属性值本身由下面的
  // uponSanitizeAttribute hook 逐条声明过滤。style **标签**仍在 FORBID_TAGS：
  // 放行内联排版，不放行任意样式表。
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'id', 'target', 'rel', 'width', 'height', 'loading', 'referrerpolicy', 'style'],
  FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'button', 'select', 'textarea'],
  // 在 DOMPurify 默认协议白名单（http/https/mailto/tel/... ）基础上补 asset：图片本地化后
  // 正文里存的是 localFileUrl 产出的 `asset://localhost/<路径>`，不放行会被消毒成空图。
  // 换壳前 Tauri 的 Windows 版存过 `http://asset.localhost/...`，走 http 分支本就放行。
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

// 微信公众号文章的排版几乎全靠内联 style（对齐、缩进、字号、间距），整个剥掉排版会塌成一坨。
// 但 style 又是最容易夹带私货的地方，所以只放行「排版类」声明：位置/层叠/可见性（position、
// display、float、z-index、opacity、transform 等）会破坏我们自己的布局，颜色系（color、
// background*）会把暗色主题打穿——一律继续剥。
const ALLOWED_CSS_PROPS = new Set([
  'text-align', 'text-indent', 'font-weight', 'font-style', 'font-size', 'line-height',
  'letter-spacing', 'word-break', 'white-space',
  'text-decoration', 'text-decoration-line',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'width', 'height', 'max-width', 'min-width',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-width', 'border-style', 'border-radius',
  'vertical-align',
]);

// 值里出现括号（url() / calc() / 老 IE 的 expression()）、引号、反斜杠转义或 javascript
// 字样，都可能是绕过白名单的载体——这类声明整条丢弃，不做二次解析。
const UNSAFE_CSS_VALUE = /[()"'\\]|javascript/i;

// 病态输入（几十 KB 的 style）过滤后仍可能很长，超过上限就整条属性不要。
const MAX_STYLE_LENGTH = 1000;

/**
 * 过滤单个 style 属性值，只留白名单声明。
 * 解析故意做得很笨：按分号切、取第一个冒号分 property/value，畸形声明直接丢弃、绝不抛异常——
 * 消毒路径上任何异常都会让整篇文章渲染失败，宁可多剥一点。
 */
function filterStyleValue(style: string): string {
  const kept: string[] = [];
  for (const raw of style.split(';')) {
    const decl = raw.trim();
    if (!decl) continue;
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (!value) continue;
    if (!ALLOWED_CSS_PROPS.has(prop)) continue;
    if (UNSAFE_CSS_VALUE.test(value)) continue;
    kept.push(`${prop}: ${value}`);
  }
  const merged = kept.join('; ');
  return merged.length > MAX_STYLE_LENGTH ? '' : merged;
}

// 与上面的 referrerpolicy hook 同理：注册一次，所有消毒路径共享。
// uponSanitizeAttribute 跑在 DOMPurify 自己的属性校验之前，改写 attrValue 即可让重组后的
// 值继续走完常规校验；过滤后没剩下任何声明就把整个属性摘掉，别留个空 style。
DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName !== 'style') return;
  const filtered = filterStyleValue(data.attrValue);
  if (!filtered) {
    data.keepAttr = false;
    return;
  }
  data.attrValue = filtered;
});

/** 按文章白名单消毒 HTML（入库侧与渲染侧同款口径） */
export function sanitizeArticleHtml(html: string): string {
  return DOMPurify.sanitize(html, PURIFY_CONFIG) as unknown as string;
}
