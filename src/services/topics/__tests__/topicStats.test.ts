// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import {
  exclusiveBookIdsForTopics, exclusiveTopicBookIds, exclusiveTopicOutputs, formatRelativeEdited, outputTopicRels, pageTopicRels,
  topicKnowledge, topicMaterialBookIds, topicOutputs, unclassifiedBooks,
} from '../topicStats';
import { outputFileContent } from '../createOutput';
import { knowledgePageContent } from '../createKnowledge';

async function indexOf(files: Record<string, { text: string; mtimeMs?: number }>): Promise<WikiIndex> {
  return buildWikiIndex({
    listTree: async () => Object.entries(files).map(([relPath, f]) => ({
      relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: f.mtimeMs ?? null,
    })),
    readFile: async rel => files[rel].text,
  });
}

const head = (bookIds: string[] = []) => `---\nstatus: 部分回答\nbook_ids: [${bookIds.join(', ')}]\n---\n\n`;

describe('topicMaterialBookIds', () => {
  it('只取页头 book_ids，去重，过滤掉书库里不在的书；正文 [[book:]] 引用不算归属', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: `${head(['b1', 'b2', 'gone'])}见 [[book:b3]] 和 [[book:b1]]` },
    });
    const page = index.byRel.get('questions/甲.md')!;
    expect(topicMaterialBookIds(page, [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }])).toEqual(['b1', 'b2']);
  });
});

describe('topicOutputs / exclusiveTopicOutputs', () => {
  it('只取页头 parent 归属到主题的输出页，按 mtime 倒序；单一归属下独占 = 全部', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head() },
      'questions/乙.md': { text: head() },
      '输出/旧稿.md': { text: outputFileContent('甲'), mtimeMs: 1 },
      '输出/新稿.md': { text: outputFileContent('甲'), mtimeMs: 9 },
      '输出/引用甲.md': { text: `${outputFileContent('乙')}[[甲]]`, mtimeMs: 5 },
    });
    expect(topicOutputs(index, 'questions/甲.md').map(p => p.rel)).toEqual(['输出/新稿.md', '输出/旧稿.md']);
    expect(exclusiveTopicOutputs(index, 'questions/甲.md').map(p => p.rel)).toEqual(['输出/新稿.md', '输出/旧稿.md']);
    expect(topicOutputs(index, 'questions/乙.md').map(p => p.rel)).toEqual(['输出/引用甲.md']);
    expect(topicOutputs(index, 'questions/不存在.md')).toEqual([]);
  });

  it('正文链接不算归属：只有正文链接的文档不属于任何主题，outputTopicRels 只看页头', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head() },
      'questions/乙.md': { text: head() },
      '输出/只有页头.md': { text: outputFileContent('甲'), mtimeMs: 9 },
      '输出/只有正文.md': { text: '[[甲]]', mtimeMs: 7 },
      '输出/页头甲正文乙.md': { text: `${outputFileContent('甲')}也写了 [[乙]]`, mtimeMs: 3 },
    });
    const rels = (rel: string) => outputTopicRels(index.byRel.get(rel)!, index);
    expect(rels('输出/只有页头.md')).toEqual(['questions/甲.md']);
    expect(rels('输出/只有正文.md')).toEqual([]);
    expect(rels('输出/页头甲正文乙.md')).toEqual(['questions/甲.md']);
    expect(topicOutputs(index, 'questions/甲.md').map(p => p.rel)).toEqual(['输出/只有页头.md', '输出/页头甲正文乙.md']);
    expect(topicOutputs(index, 'questions/乙.md')).toEqual([]);
  });

  it('归属只认主题页：页头 parent 指到概念页不算，指到不存在的名字也不算', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head() },
      'concepts/概念.md': { text: '---\n---\n\n' },
      '输出/指概念.md': { text: outputFileContent('概念'), mtimeMs: 1 },
      '输出/指悬空.md': { text: outputFileContent('没这一页'), mtimeMs: 1 },
    });
    expect(outputTopicRels(index.byRel.get('输出/指概念.md')!, index)).toEqual([]);
    expect(outputTopicRels(index.byRel.get('输出/指悬空.md')!, index)).toEqual([]);
    expect(topicOutputs(index, 'questions/甲.md')).toEqual([]);
  });
});

