// @vitest-environment node
/**
 * wikiLinkSuggestion.test.ts — `[[` 补全的候选排序（wiki 编辑器 · 批 2b）
 *
 * 补全是高频动作，命中顺序不对就得多按几次方向键。这里钉住两条口径：
 * 前缀命中优先于中间命中，同档按最近修改排。
 */
import { describe, it, expect } from 'vitest';
import { matchPages } from '@/components/wiki/wikiLinkSuggestion';
import type { WikiPage } from '@/services/wiki/wikiIndex';

function page(title: string, mtimeMs: number | null): WikiPage {
  return {
    rel: `questions/${title}.md`,
    type: 'question',
    title,
    status: '未解答',
    createdAt: null,
    mtimeMs,
    mergedFrom: [],
    topic: null,
    bookId: null,
    summary: '',
    outLinks: [],
    danglingLinks: [],
  };
}

describe('[[ 补全候选', () => {
  const pages = [
    page('注意力机制', 100),
    page('机制设计', 300),
    page('注意力是什么', 200),
  ];

  it('前缀命中排在中间命中之前', () => {
    expect(matchPages(pages, '注意力').map(p => p.title)).toEqual(['注意力是什么', '注意力机制']);
  });

  it('同档按最近修改排', () => {
    expect(matchPages(pages, '机制').map(p => p.title)).toEqual(['机制设计', '注意力机制']);
  });

  it('空查询给全部，最近改的在前', () => {
    expect(matchPages(pages, '').map(p => p.title)).toEqual(['机制设计', '注意力是什么', '注意力机制']);
  });

  it('没匹配就是空', () => {
    expect(matchPages(pages, '不存在的词')).toEqual([]);
  });
});
