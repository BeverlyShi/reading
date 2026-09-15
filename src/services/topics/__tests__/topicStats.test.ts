import { describe, expect, it } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import {
  exclusiveTopicBookIds, exclusiveTopicOutputs, formatRelativeEdited, outputTopicRels, topicMaterialBookIds,
  topicOutputs, unclassifiedBooks,
} from '../topicStats';
import { outputFileContent } from '../createOutput';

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
  it('book_ids 并上正文 [[book:]] 引用，去重，过滤掉书库里不在的书', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: `${head(['b1', 'b2', 'gone'])}见 [[book:b3]] 和 [[book:b1]]` },
    });
    const page = index.byRel.get('questions/甲.md')!;
    expect(topicMaterialBookIds(page, [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }])).toEqual(['b1', 'b2', 'b3']);
  });
});

describe('topicOutputs / exclusiveTopicOutputs', () => {
  it('只取链到主题的输出页，按 mtime 倒序；只链这一个主题的才算独占', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head() },
      'questions/乙.md': { text: head() },
      'concepts/概念.md': { text: '---\n---\n\n[[甲]]' },
      '输出/旧稿.md': { text: '[[甲]]', mtimeMs: 1 },
      '输出/新稿.md': { text: '[[甲]] 还引了 [[概念]]', mtimeMs: 9 },
      '输出/共用.md': { text: '[[甲]] [[乙]]', mtimeMs: 5 },
      '输出/别的.md': { text: '[[乙]]', mtimeMs: 7 },
    });
    expect(topicOutputs(index, 'questions/甲.md').map(p => p.rel)).toEqual(['输出/新稿.md', '输出/共用.md', '输出/旧稿.md']);
    expect(exclusiveTopicOutputs(index, 'questions/甲.md').map(p => p.rel)).toEqual(['输出/新稿.md', '输出/旧稿.md']);
    expect(topicOutputs(index, 'questions/不存在.md')).toEqual([]);
  });

  it('页头 relations.parent 与正文链接同算归属：两种写法都进 topicOutputs，挂两个主题的不算独占', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head() },
      'questions/乙.md': { text: head() },
      '输出/只有页头.md': { text: outputFileContent('甲'), mtimeMs: 9 },
      '输出/只有正文.md': { text: '[[甲]]', mtimeMs: 7 },
      '输出/两样都有.md': { text: `${outputFileContent('甲')}[[甲]]`, mtimeMs: 5 },
      '输出/挂两个.md': { text: `${outputFileContent('甲')}也写了 [[乙]]`, mtimeMs: 3 },
    });
    const rels = (rel: string) => outputTopicRels(index.byRel.get(rel)!, index);
    expect(rels('输出/只有页头.md')).toEqual(['questions/甲.md']);
    expect(rels('输出/只有正文.md')).toEqual(['questions/甲.md']);
    expect(rels('输出/两样都有.md')).toEqual(['questions/甲.md']);
    expect(rels('输出/挂两个.md')).toEqual(['questions/甲.md', 'questions/乙.md']);
    expect(topicOutputs(index, 'questions/甲.md').map(p => p.rel))
      .toEqual(['输出/只有页头.md', '输出/只有正文.md', '输出/两样都有.md', '输出/挂两个.md']);
    expect(exclusiveTopicOutputs(index, 'questions/甲.md').map(p => p.rel))
      .toEqual(['输出/只有页头.md', '输出/只有正文.md', '输出/两样都有.md']);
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

describe('exclusiveTopicBookIds / unclassifiedBooks', () => {
  it('只属于本主题的资料与不属于任何主题的资料', async () => {
    const index = await indexOf({
      'questions/甲.md': { text: head(['b1', 'b2']) },
      'questions/乙.md': { text: `${head(['b2'])}` },
    });
    const books = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
    expect(exclusiveTopicBookIds(index.byRel.get('questions/甲.md')!, index, books)).toEqual(['b1']);
    expect(unclassifiedBooks(index, books)).toEqual([{ id: 'b3' }]);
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
