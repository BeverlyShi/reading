// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { topicMembers } from '@/services/wiki/topicRegions';
import { topicListing, type TopicListRow } from '../topicListing';
import {
  BACKLINKER, DURATION, EXCERPT, FED, NOTE, OTHER_EXCERPT, OTHER_OUT, OTHER_TOPIC, RATE, SGOV, SUMMARY, TOPIC,
  fixtureBooks, fixtureGraph, fixtureIndex,
} from './topicListingFixture';

const topicId = `page:${TOPIC}`;
const flat = (rows: TopicListRow[]) => rows.flatMap(row => [row.id, ...(row.satellites ?? []).map(s => s.id)]);

async function listing(focusId: string | null = null) {
  const index = await fixtureIndex();
  const graph = fixtureGraph(index);
  return { index, graph, result: topicListing({ graph, topicId, focusId, books: fixtureBooks() }) };
}

describe('topicListing · 组 1 本主题', () => {
  it('等于地图上主题区域的成员：原文在前、下面缩进摘录，然后总结 → 概念 → 实体，各按最近倒序', async () => {
    const { graph, result } = await listing();
    expect(result.members.map(row => [row.id, row.label, (row.satellites ?? []).map(s => [s.id, s.label])])).toEqual([
      ['book:b2', '原文', []],
      ['book:b1', '原文', [[`page:${EXCERPT}`, '摘录'], [`page:${SUMMARY}`, '摘录']]],
      [`page:${NOTE}`, '总结', []],
      [`page:${SGOV}`, '总结', []],
      [`page:${DURATION}`, '概念', []],
      [`page:${FED}`, '实体', []],
    ]);
    // 与区域成员一一对应：不重不漏
    expect(new Set(flat(result.members))).toEqual(topicMembers(graph).get(topicId));
    expect(flat(result.members)).toHaveLength(topicMembers(graph).get(topicId)!.size);
    expect(result.members[1].title).toBe('收益率推文');
  });

  it('照片集原文的类型小字写「照片集」', async () => {
    const index = await fixtureIndex();
    const books = fixtureBooks().map(book => (book.id === 'b2' ? { ...book, format: 'photos' as const } : book));
    const result = topicListing({ graph: fixtureGraph(index, books), topicId, focusId: null, books });
    expect(result.members.map(row => [row.id, row.label])).toContainEqual(['book:b2', '照片集']);
    expect(result.members.find(row => row.id === 'book:b1')?.label).toBe('原文');
  });

  it('没主题的概念不进组 1：本主题的总结链了它也不算', async () => {
    const { result } = await listing();
    expect(flat(result.members)).not.toContain(`page:${RATE}`);
  });

  it('「本篇引用」跟着焦点页走：正文链接（含书引用行）都算；停在主题概览不标', async () => {
    const cited = (rows: TopicListRow[]) => rows.flatMap(row => [row, ...(row.satellites ?? [])])
      .filter(row => row.label.startsWith('本篇引用')).map(row => [row.id, row.label]);
    expect(cited((await listing(`page:${NOTE}`)).result.members)).toEqual([
      ['book:b1', '本篇引用 · 原文'], [`page:${SUMMARY}`, '本篇引用 · 摘录'], [`page:${DURATION}`, '本篇引用 · 概念'],
    ]);
    expect(cited((await listing(`page:${SGOV}`)).result.members)).toEqual([
      ['book:b2', '本篇引用 · 原文'], [`page:${DURATION}`, '本篇引用 · 概念'],
    ]);
    // 美联储正文开头的书引用行引了 b2
    expect(cited((await listing(`page:${FED}`)).result.members)).toEqual([['book:b2', '本篇引用 · 原文']]);
    expect(cited((await listing(null)).result.members)).toEqual([]);
    expect(cited((await listing(topicId)).result.members)).toEqual([]);
  });

  it('焦点页自己标「本页」', async () => {
    const { result } = await listing(`page:${NOTE}`);
    expect(result.members.filter(row => row.current).map(row => [row.id, row.label])).toEqual([[`page:${NOTE}`, '本页']]);
    expect((await listing(null)).result.members.some(row => row.current)).toBe(false);
  });

  it('主题里什么都没有：组 1 为空', async () => {
    const index = await fixtureIndex({ [TOPIC]: ['正文\n', 1] });
    const result = topicListing({ graph: fixtureGraph(index), topicId, focusId: null, books: fixtureBooks() });
    expect(result).toEqual({ members: [], linked: [] });
  });
});

describe('topicListing · 框外按区域分组', () => {
  it('框里链接出去的按落在哪块主题区域分组：组名=区域名，行里只写类型；主题本身被链接标「被引用」；没区域的进「其他」排最后', async () => {
    const { result } = await listing();
    expect(result.linked.map(group => [group.title, group.rel ?? null, group.cited, group.rows.map(row => [row.id, row.label])])).toEqual([
      ['外部主题', OTHER_TOPIC, true, [
        ['book:b5', '原文'],
        [`page:${OTHER_OUT}`, '总结'],
        [`page:${OTHER_EXCERPT}`, '摘录'],
      ]],
      // b9 已不在书库：不再列
      ['其他', null, false, [
        [`page:${RATE}`, '概念'],
      ]],
    ]);
    const ids = result.linked.flatMap(group => group.rows.map(row => row.id));
    // 反向链接（链进框里的）不进，框内目标不进，主题本身不当一行
    expect(ids).not.toContain(`page:${BACKLINKER}`);
    expect(ids).not.toContain(`page:${DURATION}`);
    expect(ids).not.toContain(topicId);
    expect(ids).not.toContain(`page:${OTHER_TOPIC}`);
  });

  it('只链了主题本身：那一组只有组名', async () => {
    const index = await fixtureIndex({
      [TOPIC]: ['---\nbook_ids: [b1]\n---\n\n见 [[外部主题]]\n', 1],
      [OTHER_TOPIC]: ['---\nbook_ids: [b5]\n---\n\n正文\n', 1],
    });
    const result = topicListing({ graph: fixtureGraph(index), topicId, focusId: null, books: fixtureBooks() });
    expect(result.linked).toEqual([{ topicId: `page:${OTHER_TOPIC}`, title: '外部主题', rel: OTHER_TOPIC, cited: true, rows: [] }]);
  });

  it('框里没有往外链的：没有框外分组', async () => {
    const index = await fixtureIndex({
      [TOPIC]: ['---\nbook_ids: [b1]\n---\n\n正文\n', 1],
      [NOTE]: ['---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]]\n', 2],
      [BACKLINKER]: ['链到 [[入门笔记]]\n', 3],
    });
    const result = topicListing({ graph: fixtureGraph(index), topicId, focusId: null, books: fixtureBooks() });
    expect(result.members.map(row => row.id)).toEqual(['book:b1', `page:${NOTE}`]);
    expect(result.linked).toEqual([]);
  });
});
