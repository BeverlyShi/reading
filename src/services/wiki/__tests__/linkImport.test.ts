/**
 * 正文链接一键导入的纯逻辑：网址规范化、资料库查找、卡片状态、JSON 里换链接与撤销。
 */
import { describe, it, expect } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import {
  findBookByUrl,
  isImportableHref,
  linkCardState,
  normalizeLinkUrl,
  replaceLinksInJson,
  revertLinksInJson,
  safeAlias,
} from '@/services/wiki/linkImport';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import type { WikiPage } from '@/services/wiki/wikiIndex';

describe('normalizeLinkUrl', () => {
  it('去末尾斜杠、去锚点、http 与 https 当同一个', () => {
    const key = normalizeLinkUrl('https://code.claude.com/docs/en/skills');
    expect(normalizeLinkUrl('https://code.claude.com/docs/en/skills/')).toBe(key);
    expect(normalizeLinkUrl('http://code.claude.com/docs/en/skills#install')).toBe(key);
    expect(normalizeLinkUrl('  HTTP://Code.Claude.com/docs/en/skills/#x ')).toBe(key);
  });

  it('去 utm_ 参数，其余参数保留', () => {
    expect(normalizeLinkUrl('https://a.com/p?id=1&utm_source=x&utm_medium=y')).toBe(normalizeLinkUrl('https://a.com/p?id=1'));
    expect(normalizeLinkUrl('https://a.com/p?id=1')).not.toBe(normalizeLinkUrl('https://a.com/p?id=2'));
  });

  it('站点根：带不带斜杠一样', () => {
    expect(normalizeLinkUrl('https://a.com/')).toBe(normalizeLinkUrl('https://a.com'));
  });

  it('只有 http(s) 能导入', () => {
    expect(isImportableHref('https://a.com')).toBe(true);
    expect(isImportableHref('mailto:a@b.com')).toBe(false);
    expect(isImportableHref('wiki:x')).toBe(false);
  });
});

describe('资料库查找与卡片状态', () => {
  const books = [
    { id: 'b1', title: 'MCP Skills 扩展概念', sourceUrl: 'http://modelcontextprotocol.io/docs/concepts/skills/' },
    { id: 'b2', title: '本主题那篇', sourceUrl: 'https://mine.example.com/post' },
    { id: 'b3', title: '视频', sourceUrl: 'https://www.youtube.com/watch?v=abcdefghijk' },
  ];
  const topicA = { rel: 'Agent/主题.md', title: 'agent catch up', bookIds: ['b2'] } as WikiPage;
  const topicB = { rel: 'MCP/主题.md', title: 'MCP 工具设计', bookIds: ['b1'] } as WikiPage;
  const index = {
    byRel: new Map([[topicA.rel, topicA], [topicB.rel, topicB]]),
    byType: { question: [topicA, topicB] },
  };

  it('按规范化网址认，YouTube 按视频 ID 认', () => {
    expect(findBookByUrl(books, 'https://modelcontextprotocol.io/docs/concepts/skills#top')?.id).toBe('b1');
    expect(findBookByUrl(books, 'https://youtu.be/abcdefghijk')?.id).toBe('b3');
    expect(findBookByUrl(books, 'https://other.com')).toBeUndefined();
  });

  it('没收录', () => {
    expect(linkCardState({ url: 'https://code.claude.com/docs/en/skills', books, index, topicRel: topicA.rel })).toEqual({ kind: 'new' });
  });

  it('别的主题已收录：带那个主题的名字', () => {
    const state = linkCardState({ url: 'https://modelcontextprotocol.io/docs/concepts/skills', books, index, topicRel: topicA.rel });
    expect(state).toMatchObject({ kind: 'collected', ownerTitle: 'MCP 工具设计', sameTopic: false });
    expect(state.kind === 'collected' && state.book.id).toBe('b1');
  });

  it('本主题已收录：不出主题名', () => {
    const state = linkCardState({ url: 'https://mine.example.com/post/', books, index, topicRel: topicA.rel });
    expect(state).toMatchObject({ kind: 'collected', ownerTitle: null, sameTopic: true });
  });
});

describe('JSON 里换链接与撤销', () => {
  const book = { id: 'b9', title: '导入的那篇' };

  it('同网址的链接全部换成指向资料，链接文字不变；撤销换回原网址', () => {
    const body = '按 [Skills 文档](https://a.com/skills) 的说法。\n\n来源：[Skills 文档](http://a.com/skills/)，[别的](https://b.com)。';
    const doc = markdownToDoc(body);
    const { doc: next, replaced } = replaceLinksInJson(doc, normalizeLinkUrl('https://a.com/skills'), book);
    expect(replaced).toHaveLength(2);
    const markdown = docToMarkdown(next);
    expect(markdown).toContain('[[book:b9|Skills 文档]]');
    expect(markdown).not.toContain('a.com/skills');
    expect(markdown).toContain('[别的](https://b.com)');

    const reverted = revertLinksInJson(next, replaced);
    expect(reverted.count).toBe(2);
    expect(docToMarkdown(reverted.doc)).toBe(docToMarkdown(doc));
  });

  it('撤销只换这次换掉的，原本就有的书链接不动', () => {
    const doc = markdownToDoc('早就有 [[book:b9|导入的那篇]]，再加 [新链接](https://a.com/x)');
    const { doc: next, replaced } = replaceLinksInJson(doc, normalizeLinkUrl('https://a.com/x'), book);
    const reverted = revertLinksInJson(next, replaced);
    const markdown = docToMarkdown(reverted.doc);
    expect(markdown).toContain('[[book:b9|导入的那篇]]');
    expect(markdown).toContain('[新链接](https://a.com/x)');
  });

  it('没有这个网址的链接：什么都不换', () => {
    const doc: JSONContent = markdownToDoc('[x](https://c.com)');
    expect(replaceLinksInJson(doc, normalizeLinkUrl('https://a.com'), book).replaced).toHaveLength(0);
  });

  it('链接文字里的竖线与不成对方括号换掉，免得拆坏 [[ ]]', () => {
    expect(safeAlias('a | b', 'fallback')).toBe('a ｜ b');
    expect(safeAlias('[AINews] 标题', 'f')).toBe('[AINews] 标题');
    expect(safeAlias('坏]括号', 'f')).toBe('坏)括号');
    expect(safeAlias('  ', '书名')).toBe('书名');
  });
});
