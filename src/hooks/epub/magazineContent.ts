/**
 * magazineContent — 杂志模式：订阅里外刊一期的 epub，每章装进阅读器时换成统一的杂志版式。
 *
 * 这些 epub 是 calibre / ebooklib 抓网页转的，标题、导语、署名、图注都只是一堆没含义的 class
 * （calibre_1、calibre6…），照书自带的样式排就是浏览器默认的老样子。这里分两步：
 *
 * 1. styleMagazineDocument（章节刚载入，见 magazineView 的 load）：
 *    先按原书样式「看」每一段——字号、粗细、斜体——认出角色写到 data-mag 上：
 *      kicker 栏目名（紧挨标题前的短行）/ title 标题（字号 ≥ 正文 1.3 倍的短段）/ dek 导语（标题后一段）/
 *      byline 署名（By 开头）/ caption 图注（图后整段斜体）/ credit 图片署名（Photograph by…）/ date 日期行；
 *    再去掉书自带的样式表和 class，换上统一版式（MAGAZINE_CSS）。正文字体、字号、行距仍跟阅读设置走
 *    （那几项是 epub.js 直接写在 body 上的）。
 *    只改属性、加样式，不增删 body 里的节点，CFI 不受影响。
 *
 * 2. fitMagazineImages（分好栏、图片解码后，这一章亮出来之前，见 magazineView 的 render）：
 *    分页是 CSS 多栏，一张图放不进当页剩余空间，浏览器就把整张图挪到下一页，当页底部空一大块。
 *    这里把这种图缩到刚好放进上一页剩下的空间（不小于页高 22%）；图注被挤到下一页的，也把图缩到图注放得下。
 */

const STYLE_ID = 'wenji-magazine';
const ROLE = 'data-mag';
const FIT_MIN_RATIO = 0.22;

const MAGAZINE_CSS = `
/* 右上角浮着收录 / 本期目录 / 目录 / 设置一排按钮：每一页顶上让出一行，正文不钻到按钮底下 */
body { padding-top: 40px !important; }
p { margin: 0 0 0.9em; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.2em 0 0.5em; break-after: avoid; }
h1, h2 { font-size: 1.5em; }
h3, h4 { font-size: 1.15em; }
a:link, a:visited { color: inherit; text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 30%, transparent); text-underline-offset: 0.15em; }
ul, ol { padding-left: 1.2em; }
li { margin: 0.25em 0; }
hr { border: 0; border-top: 1px solid #e5e5e5; margin: 1.2em 0 0.8em; }
body img { display: block; max-width: 100% !important; width: auto !important; height: auto !important; max-height: 45vh !important; margin: 0.8em auto 0.4em; object-fit: contain; }
blockquote { margin: 1em 0; padding-left: 1em; border-left: 2px solid #e5e5e5; color: #444; }
[${ROLE}=kicker] { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; font-size: 0.72em; font-weight: 500; letter-spacing: 0.08em; text-transform: uppercase; color: #b3261e; margin: 0 0 0.6em; line-height: 1.4; }
[${ROLE}=kicker] a, [${ROLE}=title] a, [${ROLE}=byline] a { text-decoration: none; }
[${ROLE}=title] { font-size: 1.9em; font-weight: 700; line-height: 1.18; letter-spacing: -0.01em; margin: 0 0 0.45em; text-align: left; break-after: avoid; }
[${ROLE}=dek] { font-size: 1.12em; line-height: 1.5; color: #555; margin: 0 0 0.9em; text-align: left; }
[${ROLE}=byline] { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; font-size: 0.78em; color: #666; margin: 0 0 1.3em; line-height: 1.5; }
[${ROLE}=byline] a { color: #1a1a1a; font-weight: 600; }
[${ROLE}=caption] { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; font-size: 0.74em; font-style: normal; line-height: 1.5; color: #777; margin: 0.2em 0 1.4em; text-align: left; }
[${ROLE}=caption] * { font-style: normal; }
[${ROLE}=credit] { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; font-size: 0.66em; letter-spacing: 0.02em; color: #999; margin: -1.1em 0 1.4em; text-align: left; }
[${ROLE}=date] { display: block; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; font-size: 0.74em; color: #888; margin: 0.4em 0 0.8em; }
svg { max-width: 100%; }
`;

const BLOCK_SELECTOR = 'p,h1,h2,h3,h4,h5,h6,div,li,blockquote';
const CREDIT = /^(Photograph|Photographs|Photo illustration|Illustration|Illustrations|Cartoon|Animation|Video) by\s/i;
const DATE_LINE = /^[A-Z][a-z]{2,8}\.? \d{1,2}(st|nd|rd|th)?,? \d{4}$/;

interface BlockInfo {
  el: Element;
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
  role?: string;
}

