/**
 * readerCopy — 阅读器里复制原文时，往剪贴板多塞一份「这几段出自原书哪里」
 *
 * 文章 / PDF / EPUB 三种阅读器都接管自己的 copy 事件：html 与纯文本照常（外部应用粘出来
 * 还是普通文字），只是多一份私有数据（见 services/wiki/refClipboard 的 BookRefPayload）。
 * 粘进 app 内任何 wiki 编辑器时，每段句尾就自动带上回原文的书角标。
 *
 * 位置的粒度由各阅读器自己定：文章能精确到段（`para:N`），PDF 到页（`page:N`），
 * EPUB 整个选区只有一个 cfiRange。这里只管写剪贴板，不关心位置是怎么算出来的。
 *
 * 两条路：接管 copy 事件（Cmd+C）与选区工具栏的「复制」按钮（copySelectionAsBookRef）。
 * 后者不是锦上添花——EPUB 正文跑在 allowScriptedContent:false 的沙箱 iframe 里，桌面 app
 * 的 WKWebView 根本不往外派它的 DOM 事件（同一个原因让选区监听不得不轮询），Cmd+C 在那儿
 * 无解，只有按钮这条路走得通。
 */

import { toast } from 'sonner';
import type { SelectionParams } from '@/types/translation';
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

/** 属性值与正文共用一套转义：JSON 里的引号不转义会把 data 属性截断 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 纯文字重造的 html：一行一个 `<p>`，出处挂在最外层 `<div>` 上。
 * 不从选区里读原 html——EPUB 正文在沙箱 iframe 里，外面拿不到稳定的 DOM。
 */
export function bookRefHtml(payload: BookRefPayload, text: string): string {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const body = (lines.length > 0 ? lines : [text]).map(line => `<p>${escapeHtml(line)}</p>`).join('');
  return `<div ${REF_CLIPBOARD_ATTR}="${escapeHtml(encodeRefPayload(payload))}">${body}</div>`;
}

/**
 * 选区工具栏的「复制」：不靠 copy 事件，直接往剪贴板写（EPUB 在桌面 app 里收不到
 * copy 事件，这个按钮是它唯一的路；文章 / PDF 也走同一条，行为一致）。
 * 整个选区当一个块，位置就是工具栏报上来的那个（文章是选区起点所在段，PDF 是页）。
 *
 * ClipboardItem 只收标准 MIME，私有格式塞不进去，出处全靠 html 上的 data 属性
 * （readRefClipboard 的后备路径认得它）。写不了就退回纯文本，至少别让「复制」失灵。
 */
export async function copySelectionAsBookRef(
  params: Pick<SelectionParams, 'selectedText' | 'cfiRange'>,
  bookId: string | null | undefined,
): Promise<boolean> {
  const text = params.selectedText;
  if (!text.trim()) return false;
  const payload: BookRefPayload = {
    v: 1, kind: 'book', bookId: bookId ?? '',
    blocks: [{ position: params.cfiRange || null, text }],
  };
  try {
    if (!bookId) throw new Error('no book');
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('no clipboard.write');
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([bookRefHtml(payload, text)], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })]);
    toast('已复制，粘贴时自动带出处', { duration: 1500 });
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制（未带出处）', { duration: 1500 });
    } catch {
      toast.error('复制失败，请重试');
    }
    return false;
  }
}
