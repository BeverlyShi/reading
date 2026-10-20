// @vitest-environment node
/**
 * reviewBlocks.test.ts — 分块与逐字节拼回（问题导向知识库 · 批 4a）
 *
 * 分块是整条审查链路的地基：切错块 diff 就错，拼不回原样就等于顺手改了用户的文件。
 * 所以 round-trip 一条一条钉死。
 */
import { describe, it, expect } from 'vitest';
import { joinBlocks, splitBlocks, type ReviewBlock } from '../reviewBlocks';

const kinds = (text: string) => splitBlocks(text).blocks.map(b => b.kind);
const texts = (text: string) => splitBlocks(text).blocks.map(b => b.text);

function roundTrip(text: string) {
  expect(joinBlocks(splitBlocks(text))).toBe(text);
}

describe('splitBlocks 分块', () => {
  it('空行切段', () => {
    expect(texts('第一段\n\n第二段\n')).toEqual(['第一段', '第二段']);
    expect(kinds('第一段\n\n第二段\n')).toEqual(['paragraph', 'paragraph']);
  });

  it('段内换行不切', () => {
    expect(texts('# 标题\n正文一行\n正文两行\n')).toEqual(['# 标题\n正文一行\n正文两行']);
  });

  it('frontmatter 整块，且只认文件第一行的 ---', () => {
    const text = '---\nstatus: 未解答\n---\n\n正文\n';
    expect(kinds(text)).toEqual(['frontmatter', 'paragraph']);
    expect(texts(text)[0]).toBe('---\nstatus: 未解答\n---');
  });

  it('没有 frontmatter 的页面第一块就是正文', () => {
    expect(kinds('正文\n')).toEqual(['paragraph']);
  });

  it('围栏没闭合就不算 frontmatter', () => {
    expect(kinds('---\nstatus: 未解答\n\n正文\n')).toEqual(['paragraph', 'paragraph']);
  });

  it('正文中间的 --- 不当 frontmatter', () => {
    const text = '正文\n\n---\n\n后面\n';
    expect(kinds(text)).toEqual(['paragraph', 'paragraph', 'paragraph']);
  });

  it('代码块整体一块，里面的空行不切', () => {
    const text = '前言\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\n后记\n';
    expect(kinds(text)).toEqual(['paragraph', 'code', 'paragraph']);
    expect(texts(text)[1]).toBe('```js\nconst a = 1;\n\nconst b = 2;\n```');
  });

  it('代码块紧跟正文（中间没空行）也各自成块', () => {
    expect(kinds('说明\n```\ncode\n```\n')).toEqual(['paragraph', 'code']);
  });

  it('~~~ 围栏与内嵌的 ``` 不互相干扰', () => {
    const text = '~~~\n```\n里层\n```\n~~~\n';
    expect(texts(text)).toEqual(['~~~\n```\n里层\n```\n~~~']);
  });

  it('围栏没闭合就吃到文末，尾部空行退回块间空白', () => {
    const doc = splitBlocks('```js\ncode\n\n');
    expect(doc.blocks.map(b => b.text)).toEqual(['```js\ncode']);
    expect(doc.trailing).toBe('\n\n');
  });

  it('容器指令整块，含嵌套到最外层闭合', () => {
    const text = '::::note\n段一\n\n:::tip\n里层\n:::\n\n段二\n::::\n\n后面\n';
    expect(kinds(text)).toEqual(['container', 'paragraph']);
    expect(texts(text)[0]).toBe('::::note\n段一\n\n:::tip\n里层\n:::\n\n段二\n::::');
  });

  it('容器里的代码块里出现 ::: 不算闭合', () => {
    const text = ':::note\n```\n:::\n```\n:::\n';
    expect(texts(text)).toEqual([':::note\n```\n:::\n```\n:::']);
  });
});

describe('round-trip 逐字节还原', () => {
  const cases: Array<[string, string]> = [
    ['空串', ''],
    ['只有空白', '\n\n  \n'],
    ['单段无换行结尾', '就一段'],
    ['文末换行', '就一段\n'],
    ['文首空行', '\n\n正文\n'],
    ['连续空行', '一\n\n\n\n二\n'],
    ['带空格的空行', '一\n   \n二\n'],
    ['CRLF', '一\r\n\r\n二\r\n'],
    ['完整页面', '---\nstatus: 已回答\nrelations:\n  parent:\n    - 上级\n---\n\n# 标题\n\n正文一段。\n\n```py\nprint("hi")\n```\n\n:::note\n提示\n:::\n\n结尾\n'],
    ['中文与 emoji', '第一段 🚀 中文\n\n第二段 ✅ emoji 😀\n'],
    ['未闭合容器', ':::note\n没关\n'],
    ['文末多空行', '正文\n\n\n'],
  ];

  for (const [name, text] of cases) {
    it(name, () => roundTrip(text));
  }
});

describe('块间空白的归属', () => {
  it('第一块挂文首空白，块尾换行归下一块的 before', () => {
    const doc = splitBlocks('\n一\n\n二\n');
    expect(doc.blocks.map((b: ReviewBlock) => [b.text, b.before])).toEqual([
      ['一', '\n'],
      ['二', '\n\n'],
    ]);
    expect(doc.trailing).toBe('\n');
  });

  it('全是空白的文件没有块，空白全在 trailing', () => {
    const doc = splitBlocks('\n \n');
    expect(doc.blocks).toEqual([]);
    expect(doc.trailing).toBe('\n \n');
  });
});
