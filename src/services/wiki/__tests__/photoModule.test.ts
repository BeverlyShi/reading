import { describe, it, expect } from 'vitest';
import { docToMarkdown, markdownToDoc, roundtripMarkdown } from '../markdownRoundtrip';
import { serializePhotoFence, type PhotoModuleAttrs } from '@reading/core/wikiPhotoFence';

const attrs: PhotoModuleAttrs = {
  version: 1,
  album: 'alb1',
  since: 1761600000000,
  photos: ['p1', 'p2'],
  groups: [{ name: '第一天', photos: ['p1'] }],
  keep: ['p2'],
  layout: 'block',
  width: 100,
};

describe('照片模块的 Markdown 往返', () => {
  it('reading-photos 围栏解析成 photoModule 节点，原样写回', () => {
    const md = `开头一段。\n\n${serializePhotoFence(attrs)}\n\n结尾一段。`;
    const doc = markdownToDoc(md);
    const node = doc.content?.find(n => n.type === 'photoModule');
    expect(node?.attrs).toEqual(attrs);
    expect(roundtripMarkdown(md)).toBe(md);
  });

  it('节点属性写成固定键序的围栏', () => {
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'photoModule', attrs }] })).toBe(serializePhotoFence(attrs));
  });

  it('坏块原样保管，不丢一个字', () => {
    const md = '前文\n\n```reading-photos {"version":1}\n{"album":"alb1","since":0,"photos":[],"extra":true}\n```\n\n后文';
    expect(markdownToDoc(md).content?.some(n => n.type === 'photoModule')).toBe(false);
    expect(roundtripMarkdown(md)).toBe(md);
  });
});
