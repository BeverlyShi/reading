/**
 * tidyEpubContent：章节装进阅读器前收拾浏览器默认样式（链接、小字、插图、封面）。
 */
import { describe, expect, it } from 'vitest';
import { tidyEpubDocument } from '../epub/tidyEpubContent';

// 用 iframe 的文档：和阅读器里一样有自己的 window（算字号要用 getComputedStyle）
function makeDoc(body: string): Document {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.body.innerHTML = body;
  return doc;
}

describe('tidyEpubDocument', () => {
  it('只加一次收拾样式：书没给颜色的链接跟正文同色', () => {
    const doc = makeDoc('<p><a href="#x">link</a></p>');
    tidyEpubDocument(doc);
    tidyEpubDocument(doc);
    const styles = doc.querySelectorAll('style#wenji-epub-tidy');
    expect(styles).toHaveLength(1);
    expect(styles[0].textContent).toContain(':where(a:link, a:visited)');
    expect(styles[0].textContent).toContain('color: inherit');
  });

  it('拉伸的封面 SVG 改成等比居中', () => {
    const doc = makeDoc('<div><svg preserveAspectRatio="none" viewBox="0 0 10 20"></svg></div>');
    tidyEpubDocument(doc);
    expect(doc.querySelector('svg')!.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
  });

  it('文字多的章节里插图压到半页；几乎没字的页（封面）不动', () => {
    const text = 'word '.repeat(100);
    const article = makeDoc(`<p>${text}</p><p><img src="a.jpg" class="calibre_16"/></p>`);
    tidyEpubDocument(article);
    expect(article.querySelector('img')!.hasAttribute('data-wenji-inline-img')).toBe(true);

    const cover = makeDoc('<div><img src="cover.jpg"/></div>');
    tidyEpubDocument(cover);
    expect(cover.querySelector('img')!.hasAttribute('data-wenji-inline-img')).toBe(false);
  });

  it('比正文小很多的那一层抬到 0.8em，里面继承的不再重复标', () => {
    const doc = makeDoc('<p style="font-size:16px">正文 <span id="s" style="font-size:7px"><b id="b">By Someone</b></span></p>');
    doc.body.style.fontSize = '16px';
    tidyEpubDocument(doc);
    expect(doc.getElementById('s')!.hasAttribute('data-wenji-small')).toBe(true);
    expect(doc.getElementById('b')!.hasAttribute('data-wenji-small')).toBe(false);
  });
});
