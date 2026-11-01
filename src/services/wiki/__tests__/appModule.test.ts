import { describe, it, expect } from 'vitest';
import { docToMarkdown, markdownToDoc, roundtripMarkdown } from '../markdownRoundtrip';
import { serializeAppFence, type AppModuleAttrs } from '@reading/core/wikiAppFence';
import { labelModules } from '../wikiIndex';

const attrs: AppModuleAttrs = { version: 1, app: 'notes', project: 'p1', layout: 'left', width: 60 };

describe('应用视窗块的 Markdown 往返', () => {
  it('reading-app 围栏解析成 appModule 节点，原样写回', () => {
    const md = `开头一段。\n\n${serializeAppFence(attrs)}\n\n结尾一段。`;
    const doc = markdownToDoc(md);
    const node = doc.content?.find(n => n.type === 'appModule');
    expect(node?.attrs).toEqual(attrs);
    expect(roundtripMarkdown(md)).toBe(md);
  });

  it('节点属性写成固定键序的围栏', () => {
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'appModule', attrs }] })).toBe(serializeAppFence(attrs));
  });

  it('缺省键的块读进来，写回补成完整五个键', () => {
    const md = '```reading-app {"version":1,"app":"notes"}\n```';
    expect(roundtripMarkdown(md)).toBe(serializeAppFence({ version: 1, app: 'notes', project: null, layout: 'block', width: 100 }));
  });

  it('坏块原样保管，不丢一个字', () => {
    const md = '前文\n\n```reading-app {"version":1,"app":"notes","extra":true}\n```\n\n后文';
    expect(markdownToDoc(md).content?.some(n => n.type === 'appModule')).toBe(false);
    expect(roundtripMarkdown(md)).toBe(md);
  });

  it('与照片模块、自定义模块同页共存', () => {
    const md = [
      '前文',
      '',
      serializeAppFence(attrs),
      '',
      '```reading-photos {"version":1}',
      '{"album":"alb1","since":0,"photos":[],"groups":null,"keep":[]}',
      '```',
      '',
      serializeAppFence({ ...attrs, app: 'todo', project: null }),
      '',
      '后文',
    ].join('\n');
    const types = markdownToDoc(md).content?.map(n => n.type);
    expect(types?.filter(t => t === 'appModule')).toHaveLength(2);
    expect(types).toContain('photoModule');
    expect(roundtripMarkdown(md)).toBe(md);
  });

  it('摘要里整块换成一行标签，不露出信息串', () => {
    const out = labelModules(`前文\n\n${serializeAppFence(attrs)}\n\n后文`);
    expect(out).not.toContain('reading-app');
    expect(out.split('\n')).toHaveLength(5);
  });
});
