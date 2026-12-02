/**
 * highlightAnchors.test — 摘录页里的原文落回文章正文的 Range
 */
import { describe, expect, it } from 'vitest';
import { anchorHighlights } from './highlightAnchors';

function article(html: string): HTMLElement {
  const el = document.createElement('article');
  el.innerHTML = html;
  el.querySelectorAll('p, h2, li').forEach((p, i) => p.setAttribute('data-para-index', String(i)));
  return el;
}

describe('anchorHighlights', () => {
  it('段内一句：空白不同也找得到，跨行内标签也行', () => {
    const el = article('<p>开头。好的笔记\n  不是<b>摘抄</b>，而是对话。结尾</p>');
    const range = anchorHighlights(el, [{ id: 'a', para: 0, paragraphs: ['好的笔记 不是摘抄，而是对话。'] }]).get('a')!;
    expect(range.toString().replace(/\s+/g, ' ')).toBe('好的笔记 不是摘抄，而是对话。');
  });

  it('跨段：从第一段的那句到最后一段的那句', () => {
    const el = article('<p>甲乙丙</p><p>丁戊</p><p>己庚辛</p>');
    const range = anchorHighlights(el, [{ id: 'a', para: 0, paragraphs: ['乙丙', '丁戊', '己庚'] }]).get('a')!;
    expect(range.toString()).toBe('乙丙丁戊己庚');
  });

  it('同一句出现两次，按起始段找后面那一处', () => {
    const el = article('<p>重复的话</p><p>重复的话</p>');
    const range = anchorHighlights(el, [{ id: 'a', para: 1, paragraphs: ['重复的话'] }]).get('a')!;
    expect(range.startContainer.parentElement?.getAttribute('data-para-index')).toBe('1');
  });

  it('段号偏了就从头找；正文里已经没有了就不出', () => {
    const el = article('<p>第一段</p><p>第二段</p>');
    const ranges = anchorHighlights(el, [
      { id: 'a', para: 1, paragraphs: ['第一段'] },
      { id: 'b', para: 0, paragraphs: ['不存在'] },
    ]);
    expect(ranges.get('a')?.toString()).toBe('第一段');
    expect(ranges.has('b')).toBe(false);
  });
});
