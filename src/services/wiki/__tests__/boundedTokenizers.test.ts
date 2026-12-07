import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MarkdownManager } from '@tiptap/markdown';
import { describe, expect, it } from 'vitest';
import { WikiMarkdownManager, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';

// 对照组：同一套扩展、不包分词器的官方 MarkdownManager。各用一个独立的 marked 实例，免得互相往全局 marked 里注册。
// marked 不是根包的直接依赖，从 @tiptap/markdown 的位置解析它
const requireFromMarkdown = createRequire(createRequire(import.meta.url).resolve('@tiptap/markdown'));
const { Marked } = (await import(pathToFileURL(requireFromMarkdown.resolve('marked')).href)) as {
  Marked: new () => unknown;
};
const make = (Ctor: typeof MarkdownManager) =>
  new Ctor({ marked: new Marked() as never, extensions: wikiMarkdownExtensions });
const reference = make(MarkdownManager);
const bounded = make(WikiMarkdownManager);

/** 专挑分词边界的写法：段落被各种块打断、空行/空格行/制表符行、列表与任务列表、表格、容器、公式、模块 */
const EDGE_CASES = [
  '段落一行\n:::card\n卡片\n:::\n后文',
  '段落\n\t\n仍是段落吗\n1. 列表\n2. 二',
  '段落\n   \n1. 空格行后的列表',
  'a\n1) 括号序号\nb) 字母序号\niv. 罗马',
  '1.没有空格不是列表\n2. 是列表',
  '\n\n1. 前面有空行\n\n\n2. 隔着空行',
  '- [ ] 任务\n- [x] 完成\n  - [ ] 嵌套\n\n- [ ] 新一组',
  '- 普通\n- [ ] 混着任务',
  '* [X] 大写 X\n+ [ ] 加号',
  '| a | b |\n|---|---|\n| 1 | 2 |\n\n| c |\n|:-:|\n| 3 |',
  '文字 | 不是表格\n---',
  ':::grid{cols=2}\n:::card\n里\n:::\n:::card\n外\n:::\n:::\n\n:::unknown\n原样\n:::',
  ':::card\n没闭合',
  '$$\nx^2\n$$\n\n行内 $a+b$ 公式，$100 和 $200 不是',
  '```reading-module\n{"type":"checklist"}\n```\n\n```js\n1. 代码里\n```',
  '> 引用\n> 1. 引用里的列表\n> - [ ] 引用里的任务',
  '1. 列表项\n\n   段落续写\n\n   :::card\n   缩进容器\n   :::\n2. 第二项',
  // 列表窗口：停止行（顶格、非空、不像列表项）前后各种情形
  '1. 一\n懒续行\n\n顶格段落\n\n2. 新列表',
  '1. 一\n\n2. 隔空行\n\n   缩进续写\n\n后文\n- 无序',
  '1. 一\n\n\n\n后文',
  '1. 一\n# 标题打断\n\n2. 二',
  '1. 一\n\n- 无序紧跟\n\n后文\n1. 再来',
  '- [ ] 任务\n顶格紧跟\n- [ ] 又一组',
  '- [ ] 任务\n\n  缩进续写\n\n顶格\n\n- [x] 二',
  '  - [ ] 缩进任务\n  - [ ] 同级\n后文',
  '- [ ] 任务\n\n\n',
  '标题\n===\n\n## 二级\n段落 [[页面|别名]] \\[转义\\] &amp; 实体',
];

function corpus(): Array<[string, string]> {
  const out: Array<[string, string]> = EDGE_CASES.map((md, i) => [`edge ${i}`, md]);
  const root = path.resolve(__dirname, '../../../../docs');
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.md')) out.push([path.relative(root, p), readFileSync(p, 'utf8')]);
    }
  };
  walk(root);
  return out;
}

describe('块级分词器包一层后分词结果不变', () => {
  for (const [name, md] of corpus()) {
    it(name, () => {
      expect(bounded.parse(md)).toEqual(reference.parse(md));
    });
  }
});

describe('整篇解析是线性的', () => {
  // 每节有列表、任务、表格、引用、容器：原先每个块起点都要整篇切行，页面翻倍耗时翻四倍
  const page = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      `## 第 ${i} 节\n\n正文${'文字'.repeat(40)}\n\n1. 一\n2. 二\n\n- [ ] 任务\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> 引用\n\n:::card\n卡片\n:::\n`,
    ).join('\n');
  // 取几趟里最快的一趟：全量测试并行跑时机器忙，单趟计时抖得厉害
  const time = (md: string) => {
    markdownToDoc(md);
    let best = Infinity;
    for (let i = 0; i < 4; i++) {
      const t = performance.now();
      markdownToDoc(md);
      best = Math.min(best, performance.now() - t);
    }
    return best;
  };

  it('页面翻 4 倍，解析耗时远不到 16 倍', () => {
    // 平方项在几百节以上才压过常数项，所以拿 240 节和 960 节比：线性约 4 倍，平方级约 16 倍
    // （修之前 4 倍页面实测 13 倍耗时，只修段落不修列表时 480→960 节仍是 3.9 倍）；全量并行跑时机器忙，留余量
    const small = time(page(240));
    const big = time(page(960));
    expect(big / small).toBeLessThan(8);
  }, 30_000);
});