/** 段内文字的最大字号、是否整段加粗 / 斜体（按原书样式算） */
function measure(win: Window, el: Element): Omit<BlockInfo, 'el' | 'text'> {
  let size = 0;
  let bold = true;
  let italic = true;
  let any = false;
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent?.trim() || !n.parentElement) continue;
    any = true;
    const cs = win.getComputedStyle(n.parentElement);
    size = Math.max(size, parseFloat(cs.fontSize) || 0);
    if ((parseInt(cs.fontWeight, 10) || 400) < 600) bold = false;
    if (cs.fontStyle !== 'italic') italic = false;
  }
  return any ? { size, bold, italic } : { size: 0, bold: false, italic: false };
}

function followsImage(el: Element): boolean {
  const prev = el.previousElementSibling;
  return !!prev && (prev.tagName.toLowerCase() === 'img' || !!prev.querySelector('img'));
}

/** 认角色：只看原书样式与文字，返回 元素 → 角色 */
export function detectMagazineRoles(doc: Document): Map<Element, string> {
  const roles = new Map<Element, string>();
  const win = doc.defaultView;
  const body = doc.body;
  if (!win || !body) return roles;
  const base = parseFloat(win.getComputedStyle(body).fontSize) || 16;
  // 最里层的文字块：自己有字、里面不再套块
  const blocks: BlockInfo[] = Array.from(body.querySelectorAll(BLOCK_SELECTOR))
    .filter(el => !el.querySelector(BLOCK_SELECTOR) && el.textContent?.trim())
    .map(el => ({ el, text: el.textContent!.trim().replace(/\s+/g, ' '), ...measure(win, el) }));

  for (const b of blocks) {
    const tag = b.el.tagName.toLowerCase();
    if (b.text.length < 200 && (b.size >= base * 1.3 || (tag === 'h1' && b.text.length < 200))) b.role = 'title';
  }
  // 一章只认第一个标题（后面的大字是小节标题，照 h2/h3 的样子走）
  let seenTitle = false;
  for (const b of blocks) {
    if (b.role !== 'title') continue;
    if (seenTitle) b.role = undefined;
    seenTitle = true;
  }
  blocks.forEach((b, i) => {
    if (b.role) return;
    const prev = blocks[i - 1];
    const next = blocks[i + 1];
    if (next?.role === 'title' && b.text.length < 60) b.role = 'kicker';
    else if (/^By\s/.test(b.text) && b.text.length < 300 && b.el.tagName.toLowerCase() !== 'li') b.role = 'byline';
    else if (prev?.role === 'title' && b.text.length < 300 && !followsImage(b.el)) b.role = 'dek';
    else if (CREDIT.test(b.text) && b.text.length < 200) b.role = 'credit';
    else if (b.italic && b.text.length < 400 && followsImage(b.el)) b.role = 'caption';
    else if (prev?.role === 'caption' && b.italic && b.text.length < 200) b.role = 'credit';
  });
  for (const b of blocks) if (b.role) roles.set(b.el, b.role);
  // 日期行（经济学人：<span>Nov 26th 2026</span><br/>），不在块里
  body.querySelectorAll('span').forEach(span => {
    if (!roles.has(span) && DATE_LINE.test(span.textContent?.trim() ?? '')) roles.set(span, 'date');
  });
  return roles;
}

export function styleMagazineDocument(doc: Document): void {
  if (!doc.body || doc.getElementById(STYLE_ID)) return;
  const roles = detectMagazineRoles(doc);
  roles.forEach((role, el) => el.setAttribute(ROLE, role));
  // 去掉书自带的样式：样式表、class、写死的行内尺寸（锚点占位的 filepos 也只是 height:0，一并去掉无妨）
  doc.querySelectorAll('link[rel~="stylesheet"], style').forEach(n => n.remove());
  doc.body.querySelectorAll('[class]').forEach(n => n.removeAttribute('class'));
  doc.body.removeAttribute('class');
  doc.body.querySelectorAll('[style]').forEach(n => n.removeAttribute('style'));
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = MAGAZINE_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
  // 封面那种 preserveAspectRatio="none" 的 SVG 等比居中
  doc.querySelectorAll('svg[preserveAspectRatio="none"]').forEach(svg => svg.setAttribute('preserveAspectRatio', 'xMidYMid meet'));
}

function blockOf(el: Element): Element {
  return el.closest('p,div,figure,li') ?? el;
}

function columnOf(left: number, pageWidth: number): number {
  return Math.floor((left + 2) / pageWidth);
}

/**
 * 图片按当页剩余空间缩：pageWidth 是一页（一栏 + 栏距）的宽度。返回是否改过尺寸（改过要让 epub.js 重算页数）。
 * 先清掉上一次缩的结果再算，字号变了重排后可以再调一遍。
 */
