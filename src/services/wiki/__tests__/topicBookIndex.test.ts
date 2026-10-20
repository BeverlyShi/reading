// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildWikiIndex } from '../wikiIndex';
import { buildBookTopicIndex } from '../topicBookIndex';

async function indexOf(files: Record<string, string>) {
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
    readFile: async rel => files[rel],
  });
}

describe('buildBookTopicIndex · 单一归属', () => {
  it('只看主题页头 book_ids；正文 [[book:]] 引用不算归属', async () => {
    const map = buildBookTopicIndex(await indexOf({
      'questions/甲.md': '---\nbook_ids: [b1]\n---\n\n正文引用 [[book:b2]] 和 [[book:b1?pos=para:3]]',
      'questions/乙.md': '---\nbook_ids: [b2]\n---\n\n',
      '输出/稿.md': '[[book:b3]]',
    }));
    expect(map.get('b1')).toEqual(['questions/甲.md']);
    expect(map.get('b2')).toEqual(['questions/乙.md']);
    expect(map.has('b3')).toBe(false);
  });
});
