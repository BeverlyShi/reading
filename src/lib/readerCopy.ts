/**
 * readerCopy — 阅读器里复制原文时，往剪贴板多塞一份「这几段出自原书哪里」
 *
 * 文章 / PDF / EPUB 三种阅读器都接管自己的 copy 事件：html 与纯文本照常（外部应用粘出来
 * 还是普通文字），只是多一份私有数据（见 services/wiki/refClipboard 的 BookRefPayload）。
 * 粘进 app 内任何 wiki 编辑器时，每段句尾就自动带上回原文的书角标。
 *
 * 位置的粒度由各阅读器自己定：文章能精确到段（`para:N`），PDF 到字（`page:N:起-止`），
 * EPUB 整个选区只有一个 cfiRange（跨段时每段都记它）。这里只管写剪贴板，不关心位置
 * 是怎么算出来的；但段的切法要跟 html 对齐——粘贴端是按块数一一对应补角标的。
 *
 * 两条路：接管 copy 事件（Cmd+C）与选区工具栏的「复制」按钮（copySelectionAsBookRef）。
 * 后者不是锦上添花——EPUB 正文跑在 allowScriptedContent:false 的沙箱 iframe 里，桌面 app
 * 的 WKWebView 根本不往外派它的 DOM 事件（同一个原因让选区监听不得不轮询），Cmd+C 在那儿
 * 无解，只有按钮这条路走得通。
 */

import { toast } from 'sonner';
import i18n from '@/i18n';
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

/** 属性值与正文共用一套转义：JSON 里的引号不转义会把 data 属性截断 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 选区文字按换行拆段（空行跳过），每段一个块、共用同一个位置——PDF 与 EPUB 的位置本来
 * 就只精确到页 / 一个 cfiRange，但块要一段一个：粘出来的每一段才都带得上角标。
 */
export function refBlocksFromText(text: string, position: string | null): BookRefPayload['blocks'] {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return (lines.length > 0 ? lines : [text]).map(line => ({ position, text: line }));
}

/** 逐段的 `<p>`：块怎么拆的，html 就怎么分段，两边段数必须一样 */
function blocksHtml(blocks: BookRefPayload['blocks']): string {
  return blocks.map(block => `<p>${escapeHtml(block.text)}</p>`).join('');
}

/**
 * 选区逐段写出去（PDF 与 EPUB 的 Cmd+C）：段的切法与 html 都由纯文字重造，不用选区原样的
 * html——两边段数对不上，粘贴端就只给最后一段补角标。
 * 没有选区、没有书就不接管，返回 false 让浏览器走默认复制。
 */
export function writeSelectionAsBookRef(
  data: DataTransfer | null,
  selection: Selection | null | undefined,
  bookId: string | null | undefined,
  position: string | null,
): boolean {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  return writeTextAsBookRef(data, selection.toString(), bookId, position);
}

/** 同上，文字由阅读器自己给（PDF 的选区不是 DOM 选区，是按字形坐标算出来的） */
export function writeTextAsBookRef(
  data: DataTransfer | null,
  text: string,
  bookId: string | null | undefined,
  position: string | null,
): boolean {
  if (!data || !bookId || !text.trim()) return false;
  const payload: BookRefPayload = { v: 1, kind: 'book', bookId, blocks: refBlocksFromText(text, position) };
  writeBookRefClipboard(data, payload, blocksHtml(payload.blocks), text);
  return true;
}

/**
 * 纯文字重造的 html：一段一个 `<p>`（段就是 payload 里的块），出处挂在最外层 `<div>` 上。
 * 不从选区里读原 html——EPUB 正文在沙箱 iframe 里，外面拿不到稳定的 DOM。
 */
export function bookRefHtml(payload: BookRefPayload): string {
  return `<div ${REF_CLIPBOARD_ATTR}="${escapeHtml(encodeRefPayload(payload))}">${blocksHtml(payload.blocks)}</div>`;
}

/**
 * 选区工具栏的「复制」：不靠 copy 事件，直接往剪贴板写（EPUB 在桌面 app 里收不到
 * copy 事件，这个按钮是它唯一的路；文章 / PDF 也走同一条，行为一致）。
 * 选区按换行拆成多段，每段一个块、共用工具栏报上来的那个位置（文章是选区起点所在段，
 * PDF 是页，EPUB 是选区的 cfiRange）——粘出来的每一段都带得上角标。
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
    blocks: refBlocksFromText(text, params.cfiRange || null),
  };
  try {
    if (!bookId) throw new Error('no book');
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('no clipboard.write');
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([bookRefHtml(payload)], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })]);
    toast(i18n.t('reader:copy.copiedWithSource'), { duration: 1500 });
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(text);
      toast(i18n.t('reader:copy.copiedWithoutSource'), { duration: 1500 });
    } catch {
      toast.error(i18n.t('reader:copy.failed'));
    }
    return false;
  }
}
