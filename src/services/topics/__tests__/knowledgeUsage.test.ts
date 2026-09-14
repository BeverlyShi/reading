import { describe, expect, it } from 'vitest';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { buildKnowledgeUsage, topicsUsingKnowledge } from '../knowledgeUsage';

const files: Record<string, string> = {
  'sources/s1.md': '---\nbook_id: a\n---\n[[概念甲]] [[实体甲]]',
  'sources/s2.md': '---\nbook_id: b\n---\n[[概念甲]]',
  'concepts/概念甲.md': '正文',
  'concepts/概念乙.md': '正文',
  'concepts/无人用.md': '正文',
  'entities/实体甲.md': '正文',
  'questions/主题一.md': '---\nbook_ids: [a]\n---\n\n',
  'questions/主题二.md': '---\nbook_ids: []\n---\n\n[[book:b]] [[概念乙]]',
  'questions/主题三.md': '---\nbook_ids: [a]\n---\n\n[[概念甲]]',
};

const index = () => buildWikiIndex({
  listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
  readFile: async rel => files[rel],
});

describe('knowledgeUsage', () => {
  it('主题的资料书摸到的知识页 + 主题正文直接链到的知识页，同一主题只算一次', async () => {
    const usage = buildKnowledgeUsage(await index());
    expect(usage.get('concepts/概念甲.md')?.slice().sort()).toEqual(['questions/主题一.md', 'questions/主题三.md', 'questions/主题二.md'].sort());
    expect(usage.get('entities/实体甲.md')?.slice().sort()).toEqual(['questions/主题一.md', 'questions/主题三.md'].sort());
    expect(usage.get('concepts/概念乙.md')).toEqual(['questions/主题二.md']);
    expect(usage.has('concepts/无人用.md')).toBe(false);
  });

  it('单页口径：没人用就是空数组', async () => {
    const built = await index();
    expect(topicsUsingKnowledge(built, 'concepts/概念乙.md')).toEqual(['questions/主题二.md']);
    expect(topicsUsingKnowledge(built, 'concepts/无人用.md')).toEqual([]);
  });
});
