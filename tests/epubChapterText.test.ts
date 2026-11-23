/**
 * EPUB 一章的纯文本（生成文字版用）：按块分段、段内空白折叠、脚本样式不要。
 */
import { describe, expect, it } from 'vitest';

import { chapterText } from '../src/services/parsers/epub';

describe('chapterText', () => {
  it('块级元素之间分段，段内空白折成一个空格', () => {
    const doc = new DOMParser().parseFromString(
      `<html><body>
        <h1>第一章</h1>
        <p>甲  乙
          丙</p>
        <div><p>丁</p>第二行<br/>第三行</div>
        <script>var x = 1;</script><style>p { color: red }</style>
        <ul><li>一</li><li>二</li></ul>
      </body></html>`,
      'text/html',
    );
    expect(chapterText(doc.body)).toBe('第一章\n\n甲 乙 丙\n\n丁\n\n第二行\n\n第三行\n\n一\n\n二');
  });

  it('只有图片的页是空串', () => {
    const doc = new DOMParser().parseFromString('<html><body><img src="a.png"/></body></html>', 'text/html');
    expect(chapterText(doc.body)).toBe('');
  });
});
