// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { buildTocTitleMap, lookupChapterTitle } from '../tocTitle';
import type { TocItem } from '@/types/book';

function toc(items: TocItem[]): TocItem[] {
  return items;
}

describe('buildTocTitleMap / lookupChapterTitle', () => {
  it('嵌套 TOC 展平：子项能查到', () => {
    const map = buildTocTitleMap(
      toc([
        {
          id: 'p2',
          label: '第二部分',
          href: 'part2.xhtml',
          subitems: [
            { id: 'c6', label: '6: 荷尔蒙与忙碌大脑', href: '6.xhtml', subitems: [] },
          ],
        },
      ]),
    );
    expect(lookupChapterTitle(map, '6.xhtml')).toBe('6: 荷尔蒙与忙碌大脑');
    expect(lookupChapterTitle(map, 'part2.xhtml')).toBe('第二部分');
  });

  it('href 归一化：带路径前缀也能互查', () => {
    const map = buildTocTitleMap(
      toc([{ id: 'c4', label: 'Chapter 4', href: 'Text/chapter004.html', subitems: [] }]),
    );
    expect(lookupChapterTitle(map, 'chapter004.html')).toBe('Chapter 4');
  });

  it('带 #anchor / ?query 的 href 能查到', () => {
    const map = buildTocTitleMap(
      toc([{ id: 'c1', label: 'Intro', href: 'Text/intro.html', subitems: [] }]),
    );
    expect(lookupChapterTitle(map, 'Text/intro.html#section1')).toBe('Intro');
    expect(lookupChapterTitle(map, 'Text/intro.html?v=2')).toBe('Intro');
  });

  it('查不到返回 null', () => {
    const map = buildTocTitleMap(
      toc([{ id: 'c1', label: 'Intro', href: 'intro.html', subitems: [] }]),
    );
    expect(lookupChapterTitle(map, 'unknown.html')).toBeNull();
  });

  it('toc 为 undefined / 空数组不抛错，返回空表', () => {
    expect(() => buildTocTitleMap(undefined)).not.toThrow();
    expect(buildTocTitleMap(undefined).size).toBe(0);
    expect(buildTocTitleMap([]).size).toBe(0);
  });

  it('同一 href 重复出现时取首个 label', () => {
    const map = buildTocTitleMap(
      toc([
        {
          id: 'a',
          label: '父级标题',
          href: 'same.html',
          subitems: [{ id: 'b', label: '子级标题', href: 'same.html', subitems: [] }],
        },
      ]),
    );
    expect(lookupChapterTitle(map, 'same.html')).toBe('父级标题');
  });
});
