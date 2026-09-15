/**
 * 阅读器复制原文时写进剪贴板的那一份：私有格式与 html 上的 data 属性都要带着出处，
 * 纯文本仍是原样（复制到外部应用不受影响）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { REF_CLIPBOARD_ATTR, REF_CLIPBOARD_MIME, isBookRefPayload, readRefClipboard, type BookRefPayload } from '@/services/wiki/refClipboard';
import { copySelectionAsBookRef, rangeHtml, writeBookRefClipboard, writeSelectionAsBookRef } from '../readerCopy';

function clipboardData() {
  const data = new Map<string, string>();
  return {
    clearData: () => data.clear(),
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
  };
}

const PAYLOAD: BookRefPayload = {
  v: 1,
  kind: 'book',
  bookId: 'b1',
  blocks: [{ position: 'para:3', text: '原文一段' }],
};

describe('writeBookRefClipboard', () => {
  it('私有格式与 html 上的 data 属性带同一份出处，纯文本原样', () => {
    const data = clipboardData();
    writeBookRefClipboard(data as unknown as DataTransfer, PAYLOAD, '<p>原文一段</p>', '原文一段');

    expect(data.getData('text/plain')).toBe('原文一段');
    expect(readRefClipboard(data)).toEqual(PAYLOAD);
    // 剪贴板只留下标准格式时，html 上的 data 属性仍认得出
    const htmlOnly = { getData: (type: string) => (type === 'text/html' ? data.getData('text/html') : '') };
    const payload = readRefClipboard(htmlOnly)!;
    expect(isBookRefPayload(payload)).toBe(true);
    expect(payload).toEqual(PAYLOAD);
  });

  it('选区横跨多个块：包一层再挂，正文一段不落', () => {
    const data = clipboardData();
    writeBookRefClipboard(data as unknown as DataTransfer, PAYLOAD, '<p>甲</p><p>乙</p>', '甲\n乙');
    const html = data.getData('text/html');
    expect(html).toMatch(new RegExp(`^<div ${REF_CLIPBOARD_ATTR}=`));
    expect(html).toContain('<p>甲</p><p>乙</p>');
    expect(readRefClipboard(data)).toEqual(PAYLOAD);
  });
});

describe('writeSelectionAsBookRef', () => {
  function selectAll(html: string): Selection {
    document.body.innerHTML = html;
    const range = document.createRange();
    range.selectNodeContents(document.body);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return sel;
  }

  it('整个选区一个块，位置就是给的那个', () => {
    const sel = selectAll('<p>原文一段</p>');
    const data = clipboardData();
    expect(writeSelectionAsBookRef(data as unknown as DataTransfer, sel, 'b1', 'page:7')).toBe(true);
    expect(readRefClipboard(data)).toEqual({
      v: 1, kind: 'book', bookId: 'b1', blocks: [{ position: 'page:7', text: '原文一段' }],
    });
    expect(rangeHtml(sel.getRangeAt(0))).toContain('原文一段');
  });

  it('没有书（收件箱条目这类临时资料）就不接管，剪贴板一个字节不动', () => {
    const sel = selectAll('<p>原文一段</p>');
    const data = clipboardData();
    expect(writeSelectionAsBookRef(data as unknown as DataTransfer, sel, null, 'page:7')).toBe(false);
    expect(data.getData(REF_CLIPBOARD_MIME)).toBe('');
  });

  it('选区是空的也不接管', () => {
    selectAll('<p>原文一段</p>');
    window.getSelection()!.removeAllRanges();
    const data = clipboardData();
    expect(writeSelectionAsBookRef(data as unknown as DataTransfer, window.getSelection(), 'b1', 'page:7')).toBe(false);
  });
});

describe('copySelectionAsBookRef', () => {
  // 工具栏的「复制」不靠 copy 事件（EPUB 在桌面 app 里根本收不到），直接写剪贴板：
  // ClipboardItem 塞不进私有 MIME，出处全挂在 html 的 data 属性上
  const written: { html: string; text: string }[] = [];

  function stubClipboard(opts: { write?: boolean } = {}) {
    written.length = 0;
    class FakeClipboardItem {
      constructor(public items: Record<string, Blob>) {}
    }
    (globalThis as Record<string, unknown>).ClipboardItem = opts.write === false ? undefined : FakeClipboardItem;
    const writeText = vi.fn(async () => {});
    const write = vi.fn(async (items: { items: Record<string, Blob> }[]) => {
      for (const item of items) {
        written.push({
          html: await item.items['text/html'].text(),
          text: await item.items['text/plain'].text(),
        });
      }
    });
    Object.defineProperty(navigator, 'clipboard', { value: { write, writeText }, configurable: true });
    return { write, writeText };
  }

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).ClipboardItem;
  });

  it('写出去的 html 带得出书出处，纯文本还是原样', async () => {
    stubClipboard();
    const ok = await copySelectionAsBookRef({ selectedText: '原文一段', cfiRange: 'epubcfi(/6/4!/2)' }, 'b1');
    expect(ok).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0].text).toBe('原文一段');
    expect(written[0].html).toContain(REF_CLIPBOARD_ATTR);
    // 粘贴端只拿得到标准格式，走 html 后备路径解出同一份出处
    const payload = readRefClipboard({ getData: (type: string) => (type === 'text/html' ? written[0].html : '') })!;
    expect(isBookRefPayload(payload)).toBe(true);
    expect(payload).toEqual({
      v: 1, kind: 'book', bookId: 'b1',
      blocks: [{ position: 'epubcfi(/6/4!/2)', text: '原文一段' }],
    });
  });

  it('多段选区：一行一个 <p>，转义后仍解得出出处', async () => {
    stubClipboard();
    await copySelectionAsBookRef({ selectedText: '甲 <b>与</b>\n乙 "丙"', cfiRange: '' }, 'b1');
    expect(written[0].html).toContain('<p>甲 &lt;b&gt;与&lt;/b&gt;</p><p>乙 &quot;丙&quot;</p>');
    const payload = readRefClipboard({ getData: (type: string) => (type === 'text/html' ? written[0].html : '') })!;
    expect(payload).toEqual({
      v: 1, kind: 'book', bookId: 'b1',
      // 位置为空就是没有（转写稿这类）
      blocks: [{ position: null, text: '甲 <b>与</b>\n乙 "丙"' }],
    });
  });

  it('写不了富文本就退回纯文本，至少别让复制失灵', async () => {
    const { write, writeText } = stubClipboard({ write: false });
    const ok = await copySelectionAsBookRef({ selectedText: '原文一段', cfiRange: 'page:7' }, 'b1');
    expect(ok).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('原文一段');
  });

  it('没有书就不写出处，只写纯文本', async () => {
    const { write, writeText } = stubClipboard();
    expect(await copySelectionAsBookRef({ selectedText: '原文一段', cfiRange: 'page:7' }, null)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('原文一段');
  });
});
