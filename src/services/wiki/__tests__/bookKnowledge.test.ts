// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { booksUsingKnowledge, buildKnowledgeUsage } from '@/services/topics/knowledgeUsage';
import { collectBookKnowledge } from '../bookKnowledge';
import { buildBookTopicIndex } from '../topicBookIndex';
import { buildWikiIndex } from '../wikiIndex';

const files: Record<string, string> = {
  '输出/读书笔记.md': '---\nrelations:\n  parent: []\n---\n\n[[book:a]]\n\n[[概念甲]] [[实体甲]]',
  '输出/引文.md': '---\nrelations:\n  parent: []\n---\n\n:::excerpt{src=book:d block=k3f9a2}\n一段原文\n:::\n',
  'excerpts/摘录甲.md': '---\nbook_id: a\n---\n\n划下的一段 ^k3f9a2',
  'concepts/概念甲.md': '---\nrelations:\n  parent: []\n---\n\n[[book:a]]\n\n正文',
  'concepts/概念乙.md': '---\nrelations:\n  parent: []\n---\n\n[[book:a]] [[book:c]]\n\n正文',
  'concepts/概念丙.md': '---\nrelations:\n  parent: [主题一]\n---\n\n[[book:c]]\n\n正文',
  'concepts/概念丁.md': '---\nbook_ids: [a]\n---\n\n只有残留页头',
  'entities/实体甲.md': '正文',
  'entities/实体乙.md': '---\n---\n\n:::excerpt{src=book:a block=k3f9a2}\n一段原文\n:::\n',
  'questions/主题一.md': '---\nbook_ids: [c]\n---\n\n',
  '输出/稿子.md': '---\nbook_ids: [a]\n---\n\n',
};

const index = () => buildWikiIndex({
  listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
  readFile: async rel => files[rel],
});

const rels = (group: { pages: Array<{ rel: string }> }) => group.pages.map(page => page.rel);

describe('知识页归属', () => {
  it('总结按正文书链接认书；与这些总结相连的知识页在前，自己正文引了这本书的（书链接 / 引用块）按索引顺序接在后面，去重；残留的页头 book_ids 不算', async () => {
    const [summaries, excerpts, concepts, entities] = collectBookKnowledge(await index(), 'a');
    expect(rels(summaries)).toEqual(['输出/读书笔记.md']);
    expect(rels(excerpts)).toEqual(['excerpts/摘录甲.md']);
    expect(rels(concepts)).toEqual(['concepts/概念甲.md', 'concepts/概念乙.md']);
    expect(rels(entities)).toEqual(['entities/实体甲.md', 'entities/实体乙.md']);
  });

  it('原文出处的引用块同样算引到这本书', async () => {
    const [summaries] = collectBookKnowledge(await index(), 'd');
    expect(rels(summaries)).toEqual(['输出/引文.md']);
  });

  it('四组的顺序与标签固定：总结 → 摘录 → 概念 → 实体', async () => {
    expect(collectBookKnowledge(await index(), 'a').map(group => [group.type, group.label]))
      .toEqual([['output', '总结'], ['excerpt', '摘录'], ['concept', '概念'], ['entity', '实体']]);
  });

  it('书没有总结引它时，知识页自己的正文引用照样生效；总结页头的 book_ids 不算', async () => {
    const [summaries, excerpts, concepts, entities] = collectBookKnowledge(await index(), 'c');
    expect(summaries.pages).toEqual([]);
    expect(excerpts.pages).toEqual([]);
    expect(rels(concepts)).toEqual(['concepts/概念乙.md', 'concepts/概念丙.md']);
    expect(entities.pages).toEqual([]);
  });

  it('主题用量按 parent，「出现在这些资料里」按正文引用，没有总结引它的书也列得出', async () => {
    const built = await index();
    expect(buildKnowledgeUsage(built).get('concepts/概念丙.md')).toEqual(['questions/主题一.md']);
    expect(booksUsingKnowledge(built, 'concepts/概念乙.md')).toEqual(['a', 'c']);
    expect(booksUsingKnowledge(built, 'concepts/概念丙.md')).toEqual(['c']);
    expect(booksUsingKnowledge(built, 'concepts/概念丁.md')).toEqual([]);
  });

  it('概念页残留的 book_ids 不影响「未归类」：buildBookTopicIndex 只看主题页', async () => {
    const topics = buildBookTopicIndex(await index());
    expect(topics.has('a')).toBe(false);
    expect(topics.get('c')).toEqual(['questions/主题一.md']);
  });
});