describe('topicKnowledge / pageTopicRels（概念 / 实体同总结口径）', () => {
  it('只取页头 parent 归属到主题的概念与实体，两类混排按 mtime 倒序；正文链接、正文书引用、残留 book_ids 都不算', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head(['b1']) },
      'questions/乙.md': { text: `${head()}[[乙的概念]]` },
      'concepts/旧概念.md': { text: knowledgePageContent('甲'), mtimeMs: 1 },
      'entities/新实体.md': { text: knowledgePageContent('甲', ['b1']), mtimeMs: 9 },
      'concepts/乙的概念.md': { text: `${knowledgePageContent('乙')}[[甲]]`, mtimeMs: 5 },
      'concepts/没主题.md': { text: '---\nbook_ids: [b1]\n---\n\n[[book:b1]] [[甲]]', mtimeMs: 7 },
      '输出/稿.md': { text: outputFileContent('甲'), mtimeMs: 3 },
    });
    expect(topicKnowledge(index, 'questions/甲.md').map(p => p.rel)).toEqual(['entities/新实体.md', 'concepts/旧概念.md']);
    expect(topicKnowledge(index, 'questions/乙.md').map(p => p.rel)).toEqual(['concepts/乙的概念.md']);
    expect(pageTopicRels(index.byRel.get('concepts/没主题.md')!, index)).toEqual([]);
    expect(pageTopicRels(index.byRel.get('entities/新实体.md')!, index)).toEqual(['questions/甲.md']);
    expect(outputTopicRels).toBe(pageTopicRels);
  });

  it('删除主题时连带删的页 = 它的全部总结 + 概念 + 实体（总结在前）', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head() },
      'questions/乙.md': { text: head() },
      '输出/稿.md': { text: outputFileContent('甲'), mtimeMs: 3 },
      'concepts/概念.md': { text: knowledgePageContent('甲'), mtimeMs: 9 },
      'entities/别的.md': { text: knowledgePageContent('乙'), mtimeMs: 9 },
      'concepts/引甲.md': { text: `${knowledgePageContent('')}[[甲]]`, mtimeMs: 9 },
    });
    expect(exclusiveTopicOutputs(index, 'questions/甲.md').map(p => p.rel)).toEqual(['输出/稿.md', 'concepts/概念.md']);
  });
});

describe('exclusiveTopicBookIds / unclassifiedBooks', () => {
  it('主题删掉后回未归类的 = 它的全部资料；只被正文引用的书仍算未归类', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: `${head(['b1'])}见 [[book:b3]]` },
      'questions/乙.md': { text: head(['b2']) },
    });
    const books = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
    expect(exclusiveTopicBookIds(index.byRel.get('questions/甲.md')!, index, books)).toEqual(['b1']);
    expect(unclassifiedBooks(index, books)).toEqual([{ id: 'b3' }]);
  });
});

describe('exclusiveBookIdsForTopics', () => {
  it('整批删除：这批主题页头资料的并集，正文引用的不算', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: `${head(['b1', 'gone'])}见 [[book:b4]]` },
      'questions/乙.md': { text: head(['b2']) },
      'questions/丙.md': { text: head(['b3']) },
    });
    const books = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }, { id: 'b4' }];
    const pages = ['questions/甲.md', 'questions/乙.md'].map(rel => index.byRel.get(rel)!);
    expect(exclusiveBookIdsForTopics(pages, index, books).sort()).toEqual(['b1', 'b2']);
    expect(exclusiveBookIdsForTopics([], index, books)).toEqual([]);
  });

  it('单个主题时与 exclusiveTopicBookIds 一致', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: `${head(['b1', 'gone'])}见 [[book:b4]] 和 [[book:b1]]` },
      'questions/乙.md': { text: head(['b2']) },
      'questions/丙.md': { text: head(['b3']) },
    });
    const books = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }, { id: 'b4' }];
    for (const page of index.byType.question) {
      expect(exclusiveBookIdsForTopics([page], index, books)).toEqual(exclusiveTopicBookIds(page, index, books));
    }
  });
});

describe('formatRelativeEdited', () => {
  const now = new Date(2026, 8, 13, 10, 0).getTime();
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

  it.each([
    [at(2026, 9, 13, 1), '今天'],
    [at(2026, 9, 12, 23), '1 天前'],
    [at(2026, 9, 7), '6 天前'],
    [at(2026, 9, 6), '1 周前'],
    [at(2026, 8, 10), '4 周前'],
    [at(2026, 8, 9), '8月9日'],
  ])('%s → %s', (ms, expected) => {
    expect(formatRelativeEdited(ms, now)).toBe(expected);
  });

  it('取不到时间返回 null', () => {
    expect(formatRelativeEdited(null, now)).toBeNull();
    expect(formatRelativeEdited(0, now)).toBeNull();
  });
});
