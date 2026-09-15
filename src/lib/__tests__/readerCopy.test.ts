/**
 * 阅读器复制原文时写进剪贴板的那一份：私有格式与 html 上的 data 属性都要带着出处，
 * 纯文本仍是原样（复制到外部应用不受影响）。
 */
import { describe, it, expect } from 'vitest';
import { REF_CLIPBOARD_ATTR, REF_CLIPBOARD_MIME, isBookRefPayload, readRefClipboard, type BookRefPayload } from '@/services/wiki/refClipboard';
import { rangeHtml, writeBookRefClipboard, writeSelectionAsBookRef } from '../readerCopy';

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
