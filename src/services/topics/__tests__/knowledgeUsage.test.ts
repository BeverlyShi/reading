// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { buildKnowledgeUsage, topicsUsingKnowledge } from '../knowledgeUsage';

const files: Record<string, string> = {
  '输出/s1.md': '---\nrelations:\n  parent: [主题一]\n---\n\n[[book:a]]\n\n[[概念甲]] [[实体甲]]',
  '输出/s2.md': '[[book:b]]\n\n[[概念甲]] [[无人用]]',
  'concepts/概念甲.md': '正文',
  'concepts/概念乙.md': '---\nrelations:\n  parent: [主题一]\n---\n\n正文',
  'concepts/概念丙.md': '---\nrelations:\n  parent: [主题三]\n---\n\n[[实体甲]]',
  'concepts/无人用.md': '---\nbook_ids: [a]\n---\n\n[[book:a]]',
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
  it('所属主题 + 正文链到它的主题页 + 正文链到它的、有主题的总结 / 概念 / 实体所在的主题；不经书推算，同一主题只算一次', async () => {
    const usage = buildKnowledgeUsage(await index());
    expect(usage.get('concepts/概念甲.md')?.slice().sort()).toEqual(['questions/主题一.md', 'questions/主题三.md'].sort());
    expect(usage.get('entities/实体甲.md')?.slice().sort()).toEqual(['questions/主题一.md', 'questions/主题三.md'].sort());
    expect(usage.get('concepts/概念乙.md')?.slice().sort()).toEqual(['questions/主题一.md', 'questions/主题二.md'].sort());
    expect(usage.get('concepts/概念丙.md')).toEqual(['questions/主题三.md']);
    // 引它的书在主题一里、没主题的总结链着它：都不算
    expect(usage.has('concepts/无人用.md')).toBe(false);
  });

  it('单页口径：没人用就是空数组', async () => {
    const built = await index();
    expect(topicsUsingKnowledge(built, 'concepts/概念丙.md')).toEqual(['questions/主题三.md']);
    expect(topicsUsingKnowledge(built, 'concepts/无人用.md')).toEqual([]);
  });
});
