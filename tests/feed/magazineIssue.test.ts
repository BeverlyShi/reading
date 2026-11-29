/**
 * 外刊一期的本期目录：目录分组（剥期名外壳）、每篇取导语 / 署名 / 配图。
 */
import { describe, expect, it } from 'vitest';
import { extractArticleSummary, groupIssueToc } from '../../src/services/feed/magazineIssue';
import type { TocItem } from '../../src/types/book';

const item = (label: string, href: string, subitems: TocItem[] = []): TocItem => ({ id: href, label, href, subitems });

describe('groupIssueToc', () => {
  it('剥掉期名外壳，按栏目分组', () => {
    const toc = [item('NewYorker.2026.11.30', 'a.html', [
      item('Goings On', 'a.html', [item('Dinner and “The Dead”', 'a.html')]),
      item('The Talk of the Town', 'b.html', [item('Should the Democrats Impeach Pete Hegseth?', 'b.html'), item('Amid Heckles', 'c.html')]),
    ])];
    const groups = groupIssueToc(toc);
    expect(groups.map(g => g.title)).toEqual(['Goings On', 'The Talk of the Town']);
    expect(groups[1].articles.map(a => a.href)).toEqual(['b.html', 'c.html']);
  });

  it('顶层就是文章的，归到一个不带名字的组', () => {
    const groups = groupIssueToc([item('One', '1.html'), item('Two', '2.html')]);
    expect(groups).toEqual([{ title: '', articles: [item('One', '1.html'), item('Two', '2.html')] }]);
  });
});

describe('extractArticleSummary', () => {
  const parse = (html: string) => new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');

  it('导语取标题后一段，署名去掉 By，配图取第一张', () => {
    const doc = parse(`
      <p>Dept. of Finance</p>
      <p><span>After a Record Loss, Leopold Aschenbrenner Is Still Betting Everything on A.I.</span></p>
      <p>“Next year is the last year that anything in modern life still feels a little normal,” he says.</p>
      <p>By Stephen Witt</p>
      <p><img src="images/00033.jpg"/></p>`);
    const summary = extractArticleSummary(doc, 'After a Record Loss, Leopold Aschenbrenner Is Still Betting Everything on A.I.');
    expect(summary.dek).toMatch(/^“Next year/);
    expect(summary.byline).toBe('Stephen Witt');
    expect(summary.imagePath).toBe('images/00033.jpg');
  });

  it('标题对不上就取第一段像样的正文；跳过「You’re reading the newsletter」', () => {
    const doc = parse(`
      <p>You’re reading the Goings On newsletter, a guide to what we’re watching.</p>
      <p>Closing out James Joyce’s “Dubliners,” a 1914 collection of stories depicting life in the Irish city, is “The Dead.”</p>`);
    expect(extractArticleSummary(doc, 'Something else').dek).toMatch(/^Closing out/);
  });
});
