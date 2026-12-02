// @vitest-environment node
/**
 * highlights.test — 摘录页 ↔ 阅读页高亮的口径
 *
 * 盯三件事：带位置的条目读得出（颜色、跨段、译文、笔记都认）；改颜色 / 笔记 / 删除只动那一条；
 * 写出来的条目经编辑器往返后还认得出（用户在摘录页里改过字也不丢高亮）。
 */
import { describe, expect, it } from 'vitest';
import { formatExcerptEntry } from '../excerpts';
import { applyHighlightChange, normalizeNote, parseHighlights } from '../highlights';
import { roundtripMarkdown } from '../markdownRoundtrip';

const BOOK = 'b1';
const HEAD = '---\nbook_id: b1\ntype: excerpt\n---\n\n# 摘录\n';

function page(...entries: string[]): string {
  return `${HEAD}\n${entries.join('\n\n')}\n`;
}

const plain = formatExcerptEntry({ bookId: BOOK, text: '第一句', position: 'para:3' }, ['aaaa01']);
const green = formatExcerptEntry({ bookId: BOOK, text: '上一段\n下一段', position: 'para:5', color: 'green' }, ['bbbb01', 'bbbb02']);
const noted = formatExcerptEntry({ bookId: BOOK, text: '有笔记', translation: 'noted', position: 'epubcfi(/6/4!/4/2,/1:0,/1:3)', note: '想法一\n\n想法二' }, ['cccc01']);
const transcript = formatExcerptEntry({ bookId: BOOK, text: '转写稿没有位置' }, ['dddd01']);

describe('formatExcerptEntry 写高亮', () => {
  it('颜色挂在角标上，默认黄不写；笔记接在译文后面、空行压掉', () => {
    expect(plain).toBe('第一句 [[book:b1?pos=para%3A3]] ^aaaa01');
    expect(green).toBe('上一段 ^bbbb01\n\n下一段 [[book:b1?pos=para%3A5&color=green]] ^bbbb02');
    expect(noted.split('\n\n').slice(-2)).toEqual(['译：noted', '笔记：想法一\n想法二']);
  });
});

describe('parseHighlights', () => {
  it('只认这本书带位置的条目，跨段、颜色、笔记都读得出', () => {
    const hs = parseHighlights(page(plain, green, noted, transcript, '别的书 [[book:b2?pos=para%3A1]] ^eeee01'), BOOK, 'x.md');
    expect(hs.map(h => [h.id, h.position, h.color, h.paragraphs, h.note])).toEqual([
      ['aaaa01', 'para:3', 'yellow', ['第一句'], ''],
      ['bbbb02', 'para:5', 'green', ['上一段', '下一段'], ''],
      ['cccc01', 'epubcfi(/6/4!/4/2,/1:0,/1:3)', 'yellow', ['有笔记'], '想法一\n想法二'],
    ]);
    expect(hs[0].rel).toBe('x.md');
  });

  it('用户手写的段落不会粘进下一条高亮', () => {
    const hs = parseHighlights(page('我自己写的一段', plain), BOOK, 'x.md');
    expect(hs[0].paragraphs).toEqual(['第一句']);
  });

  it('编辑器往返之后照样认得出', () => {
    const md = page(plain, green, noted);
    expect(parseHighlights(roundtripMarkdown(md), BOOK, 'x.md')).toEqual(parseHighlights(md, BOOK, 'x.md'));
  });
});

describe('applyHighlightChange', () => {
  const md = page(plain, green, noted);

  it('改颜色只换那一条的角标', () => {
    const next = applyHighlightChange(md, BOOK, 'aaaa01', { kind: 'color', color: 'blue' })!;
    expect(next).toBe(md.replace('[[book:b1?pos=para%3A3]]', '[[book:b1?pos=para%3A3&color=blue]]'));
    const back = applyHighlightChange(next, BOOK, 'aaaa01', { kind: 'color', color: 'yellow' })!;
    expect(back).toBe(md);
  });

  it('加笔记、改笔记、清空笔记', () => {
    const added = applyHighlightChange(md, BOOK, 'bbbb02', { kind: 'note', note: '  新想法 ' })!;
    expect(added).toContain('下一段 [[book:b1?pos=para%3A5&color=green]] ^bbbb02\n\n笔记：新想法\n\n有笔记');
    const edited = applyHighlightChange(added, BOOK, 'bbbb02', { kind: 'note', note: '改过' })!;
    expect(parseHighlights(edited, BOOK, 'x')[1].note).toBe('改过');
    const cleared = applyHighlightChange(edited, BOOK, 'bbbb02', { kind: 'note', note: '' })!;
    expect(cleared).toBe(md);
  });

  it('删除拿掉整条（原文、译文、笔记），别的不动', () => {
    const next = applyHighlightChange(md, BOOK, 'cccc01', { kind: 'delete' })!;
    expect(next).toBe(page(plain, green));
    const first = applyHighlightChange(md, BOOK, 'aaaa01', { kind: 'delete' })!;
    expect(first).toBe(page(green, noted));
  });

  it('找不到这一条返回 null', () => {
    expect(applyHighlightChange(md, BOOK, 'zzzz99', { kind: 'delete' })).toBeNull();
  });
});

describe('normalizeNote', () => {
  it('去首尾空白，空行压成换行', () => {
    expect(normalizeNote('\n a \r\n\r\n  \n b \n')).toBe('a \n b');
  });
});
