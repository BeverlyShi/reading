import { describe, it, expect } from 'vitest';
import { topicMembers } from '@/services/wiki/topicRegions';
import { topicListing, type TopicListRow } from '../topicListing';
import { referenceGroups } from '../wikiLinkCandidates';
import {
  BACKLINKER, DURATION, EXCERPT, FED, NOTE, OTHER_EXCERPT, OTHER_OUT, OTHER_TOPIC, RATE, SGOV, SUMMARY, TOPIC,
  fixtureBooks, fixtureGraph, fixtureIndex,
} from './topicListingFixture';

const topicId = `page:${TOPIC}`;
const flat = (rows: TopicListRow[]) => rows.flatMap(row => [row.id, ...(row.satellites ?? []).map(s => s.id)]);

async function listing(focusId: string | null = null) {
  const index = await fixtureIndex();
  const graph = fixtureGraph(index);
  return { index, graph, result: topicListing({ graph, topicId, focusId, books: fixtureBooks(), index }) };
}

describe('topicListing · 组 1 本主题', () => {
  it('等于地图上主题区域的成员：原文在前、下面缩进内容总结与摘录，然后总结 → 概念 → 实体，各按最近倒序', async () => {
    const { graph, result } = await listing();
    expect(result.members.map(row => [row.id, row.label, (row.satellites ?? []).map(s => [s.id, s.label])])).toEqual([
      ['book:b2', '原文', []],
      ['book:b1', '原文', [[`page:${SUMMARY}`, '内容总结'], [`page:${EXCERPT}`, '摘录']]],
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

  it('两个主题都用到的概念不进组 1', async () => {
    const { result } = await listing();
    expect(flat(result.members)).not.toContain(`page:${RATE}`);
  });

  it('「本篇引用」跟着焦点页走：链接与页头归属都算；停在主题概览不标', async () => {
    const cited = (rows: TopicListRow[]) => rows.flatMap(row => [row, ...(row.satellites ?? [])])
      .filter(row => row.label.startsWith('本篇引用')).map(row => [row.id, row.label]);
    expect(cited((await listing(`page:${NOTE}`)).result.members)).toEqual([
      ['book:b1', '本篇引用 · 原文'], [`page:${SUMMARY}`, '本篇引用 · 内容总结'], [`page:${DURATION}`, '本篇引用 · 概念'],
    ]);
    expect(cited((await listing(`page:${SGOV}`)).result.members)).toEqual([
      ['book:b2', '本篇引用 · 原文'], [`page:${DURATION}`, '本篇引用 · 概念'],
    ]);
    // 美联储页头 book_ids 收了 b2：归属也算引用
    expect(cited((await listing(`page:${FED}`)).result.members)).toEqual([['book:b2', '本篇引用 · 原文']]);
    expect(cited((await listing(null)).result.members)).toEqual([]);
    expect(cited((await listing(topicId)).result.members)).toEqual([]);
  });

  it('主题里什么都没有：组 1 为空', async () => {
    const index = await fixtureIndex({ [TOPIC]: ['正文\n', 1] });
    const result = topicListing({ graph: fixtureGraph(index), topicId, focusId: null, books: fixtureBooks(), index });
    expect(result).toEqual({ members: [], linked: [] });
  });
});

describe('topicListing · 组 2 关联的内容', () => {
  it('只含框里来源与主题页链接出去、落在框外的目标；去重，按 原文 → 总结 → 概念 → 实体 → 主题 → 摘录', async () => {
    const { result } = await listing();
    expect(result.linked.map(row => [row.id, row.label])).toEqual([
      ['book:b5', '原文 · 外部主题'],
      ['book:b9', '原文 · 美债'],
      [`page:${OTHER_OUT}`, '总结 · 外部主题'],
      [`page:${RATE}`, '概念'],
      [`page:${OTHER_TOPIC}`, '主题'],
      [`page:${OTHER_EXCERPT}`, '摘录 · 《外部书》'],
    ]);
    const ids = result.linked.map(row => row.id);
    // 反向链接（链进框里的）不进，框内目标不进
    expect(ids).not.toContain(`page:${BACKLINKER}`);
    expect(ids).not.toContain(`page:${DURATION}`);
    expect(ids).not.toContain(topicId);
  });

  it('「类型 · 挂在哪」与 [[ 菜单同一口径', async () => {
    const { index, result } = await listing();
    const books = fixtureBooks();
    for (const row of result.linked) {
      if (row.type === 'excerpt' || row.id === 'book:b9') continue; // 摘录不进菜单；b9 不在书库
      const item = referenceGroups({ index, books, query: row.title }).flatMap(group => group.items)
        .find(candidate => candidate.target === (row.bookId ? `book:${row.bookId}` : row.rel));
      expect(item?.detail).toBe(row.label);
    }
  });

  it('框里没有往外链的：组 2 为空', async () => {
    const index = await fixtureIndex({
      [TOPIC]: ['---\nbook_ids: [b1]\n---\n\n正文\n', 1],
      [NOTE]: ['---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]]\n', 2],
      [BACKLINKER]: ['链到 [[入门笔记]]\n', 3],
    });
    const result = topicListing({ graph: fixtureGraph(index), topicId, focusId: null, books: fixtureBooks(), index });
    expect(result.members.map(row => row.id)).toEqual(['book:b1', `page:${NOTE}`]);
    expect(result.linked).toEqual([]);
  });
});
