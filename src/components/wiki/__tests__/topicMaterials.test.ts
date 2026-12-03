// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { topicMembers } from '@/services/wiki/topicRegions';
import { groupTopicMaterials, topicMaterialItems } from '../topicMaterials';
import { DURATION, EXCERPT, FED, NOTE, SGOV, SUMMARY, TOPIC, fixtureBooks, fixtureGraph, fixtureIndex } from './topicListingFixture';

const topicId = `page:${TOPIC}`;

describe('topicMaterials', () => {
  it('成员与地图区域一一对应，分进五类', async () => {
    const index = await fixtureIndex();
    const books = fixtureBooks().map(book => (book.id === 'b2' ? { ...book, format: 'photos' as const } : book));
    const graph = fixtureGraph(index, books);
    const items = topicMaterialItems({ graph, topicId, books });
    expect(new Set(items.map(item => item.id))).toEqual(topicMembers(graph).get(topicId));
    const groups = groupTopicMaterials(items);
    expect(groups.photos.map(item => item.id)).toEqual(['book:b2']);
    expect(groups.doc.map(item => item.id)).toEqual(['book:b1']);
    expect(groups.media).toEqual([]);
    // 老的概念 / 实体目录里的页也是普通页面
    expect(new Set(groups.summary.map(item => item.id))).toEqual(new Set([`page:${NOTE}`, `page:${SGOV}`, `page:${DURATION}`, `page:${FED}`]));
    expect(new Set(groups.parts.map(item => item.id))).toEqual(new Set([`page:${EXCERPT}`, `page:${SUMMARY}`]));
    // 每类最近编辑在前
    for (const list of Object.values(groups)) {
      expect(list.map(item => item.editedAt)).toEqual([...list.map(item => item.editedAt)].sort((a, b) => b - a));
    }
  });
});