export function fitMagazineImages(doc: Document, pageWidth: number): boolean {
  const win = doc.defaultView;
  if (!win || !pageWidth) return false;
  const pageH = win.innerHeight;
  const images = Array.from(doc.querySelectorAll('img'));
  images.forEach(img => img.style.removeProperty('max-height'));
  let changed = false;

  for (const img of images) {
    for (let tries = 0; tries < 3; tries++) {
      const rect = img.getBoundingClientRect();
      if (!rect.height) break;
      const col = columnOf(rect.left, pageWidth);
      const block = blockOf(img);

      // 图注（连同图片署名）被挤到下一页：把图缩到图注也放得下
      const caps: Element[] = [];
      for (let c = block.nextElementSibling; c && /^(caption|credit)$/.test(c.getAttribute(ROLE) ?? ''); c = c.nextElementSibling) caps.push(c);
      const lastCapRects = caps.length ? caps[caps.length - 1].getClientRects() : null;
      const lastCap = lastCapRects?.[lastCapRects.length - 1];
      if (lastCap && columnOf(lastCap.left, pageWidth) > col) {
        const capsH = caps.reduce((h, c) => h + c.getBoundingClientRect().height + 16, 0);
        const room = pageH - rect.top - capsH - 40 - tries * 24;
        if (room >= pageH * FIT_MIN_RATIO && room < rect.height) {
          img.style.setProperty('max-height', `${Math.floor(room)}px`, 'important');
          changed = true;
          continue;
        }
      }

      // 整张图被挪到了下一页：缩到刚好放进上一页剩下的空间
      let prev = block.previousElementSibling;
      while (prev && !prev.getClientRects().length) prev = prev.previousElementSibling;
      if (!prev) break;
      const prevRects = prev.getClientRects();
      const last = prevRects[prevRects.length - 1];
      if (columnOf(last.left, pageWidth) >= col) break;
      const capsH = caps.reduce((h, c) => h + c.getBoundingClientRect().height + 16, 0);
      const room = pageH - last.bottom - 28 - capsH - tries * 24;
      if (room < pageH * FIT_MIN_RATIO) break;
      img.style.setProperty('max-height', `${Math.floor(room)}px`, 'important');
      changed = true;
    }
  }
  return changed;
}

/** 图边上这么白（0–255，三个通道都不低于它）或几乎透明的整行整列，算图自带的留白 */
const TRIM_WHITE = 244;
/** 留白合起来超过图高（宽）的这个比例才裁，零星一两行不动 */
const TRIM_MIN = 0.06;
/** 太小的图（图标、分隔花饰）不裁 */
const TRIM_MIN_NATURAL = 120;

/**
 * 裁掉图片文件自带的白边（外刊的题图常是一张方图、下半截是白底，排进页面就是图下一大块空白）：
 * 缩小采样读像素，找出四周整行整列的白边，用 object-view-box 只显示有内容的部分。
 * 不改图片文件、不动 DOM，图的占位按裁过的比例算。几乎全白的图（线稿、浅色插画）不裁；读不了像素就算了。
 * 返回是否裁过。图要已经载入（naturalWidth 有值）；同一张只看一次。
 */
export function trimImageWhitespace(img: HTMLImageElement): boolean {
  if (img.hasAttribute('data-wenji-trimmed')) return false;
  if (img.naturalWidth < TRIM_MIN_NATURAL || img.naturalHeight < TRIM_MIN_NATURAL) return false;
  img.setAttribute('data-wenji-trimmed', '');
  const w = 96;
  const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
  const canvas = img.ownerDocument.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  let data: Uint8ClampedArray;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, w, h);
    data = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return false;
  }
  const blankAt = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return data[i + 3] < 16 || (data[i] >= TRIM_WHITE && data[i + 1] >= TRIM_WHITE && data[i + 2] >= TRIM_WHITE);
  };
  const rowBlank = (y: number) => { for (let x = 0; x < w; x++) if (!blankAt(x, y)) return false; return true; };
  const colBlank = (x: number, y0: number, y1: number) => { for (let y = y0; y <= y1; y++) if (!blankAt(x, y)) return false; return true; };
  let top = 0; while (top < h - 1 && rowBlank(top)) top++;
  let bottom = h - 1; while (bottom > top && rowBlank(bottom)) bottom--;
  let left = 0; while (left < w - 1 && colBlank(left, top, bottom)) left++;
  let right = w - 1; while (right > left && colBlank(right, top, bottom)) right--;
  if (bottom - top < h * 0.3 || right - left < w * 0.3) return false;
  const t = top / h, b = (h - 1 - bottom) / h, l = left / w, r = (w - 1 - right) / w;
  const vertical = t + b >= TRIM_MIN, horizontal = l + r >= TRIM_MIN;
  if (!vertical && !horizontal) return false;
  const pct = (v: number, on: boolean) => (on ? `${(v * 100).toFixed(1)}%` : '0');
  img.style.setProperty('object-view-box', `inset(${pct(t, vertical)} ${pct(r, horizontal)} ${pct(b, vertical)} ${pct(l, horizontal)})`);
  return true;
}
