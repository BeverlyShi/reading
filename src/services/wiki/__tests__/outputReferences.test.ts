// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { citedRels, parseCitedBlocks } from '../outputReferences';
import { buildNameIndex } from '../pageView';
import { buildWikiIndex } from '../wikiIndex';

const OUT = '输出/文章.md';
const CORE = 'concepts/核心概念.md';
const SIDE = 'concepts/配角概念.md';
const files: Record<string, string> = {
  [OUT]: '开头引用 [[核心概念]]、[[配角概念]]，又提了一次 [[核心概念]]，还有 [[没这页]] 与 [[文章]] 自己。',
  [CORE]: '核心概念正文。',
  [SIDE]: '配角概念正文。',
};
const build = () => buildWikiIndex({
  listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
  readFile: async rel => files[rel] ?? '',
});

describe('citedRels', () => {
  it('正文链接去重、去自身、悬空的不算', async () => {
    const index = await build();
    expect(citedRels(index, OUT)).toEqual([CORE, SIDE]);
  });

  it('页面不在索引里就没有引用', async () => {
    const index = await build();
    expect(citedRels(index, '输出/还没建的.md')).toEqual([]);
  });
});

describe('parseCitedBlocks', () => {
  it('抽出正文里的出处角标：rel → 块 id，按出现顺序去重', async () => {
    const index = await build();
    const names = buildNameIndex(index);
    const markdown = '先 [[核心概念#^k3f9a2]]，再 [[核心概念#^k3f9a2]]，又 [[核心概念#^ab12cd]]，还有 [[配角概念]] 与 [[没这页#^zz99aa]]。';
    const blocks = parseCitedBlocks(markdown, names);
    expect(blocks.get(CORE)).toEqual(['k3f9a2', 'ab12cd']);
    expect(blocks.has(SIDE)).toBe(false);
    expect(blocks.size).toBe(1);
  });

  it('摘录条目段尾的书角标不算页面引用，线索面板收不到它', async () => {
    const index = await build();
    const names = buildNameIndex(index);
    const markdown = '摘录的一段 [[book:b1?pos=para%3A3]] ^k3f9a2\n\n引了一处 [[核心概念#^ab12cd]]。';
    const blocks = parseCitedBlocks(markdown, names);
    expect([...blocks.keys()]).toEqual([CORE]);
  });
});
