/**
 * readerCopy — 阅读器里复制原文时，往剪贴板多塞一份「这几段出自原书哪里」
 *
 * 文章 / PDF / EPUB 三种阅读器都接管自己的 copy 事件：html 与纯文本照常（外部应用粘出来
 * 还是普通文字），只是多一份私有数据（见 services/wiki/refClipboard 的 BookRefPayload）。
 * 粘进 app 内任何 wiki 编辑器时，每段句尾就自动带上回原文的书角标。
 *
 * 位置的粒度由各阅读器自己定：文章能精确到段（`para:N`），PDF 到页（`page:N`），
 * EPUB 整个选区只有一个 cfiRange。这里只管写剪贴板，不关心位置是怎么算出来的。
 */

import {
  REF_CLIPBOARD_ATTR,
  REF_CLIPBOARD_MIME,
  encodeRefPayload,
  type BookRefPayload,
} from '@/services/wiki/refClipboard';

/** 选区那一段的 html：原样序列化，样式与结构交给粘贴端的解析器处理 */
export function rangeHtml(range: Range): string {
  const doc = range.startContainer.ownerDocument ?? document;
  const holder = doc.createElement('div');
  holder.appendChild(range.cloneContents());
  return holder.innerHTML;
}

/**
 * 写剪贴板：私有数据同时挂在 html 最外层元素的 data 属性上（剪贴板只留标准格式时还认得出）。
 * 调用方负责 `event.preventDefault()`——是否接管这一次复制由它决定。
 */
export function writeBookRefClipboard(
  data: DataTransfer,
  payload: BookRefPayload,
  html: string,
  text: string,
): void {
  const raw = encodeRefPayload(payload);
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const body = doc.body;
  let host = body.children.length === 1 ? body.firstElementChild : null;
  // 选区横跨多个块（或只是一串裸文字）时没有唯一的最外层元素，包一层再挂
  if (!host) {
    host = doc.createElement('div');
    while (body.firstChild) host.appendChild(body.firstChild);
    body.appendChild(host);
  }
  host.setAttribute(REF_CLIPBOARD_ATTR, raw);
  data.clearData();
  data.setData('text/html', body.innerHTML);
  data.setData('text/plain', text);
  data.setData(REF_CLIPBOARD_MIME, raw);
}

/**
 * 整个选区当一个块写出去（PDF 与 EPUB：它们的位置本来就只精确到页 / 一个 cfiRange）。
 * 没有选区、没有书就不接管，返回 false 让浏览器走默认复制。
 */
export function writeSelectionAsBookRef(
  data: DataTransfer | null,
  selection: Selection | null | undefined,
  bookId: string | null | undefined,
  position: string | null,
): boolean {
  if (!data || !bookId || !selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  const text = selection.toString();
  if (!text.trim()) return false;
  const payload: BookRefPayload = { v: 1, kind: 'book', bookId, blocks: [{ position, text }] };
  writeBookRefClipboard(data, payload, rangeHtml(selection.getRangeAt(0)), text);
  return true;
}
