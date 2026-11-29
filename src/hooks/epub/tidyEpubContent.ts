/**
 * tidyEpubContent — 每一章装进阅读器前，把电子书里「浏览器默认样式 / 转换工具留下的毛病」收拾一下。
 *
 * 外刊这类 calibre 转出来的 epub 自己几乎不写样式，直接摆出来就是浏览器的老样子：
 * 链接一律亮蓝加粗下划线、作者行和图注小到 7px、封面被拉变形。系统「图书」会替书收拾这些，这里做同样的事：
 *   - 链接：书自己没给颜色的（只吃到浏览器默认蓝），改成跟正文同色、浅下划线；书自己给了颜色的照旧（`:where` 零优先级）；
 *   - 过小的字：比正文小到 70% 以下的那一层，抬到 0.8em（只动引起缩小的那一层，里面跟着继承，不会越乘越小）；
 *   - 正文里的插图：转换工具常把图片写死成 1600×1067px 这种原图尺寸，整张图占满一页、图注和正文被挤到下一页，
 *     中间留一大片白。文字多的章节里，图片改成按原比例缩、最高半页多一点（55vh，iframe 里 vh 就是一页高），
 *     图、图注、正文能排在同一页；封面这类几乎没字的页不动；
 *   - 封面：preserveAspectRatio="none" 的 SVG 改成等比居中。
 * 只加样式、改属性，不增删 body 里的节点，CFI（进度、高亮）不受影响。
 */

const STYLE_ID = 'wenji-epub-tidy';
const MIN_RATIO = 0.7;
const SMALL_ATTR = 'data-wenji-small';
const INLINE_IMG_ATTR = 'data-wenji-inline-img';
/** 正文字数超过这么多才算「文字页」，里面的图才压到半页 */
const TEXT_PAGE_CHARS = 300;

const TIDY_CSS = `
:where(a:link, a:visited) {
  color: inherit;
  text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
  text-underline-offset: 0.15em;
}
[${SMALL_ATTR}] { font-size: 0.8em !important; }
img[${INLINE_IMG_ATTR}] {
  width: auto !important;
  height: auto !important;
  max-width: 100% !important;
  max-height: 55vh !important;
  object-fit: contain;
}
`;

function fontPx(win: Window, el: Element): number {
  return parseFloat(win.getComputedStyle(el).fontSize) || 0;
}

export function tidyEpubDocument(doc: Document): void {
  const body = doc.body;
  if (!body) return;

  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = TIDY_CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
  }

  doc.querySelectorAll('svg[preserveAspectRatio="none"]').forEach(svg => {
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  });

  if ((body.textContent ?? '').trim().length > TEXT_PAGE_CHARS) {
    body.querySelectorAll('img').forEach(img => img.setAttribute(INLINE_IMG_ATTR, ''));
  }

  const win = doc.defaultView;
  if (!win) return;
  const base = fontPx(win, body);
  if (!base) return;
  const limit = base * MIN_RATIO;
  for (const el of Array.from(body.querySelectorAll('*'))) {
    if (el.hasAttribute(SMALL_ATTR)) continue;
    const parent = el.parentElement;
    if (!parent || fontPx(win, el) >= limit) continue;
    // 父级已经够小（或已被抬过），这一层只是跟着继承
    if (fontPx(win, parent) < limit) continue;
    el.setAttribute(SMALL_ATTR, '');
  }
}
