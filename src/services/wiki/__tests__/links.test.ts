// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { extractLinks, normalizeLinkTarget, stripCode } from '../links';

describe('normalizeLinkTarget', () => {
  it('去目录、去扩展名、去锚点与显示文字', () => {
    expect(normalizeLinkTarget('[[注意力机制]]')).toBe('注意力机制');
    expect(normalizeLinkTarget('../sources/深度学习.md')).toBe('深度学习');
    expect(normalizeLinkTarget('概念.md#定义')).toBe('概念');
    expect(normalizeLinkTarget('页面|显示名')).toBe('页面');
    expect(normalizeLinkTarget('sources/a%20b.md')).toBe('a b');
  });
});

describe('extractLinks', () => {
  it('两种写法都认，按出现顺序', () => {
    const links = extractLinks('先看 [[问题一]]，再看 [来源](../sources/某本书.md)。');
    expect(links).toEqual(['问题一', '某本书']);
  });

  it('完整 wiki rel 保留目录，普通标题仍按标题名', () => {
    expect(extractLinks('[[questions/sub/主题.md]] 与 [[普通主题]]')).toEqual([
      'questions/sub/主题.md', '普通主题',
    ]);
  });

  it('重复链接去重', () => {
    expect(extractLinks('[[A]] [[A]] [x](./A.md)')).toEqual(['A']);
  });

  it('围栏代码块里的不算', () => {
    const body = [
      '正文 [[真链接]]',
      '```md',
      '[[假链接]]',
      '[也是假的](../sources/x.md)',
      '```',
      '尾巴',
    ].join('\n');
    expect(extractLinks(body)).toEqual(['真链接']);
  });

  it('未闭合的围栏一路吃到文末', () => {
    expect(extractLinks('[[真]]\n```\n[[假]]\n还是假的 [[假二]]')).toEqual(['真']);
  });

  it('行内反引号里的不算', () => {
    expect(extractLinks('写法是 `[[文件名]]`，例子见 [[真实页]]')).toEqual(['真实页']);
  });

  it('外链、绝对路径、非 .md 链接都跳过', () => {
    const body = '[站外](https://example.com/a.md) [绝对](/etc/x.md) [图](./a.png) [锚](#节)';
    expect(extractLinks(body)).toEqual([]);
  });

  it('没有链接时是空数组', () => {
    expect(extractLinks('干干净净的一段话')).toEqual([]);
  });

  it('引用块的出处也算链接：引页面链到那一页，引原文链到 book:<id>（不带位置）', () => {
    const body = [
      ':::excerpt{src=concepts/提取练习.md block=k3f9a2}',
      '被引的那一段。',
      ':::',
      '',
      ':::excerpt{src=book:b1 pos=epubcfi(%2F6%2F4)}',
      'A quoted line.',
      ':::',
      '',
      ':::excerpt{src="outputs/带 空格.md" block=a1b2c3}',
      '又一段。',
      ':::',
      '',
      ':::excerpt',
      '手写的普通摘录块没有出处。',
      ':::',
    ].join('\n');
    expect(extractLinks(body)).toEqual(['concepts/提取练习.md', 'book:b1', 'outputs/带 空格.md']);
  });
});

describe('照片模块算引用', () => {
  it('reading-photos 围栏里的照片集记作 book:<id>，与已有链接去重；坏块与代码块里举例的不算', () => {
    const block = (album: string) => `\`\`\`reading-photos {"version":1}\n{"album":"${album}","since":0,"photos":["p1"],"groups":null,"keep":[]}\n\`\`\``;
    const body = [
      '先看 [[book:alb1]]。',
      '',
      block('alb1'),
      '',
      block('alb2'),
      '',
      '```reading-photos {"version":1}\n{"album":5}\n```',
      '',
      '````md',
      block('alb3'),
      '````',
    ].join('\n');
    expect(extractLinks(body)).toEqual(['book:alb1', 'book:alb2']);
  });
});

describe('stripCode', () => {
  it('保留非代码行的原文', () => {
    expect(stripCode('a\n```\nb\n```\nc')).toBe('a\n\n\n\nc');
  });
});

describe('名字里带方括号的链接', () => {
  const title = '[AINews] Quasi-Riemann-Hypothesis OpenAI publishes 722 math papers solving 90 of';

  it('`[[sources/[AINews] ….md|[AINews] …]]` 认成一个链接，目标与路径都解析得出', () => {
    const raw = `[[sources/${title}.md|${title}]]`;
    expect(extractLinks(`见 ${raw}。`)).toEqual([`sources/${title}.md`]);
    expect(normalizeLinkTarget(raw)).toBe(title);
  });
});
