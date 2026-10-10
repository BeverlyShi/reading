/**
 * wikiMarkup：`[[链接]]` 里允许成对方括号；正文开头的一级标题按页面名删除 / 降级（markdown 与 JSON 同口径）。
 */

import { describe, it, expect } from 'vitest';

import { normalizeLeadingTitle, normalizeLeadingTitleDoc, wikiLinkRegExp } from '../wikiMarkup.js';

const BRACKET_TITLE = '[AINews] Quasi-Riemann-Hypothesis OpenAI publishes 722 math papers solving 90 of';
const BRACKET_LINK = `[[sources/${BRACKET_TITLE}.md|${BRACKET_TITLE}]]`;

describe('wikiLinkRegExp', () => {
  it('名字与别名里带成对方括号也认成一个链接', () => {
    const found = [...`见 ${BRACKET_LINK} 一文`.matchAll(wikiLinkRegExp())].map(m => m[1]);
    expect(found).toEqual([`sources/${BRACKET_TITLE}.md|${BRACKET_TITLE}`]);
  });

  it('普通链接、锚点与相邻的两个链接照旧', () => {
    const found = [...'[[甲]] 和 [[乙#^ab12cd|别名]]'.matchAll(wikiLinkRegExp())].map(m => m[1]);
    expect(found).toEqual(['甲', '乙#^ab12cd|别名']);
  });

  it('不跨行、不认不成对的括号', () => {
    expect([...'[[甲\n乙]]'.matchAll(wikiLinkRegExp())]).toEqual([]);
    expect([...'[[甲 [乙]]'.matchAll(wikiLinkRegExp())]).toEqual([]);
  });
});

describe('normalizeLeadingTitle', () => {
  it('与页面名相同（空白、大小写不计）→ 连同紧跟的空行一起删掉', () => {
    expect(normalizeLeadingTitle('\n#  AI日报索引 \n\n正文\n', 'AI日报索引')).toEqual({ body: '\n正文\n', change: 'removed' });
    expect(normalizeLeadingTitle('# hello  world #\n\n正文', 'Hello World')).toEqual({ body: '正文', change: 'removed' });
  });

  it('与页面名不同 → 降成二级标题，其余逐字保留', () => {
    expect(normalizeLeadingTitle('\n# AINews 2026-10-05～10-06 总结\r\n\r\n正文\n', BRACKET_TITLE))
      .toEqual({ body: '\n## AINews 2026-10-05～10-06 总结\r\n\r\n正文\n', change: 'demoted' });
  });

  it('同名但带块 id → 只降级不删：别的页面可能正引用它', () => {
    expect(normalizeLeadingTitle('# 甲 ^ab12cd\n\n正文', '甲')).toEqual({ body: '## 甲 ^ab12cd\n\n正文', change: 'demoted' });
  });

  it('二级标题、#标签、首个非空行不是标题、中间的一级标题都不动', () => {
    for (const body of ['## 甲\n\n正文', '#甲 是个标签', '正文\n\n# 甲\n', '', '\n\n', '> # 甲']) {
      expect(normalizeLeadingTitle(body, '甲')).toEqual({ body, change: 'none' });
    }
  });
});

describe('normalizeLeadingTitleDoc', () => {
  const heading = (text: string, attrs: Record<string, unknown> = {}) => ({
    type: 'heading', attrs: { level: 1, ...attrs }, content: [{ type: 'text', text }],
  });
  const para = { type: 'paragraph', content: [{ type: 'text', text: '正文' }] };

  it('第一个块是同名一级标题 → 删掉；删空了留一个空段落', () => {
    expect(normalizeLeadingTitleDoc({ type: 'doc', content: [heading(' 甲 '), para] }, '甲'))
      .toEqual({ doc: { type: 'doc', content: [para] }, change: 'removed' });
    expect(normalizeLeadingTitleDoc({ type: 'doc', content: [heading('甲')] }, '甲'))
      .toEqual({ doc: { type: 'doc', content: [{ type: 'paragraph' }] }, change: 'removed' });
  });

  it('不同名或带块 id → 降成二级', () => {
    const result = normalizeLeadingTitleDoc({ type: 'doc', content: [heading('乙'), para] }, '甲');
    expect(result.change).toBe('demoted');
    expect(result.doc.content?.[0]).toEqual({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '乙' }] });
    expect(normalizeLeadingTitleDoc({ type: 'doc', content: [heading('甲', { blockId: 'ab12cd' })] }, '甲').change).toBe('demoted');
  });

  it('第一个块不是一级标题就原样返回同一个对象', () => {
    const doc = { type: 'doc', content: [para, heading('甲')] };
    expect(normalizeLeadingTitleDoc(doc, '甲')).toEqual({ doc, change: 'none' });
    const h2 = { type: 'doc', content: [{ ...heading('甲'), attrs: { level: 2 } }] };
    expect(normalizeLeadingTitleDoc(h2, '甲').doc).toBe(h2);
  });
});
