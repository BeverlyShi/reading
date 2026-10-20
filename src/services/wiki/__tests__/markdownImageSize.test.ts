// @vitest-environment node
/**
 * 图片三档宽度记在 alt 末尾（`![说明|medium](a.png)`）：读进来拆成 size 属性，写回原样；没标记的图片不受影响。
 */

import { describe, it, expect } from 'vitest';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { nearestImageSize, splitImageAlt } from '@/services/wiki/imageSize';

const imageOf = (markdown: string) => markdownToDoc(markdown).content?.[0].content?.[0];

describe('图片尺寸 · markdown 往返', () => {
  it('alt 末尾的尺寸拆成 size 属性，写回不变', () => {
    const markdown = '![遗忘曲线|medium](a.png)\n\n正文';
    expect(imageOf(markdown)?.attrs).toMatchObject({ alt: '遗忘曲线', size: 'medium', src: 'a.png' });
    expect(docToMarkdown(markdownToDoc(markdown))).toBe(markdown);
  });

  it('没有尺寸标记的老图片原样进出', () => {
    const markdown = '![图](a.png "标题")';
    expect(imageOf(markdown)?.attrs).toMatchObject({ alt: '图', size: null, title: '标题' });
    expect(docToMarkdown(markdownToDoc(markdown))).toBe(markdown);
  });

  it('设了尺寸写成 alt 后缀；alt 为空也行', () => {
    const doc = markdownToDoc('![](a.png)');
    doc.content![0].content![0].attrs!.size = 'small';
    expect(docToMarkdown(doc)).toBe('![|small](a.png)');
    expect(imageOf('![|small](a.png)')?.attrs).toMatchObject({ alt: '', size: 'small' });
  });

  it('认不出的后缀留在 alt 里', () => {
    expect(splitImageAlt('a|300')).toEqual({ alt: 'a|300', size: null });
    expect(splitImageAlt('a|b|large')).toEqual({ alt: 'a|b', size: 'large' });
  });

  it('拖动松手吸附最近一档', () => {
    expect(nearestImageSize(20)).toBe('small');
    expect(nearestImageSize(50)).toBe('medium');
    expect(nearestImageSize(85)).toBe('large');
  });
});
