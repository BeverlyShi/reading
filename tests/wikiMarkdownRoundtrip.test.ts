// @vitest-environment node
/**
 * wikiMarkdownRoundtrip.test.ts — 所见即所得编辑器的 markdown 往返保真（wiki 编辑器 · 批 1）
 *
 * 磁盘 markdown 是唯一事实源，编辑器只是它的一个视图：打开→保存这一趟不许动没编辑过的字节，
 * 否则审查引擎的逐块 diff 和 git 历史全是噪音。所以每种语法钉一条「原文进、原文出」。
 *
 * 极小的归一化白名单（`NORMALIZED` 段）单独列出来，只收「排版变了但语义不变」的情况；
 * 语法被破坏（含被转义成 `\[\[`、`\*` 之类）一律算不达标。
 */
import { describe, it, expect } from 'vitest';
import { Editor, getSchema } from '@tiptap/react';
import {
  docToMarkdown,
  markdownToDoc,
  roundtripMarkdown,
  wikiMarkdownExtensions,
} from '@/services/wiki/markdownRoundtrip';
import { serializeModuleFence } from '@reading/core/wikiModuleFence';

/** 原文进、原文出 */
function keepsBytes(src: string) {
  expect(roundtripMarkdown(src)).toBe(src);
}

describe('往返保真 · 基本块', () => {
  it('多级标题', () => {
    keepsBytes('# 一级标题\n\n## 二级标题\n\n### 三级标题\n\n#### 四级标题');
  });

  it('普通段落（中英混排）', () => {
    keepsBytes('普通段落 with English words 和中文混排，末尾有句号。');
  });

  it('引用块与嵌套引用', () => {
    keepsBytes('> 引用第一行\n> 引用第二行');
    keepsBytes('> 外层\n>\n> > 内层');
  });

  it('分隔线', () => {
    keepsBytes('上文\n\n---\n\n下文');
  });

  it('硬换行（行尾两个空格）', () => {
    keepsBytes('第一行  \n第二行');
  });
});

describe('往返保真 · 列表', () => {
  it('无序列表', () => {
    keepsBytes('- 甲\n- 乙\n- 丙');
  });

  it('有序列表', () => {
    keepsBytes('1. 甲\n2. 乙\n3. 丙');
  });

  it('任务列表', () => {
    keepsBytes('- [ ] 未做的事\n- [x] 做完的事');
  });

  it('嵌套无序列表', () => {
    keepsBytes('- 甲\n  - 甲一\n    - 甲一一\n- 乙');
  });

  it('嵌套有序列表按标记宽度缩进（2 格会掉出层级）', () => {
    keepsBytes('1. 甲\n   1. 甲一\n   2. 甲二\n2. 乙');
  });

  it('列表项里带块级内容', () => {
    keepsBytes('- 甲\n\n  甲的第二段\n  ```ts\n  const a = 1;\n  ```');
  });
});

describe('往返保真 · 代码与行内标记', () => {
  it('围栏代码块（含语言标注）', () => {
    keepsBytes('```ts\nconst a: number = 1;\n```');
  });

  it('围栏代码块（无语言标注，内容含 markdown 语法）', () => {
    keepsBytes('```\n- 不是列表\n**不是加粗**\n:::card\n```');
  });

  it('行内代码（内容含公式与 wiki 链接写法）', () => {
    keepsBytes('这是 `code` 和 `$x$` 和 `[[页面]]` 行内代码');
  });

  it('粗体、斜体、粗斜体、删除线', () => {
    keepsBytes('**粗** 与 *斜* 与 ***粗斜*** 与 ~~删除~~');
  });

  it('中文加粗紧贴标点（CJK 场景）', () => {
    keepsBytes('**「测试」** 后面紧跟中文，**加粗**也紧贴。');
  });

  it('链接与图片', () => {
    keepsBytes('看 [首页](./index.md) 与 [外链](https://example.com) 这里');
    keepsBytes('![插图](./assets/a.png)');
    keepsBytes('![插图](./assets/a.png "标题")');
  });
});

describe('往返保真 · 表格', () => {
  it('普通表格', () => {
    keepsBytes('| 名 | 值 |\n| --- | --- |\n| 甲 | 1 |\n| 乙 | 2 |');
  });

  it('原样保留作者写的列宽与分隔线写法', () => {
    keepsBytes('| 名   | 值 |\n|------|----|\n| 甲    | 1  |');
  });

  it('保留对齐标记', () => {
    keepsBytes('| 左 | 右 | 中 |\n| :--- | ---: | :---: |\n| a | b | c |');
  });

  it('单元格里的行内标记与 wiki 链接', () => {
    keepsBytes('| 项 | 说明 |\n| --- | --- |\n| **粗** | 见 [[某页面]] |');
  });

  it('改过单元格的表格退回规范形状', () => {
    const doc = markdownToDoc('| 名   | 值 |\n|------|----|\n| 甲    | 1  |');
    const table = doc.content?.[0];
    const cell = table?.content?.[1]?.content?.[0]?.content?.[0];
    if (cell?.content?.[0]) cell.content[0].text = '丙';
    expect(docToMarkdown(doc)).toBe('| 名 | 值 |\n| --- | --- |\n| 丙 | 1 |');
  });
});

describe('往返保真 · 批 1 不认识的语法', () => {
  it('四种容器块', () => {
    keepsBytes(':::card\n卡片正文\n\n- 列表项\n:::');
    keepsBytes(':::note\n提示内容\n:::');
    keepsBytes(':::excerpt\n摘录内容，含 **加粗** 与 [[链接]]\n:::');
    keepsBytes(':::grid{cols=2}\n:::card\n左边\n:::\n\n:::card\n右边\n:::\n:::');
  });

  it('容器块前后有正文', () => {
    keepsBytes('上文段落\n\n:::note\n提示\n:::\n\n下文段落');
  });

  it('行内公式（含下标，不能被下划线强调拆掉）', () => {
    keepsBytes('公式 $E=mc^2$ 在行内');
    keepsBytes('设 $a_i$ 与 $b_i$ 满足条件');
  });

  it('块级公式（含反斜杠转义序列）', () => {
    keepsBytes('$$\n\\int_0^1 x^2 dx\n$$');
    keepsBytes('$$\n\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}\n$$');
  });

  it('美元符号不当公式解', () => {
    keepsBytes('售价 $100 和 $200 都不是公式');
  });

  it('wiki 链接与别名写法', () => {
    keepsBytes('见 [[某页面]] 与 [[页面路径|别名]]');
  });

  it('HTML 片段', () => {
    keepsBytes('<div align="center">居中</div>');
    keepsBytes('<details>\n<summary>展开</summary>\n\n内容\n\n</details>');
  });

  it('手写的反斜杠转义与 HTML 实体', () => {
    keepsBytes('手写转义 \\[不是链接\\] 与 \\*不是强调\\*');
    keepsBytes('实体 &amp; 与 &lt;div&gt; 原样留着');
  });

  it('裸的 markdown 特殊字符不被再转义', () => {
    keepsBytes('变量名 snake_case 与 another_one 混在一句里');
    keepsBytes('这里有 [方括号] 和 * 星号 和 `反引号`');
    keepsBytes('当 a < b 且 c > d 时，A & B 成立');
  });

  it('一页混排', () => {
    keepsBytes(
      '## 结论\n\n' +
      '段落里有 [[某页面]] 和 $x^2$。\n\n' +
      ':::note\n注意 $y_i$ 的取值\n:::\n\n' +
      '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n' +
      '- [ ] 待办一项\n- [x] 已完成',
    );
  });
});

describe('归一化白名单', () => {
  // 以下三条排版会变、语义不变，且第二趟往返起稳定（不会越存越花）
  const NORMALIZED: Array<[string, string, string]> = [
    ['连续空行收成一个', '第一段\n\n\n第三段', '第一段\n\n第三段'],
    ['松散列表项之间的空行', '- 甲\n\n  甲的第二段\n\n- 乙', '- 甲\n\n  甲的第二段\n- 乙'],
    [
      '列表项里段落与其后块级内容之间的空行',
      '- 甲\n\n  甲的第二段\n\n  ```ts\n  const a = 1;\n  ```',
      '- 甲\n\n  甲的第二段\n  ```ts\n  const a = 1;\n  ```',
    ],
    ['单波浪线删除线补成双波浪线', '~波浪~', '~~波浪~~'],
  ];

  for (const [name, src, expected] of NORMALIZED) {
    it(name, () => {
      expect(roundtripMarkdown(src)).toBe(expected);
      expect(roundtripMarkdown(expected)).toBe(expected);
    });
  }

  it('文末空行不保留', () => {
    expect(roundtripMarkdown('正文\n\n')).toBe('正文');
  });
});

describe('编辑器 schema', () => {
  // 转换层的扩展表同时也是编辑器的 schema：这里真起一个编辑器，
  // 确保 schema 建得起来、内容装得进去、原样节点没在装载时被丢掉。
  const SAMPLE = [
    '# 标题',
    '',
    '段落里有 [[某页面]] 和 $x^2$。',
    '',
    ':::note',
    '提示',
    ':::',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '- [ ] 待办',
  ].join('\n');

  it('装进编辑器再取出来还是原文', () => {
    const editor = new Editor({
      extensions: wikiMarkdownExtensions,
      content: markdownToDoc(SAMPLE),
    });
    try {
      expect(docToMarkdown(editor.getJSON())).toBe(SAMPLE);
    } finally {
      editor.destroy();
    }
  });
});

// ── 批 2a：语法各自归位 ───────────────────────────────────────────────────
// 保真测试只能证明「进出一致」，证明不了「是谁认领的」——公式若仍落在原样节点里，
// 字节照样对得上，但编辑器里就没有 KaTeX 渲染。所以这里直接钉节点类型。

/** 深度收集文档里出现过的节点类型 */
function nodeTypes(doc: JSONContent): string[] {
  const out: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type) out.push(node.type);
    (node.content ?? []).forEach(walk);
  };
  walk(doc);
  return out;
}

describe('批 2a · 语法归位', () => {
  it('行内公式归 mathInline', () => {
    const types = nodeTypes(markdownToDoc('质能方程 $E=mc^2$ 如上'));
    expect(types).toContain('mathInline');
    expect(types).not.toContain('wikiRawInline');
  });

  it('块级公式归 mathBlock', () => {
    const types = nodeTypes(markdownToDoc('$$\n\\int_0^1 x\\,\\mathrm{d}x\n$$'));
    expect(types).toContain('mathBlock');
    expect(types).not.toContain('wikiRawBlock');
  });

  it('美元符号不算公式，不进公式节点', () => {
    expect(nodeTypes(markdownToDoc('价格 $100 和 $200 之间'))).not.toContain('mathInline');
  });

  it('四种容器块归 wikiContainer，内部是可编辑的正常节点', () => {
    for (const name of ['card', 'note', 'excerpt', 'grid']) {
      const types = nodeTypes(markdownToDoc(`:::${name}\n内容一段\n:::`));
      expect(types).toContain('wikiContainer');
      // 内部内容是真的段落节点（不是一坨原样文本），才能在编辑器里逐字改
      expect(types).toContain('paragraph');
      expect(types).not.toContain('wikiRawBlock');
    }
  });

  it('wiki 链接归 wikiLink，且拆出跳转用的页面名与别名', () => {
    const doc = markdownToDoc('见 [[某页面]] 与 [[某页面|别名]]');
    const types = nodeTypes(doc);
    expect(types).toContain('wikiLink');
    expect(types).not.toContain('wikiRawInline');
    const links = (doc.content?.[0].content ?? []).filter(n => n.type === 'wikiLink');
    expect(links[0].attrs).toMatchObject({ target: '某页面', alias: null });
    expect(links[1].attrs).toMatchObject({ target: '某页面', alias: '别名' });
  });

  it('转义与 HTML 实体仍归原样节点', () => {
    expect(nodeTypes(markdownToDoc('手写 \\[ 与 &amp; 实体'))).toContain('wikiRawInline');
  });

  it('认不出名字的容器块落回原样节点，不被吞掉', () => {
    const types = nodeTypes(markdownToDoc(':::unknown\n内容\n:::'));
    expect(types).toContain('wikiRawBlock');
    expect(types).not.toContain('wikiContainer');
  });

  it('嵌套容器块各自成节点', () => {
    const src = ':::grid{cols=2}\n:::card\n甲\n:::\n\n:::card\n乙\n:::\n:::';
    const types = nodeTypes(markdownToDoc(src));
    expect(types.filter(t => t === 'wikiContainer')).toHaveLength(3);
  });
});

describe('批 2a · 容器块往返保真', () => {
  it('带属性的 grid', () => {
    keepsBytes(':::grid{cols=3}\n甲\n:::');
  });

  it('嵌套容器块', () => {
    keepsBytes(':::grid{cols=2}\n:::card\n甲\n:::\n\n:::card\n乙\n:::\n:::');
  });

  it('内部含列表与表格', () => {
    keepsBytes(':::card\n- 甲\n- 乙\n:::');
    keepsBytes(':::note\n| 表头 | 值 |\n| --- | --- |\n| 甲 | 1 |\n:::');
  });

  it('内部含公式与 wiki 链接', () => {
    keepsBytes(':::note\n行内 $a^2$ 与 [[某页面]] 都在容器里\n:::');
    keepsBytes(':::card\n$$\nE=mc^2\n$$\n:::');
  });

  it('内部含多段与标题', () => {
    keepsBytes(':::excerpt\n### 小标题\n\n第一段\n\n第二段\n:::');
  });

  it('四个以上冒号的围栏宽度不被削', () => {
    keepsBytes('::::card\n内容\n::::');
  });

  it('容器块前后有正文', () => {
    keepsBytes('前言\n\n:::card\n内容\n:::\n\n后记');
  });

  it('改过内部内容的容器块按规范形状写回，围栏与属性不丢', () => {
    const doc = markdownToDoc(':::grid{cols=2}\n原内容\n:::');
    const container = (doc.content ?? [])[0];
    // 模拟用户在编辑器里改了容器内部
    container.content = [{ type: 'paragraph', content: [{ type: 'text', text: '改后内容' }] }];
    const out = docToMarkdown(doc);
    expect(out).toBe(':::grid{cols=2}\n改后内容\n:::');
  });

  it('第二趟往返稳定', () => {
    const src = ':::grid{cols=2}\n:::card\n甲 $x^2$\n:::\n:::';
    const once = roundtripMarkdown(src);
    expect(roundtripMarkdown(once)).toBe(once);
  });
});

describe('段落引用 · 块 id 与出处角标', () => {
  it('段落末尾的块 id 原样进出', () => {
    keepsBytes('这是一段话。 ^k3f9a2');
  });

  it('标题末尾的块 id 原样进出', () => {
    keepsBytes('## 二级标题 ^ab12cd');
  });

  it('块 id 存成属性，不留在正文里', () => {
    const doc = markdownToDoc('这是一段话。 ^k3f9a2');
    const paragraph = (doc.content ?? [])[0];
    expect(paragraph.attrs?.blockId).toBe('k3f9a2');
    expect(paragraph.content).toEqual([{ type: 'text', text: '这是一段话。' }]);
  });

  it('标题的块 id 同样存成属性，标题文字里不留尾巴', () => {
    const doc = markdownToDoc('## 二级标题 ^ab12cd');
    const heading = (doc.content ?? [])[0];
    expect(heading.attrs).toMatchObject({ level: 2, blockId: 'ab12cd' });
    expect(heading.content).toEqual([{ type: 'text', text: '二级标题' }]);
  });

  it('没有块 id 的段落不受影响', () => {
    keepsBytes('普通段落，末尾没有 id。');
    expect(markdownToDoc('普通段落').content?.[0].attrs?.blockId ?? null).toBeNull();
  });

  it('列表段落的块 id 保存到属性，Markdown 往返保留', () => {
    const item = (markdownToDoc('- 列表项 ^ab12cd').content ?? [])[0].content?.[0].content?.[0];
    expect(item?.attrs?.blockId).toBe('ab12cd');
    expect(item?.content).toEqual([{ type: 'text', text: '列表项' }]);
    keepsBytes('- 列表项 ^ab12cd');
    keepsBytes('1. 有序项 ^ab12cd');
  });

  it('块末只提取一次 id，不吞掉正文里相邻的 ^id', () => {
    keepsBytes('正文 ^abcd12 ^efgh34');
    keepsBytes('- 列表项 ^abcd12 ^efgh34');
    const paragraph = markdownToDoc('正文 ^abcd12 ^efgh34').content![0];
    expect(paragraph.attrs?.blockId).toBe('efgh34');
    expect(paragraph.content?.[0].text).toBe('正文 ^abcd12');
  });

  it('引用块里的 ` ^id` 是字面量，不当块 id 认', () => {
    const doc = markdownToDoc('> 引用 ^ab12cd');
    const paragraph = (doc.content ?? [])[0].content?.[0];
    expect(paragraph?.type).toBe('paragraph');
    expect(paragraph?.attrs?.blockId ?? null).toBeNull();
    expect(paragraph?.content).toEqual([{ type: 'text', text: '引用 ^ab12cd' }]);
    keepsBytes('> 引用 ^ab12cd');
  });

  it('引用块的 ` ^id` 不影响顶层块自己的 id', () => {
    const doc = markdownToDoc('> 引用 ^ab12cd\n\n顶层段落 ^k3f9a2');
    expect((doc.content ?? [])[1].attrs?.blockId).toBe('k3f9a2');
    keepsBytes('> 引用 ^ab12cd\n\n顶层段落 ^k3f9a2');
  });

  it('出处角标 `[[页面#^块id]]` 拆得出块 id，序列化仍是原文', () => {
    const doc = markdownToDoc('句尾[[折现率#^k3f9a2]]');
    const link = (doc.content ?? [])[0].content?.[1];
    expect(link?.attrs).toMatchObject({ target: '折现率', alias: null, blockId: 'k3f9a2' });
    keepsBytes('句尾[[折现率#^k3f9a2]]');
  });

  it('带别名的出处角标同样拆得出', () => {
    const doc = markdownToDoc('句尾[[折现率#^k3f9a2|别称]]');
    const link = (doc.content ?? [])[0].content?.[1];
    expect(link?.attrs).toMatchObject({ target: '折现率', alias: '别称', blockId: 'k3f9a2' });
    keepsBytes('句尾[[折现率#^k3f9a2|别称]]');
  });

  it('普通 `[[链接]]` 没有块 id', () => {
    const doc = markdownToDoc('见[[折现率]]');
    expect((doc.content ?? [])[0].content?.[1]?.attrs?.blockId ?? null).toBeNull();
  });

  it('一段话既带出处角标又带自己的块 id', () => {
    keepsBytes('引来的一句话[[折现率#^k3f9a2]] ^zz9911');
  });

  it('引用块（形态一）的出处属性原样进出', () => {
    keepsBytes(':::excerpt{src=concepts/提取练习.md block=k3f9a2}\n摘录的整段话。\n:::');
    // 带空格的 rel 要加引号，同样一字不差
    keepsBytes(':::excerpt{src="concepts/提 取.md" block=k3f9a2}\n摘录的整段话。\n:::');
    // 多段摘录
    keepsBytes(':::excerpt{src=concepts/提取练习.md block=k3f9a2}\n第一段。\n\n第二段。\n:::');
  });

  it('引用块的出处只在围栏属性上，正文里不留字', () => {
    const doc = markdownToDoc(':::excerpt{src=concepts/提取练习.md block=k3f9a2}\n摘录的整段话。\n:::');
    const container = (doc.content ?? [])[0];
    expect(container.attrs).toMatchObject({
      name: 'excerpt',
      attrsRaw: '{src=concepts/提取练习.md block=k3f9a2}',
    });
    expect(container.content?.[0].content).toEqual([{ type: 'text', text: '摘录的整段话。' }]);
  });

  it('改过摘录内容的引用块写回时出处不丢', () => {
    const doc = markdownToDoc(':::excerpt{src=concepts/提取练习.md block=k3f9a2}\n原摘录\n:::');
    const container = (doc.content ?? [])[0];
    container.content = [{ type: 'paragraph', content: [{ type: 'text', text: '改后的摘录' }] }];
    expect(docToMarkdown(doc)).toBe(':::excerpt{src=concepts/提取练习.md block=k3f9a2}\n改后的摘录\n:::');
  });
});

// ── 空段落 ────────────────────────────────────────────────────────────────
// 连按回车留下的空段落落盘是单独一段 `&nbsp;`。它曾被 wikiRawInline 当成 HTML 实体抢走，
// 读回来是一格格代码底色的原样节点——字节照样对得上，所以这里钉节点类型。

describe('空段落', () => {
  const isEmptyParagraph = (node: JSONContent) => node.type === 'paragraph' && !node.content?.length;

  it('整段只有 &nbsp; 解析成空段落，不留原样节点', () => {
    const doc = markdownToDoc('段落A\n\n&nbsp;\n\n&nbsp;\n\n段落B');
    const blocks = doc.content ?? [];
    expect(blocks).toHaveLength(4);
    expect(isEmptyParagraph(blocks[1])).toBe(true);
    expect(isEmptyParagraph(blocks[2])).toBe(true);
    expect(nodeTypes(doc)).not.toContain('wikiRawInline');
  });

  it('编辑器写出的空段落（首个写空行、之后写 &nbsp;）原文进、原文出', () => {
    const src = '段落A\n\n\n\n&nbsp;\n\n段落B';
    const blocks = markdownToDoc(src).content ?? [];
    expect(blocks.map(isEmptyParagraph)).toEqual([false, true, true, false]);
    keepsBytes(src);
    // 用户 wiki 里真实出现过的形状：一行链接后面跟一长串空段落
    keepsBytes(`[[某页面]]\n\n\n\n${Array(16).fill('&nbsp;').join('\n\n')}`);
  });

  it('每个空段落都手写成 &nbsp; 的文件：空段落数不变，存一次后收成官方写法并稳定', () => {
    const once = roundtripMarkdown('段落A\n\n&nbsp;\n\n&nbsp;\n\n段落B');
    expect(once).toBe('段落A\n\n\n\n&nbsp;\n\n段落B');
    expect(roundtripMarkdown(once)).toBe(once);
  });

  it('首尾空白与字面 U+00A0 同样认成空段落', () => {
    const blocks = markdownToDoc('甲\n\n &nbsp; \n\n \n\n乙').content ?? [];
    expect(blocks.map(isEmptyParagraph)).toEqual([false, true, true, false]);
  });

  it('编辑器里的两个空段落：转 markdown 再读回，空段落数量不变', () => {
    const editor = new Editor({
      extensions: wikiMarkdownExtensions,
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '上一段' }] },
          { type: 'paragraph' },
          { type: 'paragraph' },
          { type: 'paragraph', content: [{ type: 'text', text: '下一段' }] },
        ],
      },
    });
    try {
      const back = markdownToDoc(docToMarkdown(editor.getJSON())).content ?? [];
      expect(back.filter(isEmptyParagraph)).toHaveLength(2);
      expect(back).toHaveLength(4);
    } finally {
      editor.destroy();
    }
  });

  it('夹在文字中间的 &nbsp; 仍是原样节点，并原样往返', () => {
    const doc = markdownToDoc('甲&nbsp;乙');
    expect(doc.content?.[0].content?.map(n => n.type)).toEqual(['text', 'wikiRawInline', 'text']);
    keepsBytes('甲&nbsp;乙');
  });

  it('只有空段落的文档序列化成空串', () => {
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe('');
  });
});

// ── 空列表项 ──────────────────────────────────────────────────────────────
// 编辑器里回车新开的空项落盘是 `4. `。它是列表最后一项时，解析器读回来是一个连段落都没有的列表项，
// 不合 schema（listItem 至少要一个段落），编辑器里点进去光标落不下、打不了字。
describe('空列表项', () => {
  const cases: [string, string][] = [
    ['有序列表末尾的空项', '1. 甲\n2. 乙\n3. \n\n## 下一节'],
    ['无序列表末尾的空项', '- 甲\n- \n\n正文'],
    ['待办清单末尾的空项', '- [ ] 甲\n- [ ] \n\n正文'],
  ];

  it.each(cases)('%s：读回来补一个空段落，文档合 schema', (_name, src) => {
    const node = getSchema(wikiMarkdownExtensions).nodeFromJSON(markdownToDoc(src));
    expect(() => node.check()).not.toThrow();
  });

  it.each(cases)('%s：往返一字不差', (_name, src) => {
    keepsBytes(src);
  });
});

describe('名字里带方括号的 wiki 链接', () => {
  const title = '[AINews] Quasi-Riemann-Hypothesis OpenAI publishes 722 math papers solving 90 of';
  const raw = `[[sources/${title}.md|${title}]]`;

  it('整段认成一个 wikiLink 节点，拆出目标与别名，往返一字不差', () => {
    const src = `今天读了 ${raw} 这一篇。`;
    keepsBytes(src);
    const link = markdownToDoc(src).content?.[0]?.content?.find(node => node.type === 'wikiLink');
    expect(link?.attrs).toMatchObject({ raw, target: `sources/${title}.md`, alias: title });
  });
});

// ── 自定义模块 ────────────────────────────────────────────────────────────
// 模块在 Markdown 里是 `reading-module` 围栏块（写法见 @reading/core/wikiModuleFence）：
// 信息串是属性 JSON，块体是当前格式的源码原样。总结、研究笔记这些 Markdown 页面因此能存模块。

describe('自定义模块（reading-module 围栏）', () => {
  const ATTRS = {
    version: 1,
    id: null,
    permissions: [],
    title: '时间线',
    html: '<p>切换前的 ```html``` 版本</p>',
    format: 'react',
    code: 'export function Pattern() {\n\tconst md = `\n```js\n1\n```\n`;\n  \n\n  return <b>{md}</b>;\n}\n',
    state: { step: 2, notes: ['`a`', null], nested: { done: true } },
    texts: { hint: '按 ` 键继续', empty: '' },
    layout: 'left',
    width: 60,
  };
  const fence = (patch: Record<string, unknown> = {}) => serializeModuleFence({ ...ATTRS, ...patch });
  const modulesOf = (doc: JSONContent): JSONContent[] => {
    const out: JSONContent[] = [];
    const walk = (node: JSONContent) => {
      if (node.type === 'interactiveModule') out.push(node);
      (node.content ?? []).forEach(walk);
    };
    walk(doc);
    return out;
  };

  it('reading-module 围栏解析成 interactiveModule 节点，不是代码块', () => {
    // 源码里带别的扩展会认的行（公式、容器块），整块仍归模块
    const md = fence({ code: '$$\nx\n$$\n:::card\n内容\n:::' });
    expect(nodeTypes(markdownToDoc(md))).toEqual(['doc', 'interactiveModule']);
    expect(nodeTypes(markdownToDoc('```js\nconst a = 1;\n```'))).toContain('codeBlock');
  });

  it('Markdown → 文档 → Markdown 字节不变：前后有段落、两个模块相邻', () => {
    keepsBytes(`前一段\n\n${fence()}\n\n后一段`);
    keepsBytes(`${fence()}\n\n${fence({ format: 'html', title: '第二个' })}`);
    keepsBytes(fence({ code: '', html: '' }));
    keepsBytes(`## 标题\n\n${fence({ state: {}, texts: {} })}\n\n- 列表`);
  });

  it('文档 → Markdown → 文档：源码、状态、文字、布局、宽度、两份源码都在', () => {
    const doc = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '前文' }] },
      { type: 'interactiveModule', attrs: ATTRS },
      { type: 'interactiveModule', attrs: { ...ATTRS, format: 'html', code: '' } },
    ] };
    const back = modulesOf(markdownToDoc(docToMarkdown(doc)));
    expect(back.map(node => node.attrs)).toEqual([ATTRS, { ...ATTRS, format: 'html', code: '' }]);
  });

  it('装进编辑器再取出来：属性与原文都不变', () => {
    const md = `前文\n\n${fence()}`;
    const editor = new Editor({ extensions: wikiMarkdownExtensions, content: markdownToDoc(md) });
    try {
      expect(modulesOf(editor.getJSON())[0].attrs).toEqual({ ...ATTRS, component: null });
      expect(docToMarkdown(editor.getJSON())).toBe(md);
    } finally {
      editor.destroy();
    }
  });

  it('列表项与引用块里的模块也能往返', () => {
    // 嵌套时制表符开头的行与只含空白的行会被列表/引用块的缩进处理吃掉，这里用不含它们的源码
    const code = 'export function Pattern() {\n\n  return <b>```x```</b>;\n}';
    const block = fence({ code });
    const inList = `- 项\n${block.split('\n').map(line => (line ? `  ${line}` : line)).join('\n')}\n- 乙`;
    keepsBytes(inList);
    expect(modulesOf(markdownToDoc(inList))[0].attrs).toEqual({ ...ATTRS, code });
    const inQuote = `> 引\n>\n${block.split('\n').map(line => (line ? `> ${line}` : '>')).join('\n')}`;
    keepsBytes(inQuote);
    expect(modulesOf(markdownToDoc(inQuote))[0].attrs).toEqual({ ...ATTRS, code });
  });

  it.each([
    ['JSON 坏了', '```reading-module {"version":1,\nexport default 1;\n```'],
    ['属性不合法', '```reading-module {"version":1,"title":"t","format":"react","layout":"left","width":500}\nexport default 1;\n```'],
    ['版本不认识', '```reading-module {"version":2,"format":"react"}\nx\n```'],
    ['有未知键', '```reading-module {"version":1,"format":"react","extra":1}\nx\n```'],
  ])('坏块（%s）原样保管，不变成代码块', (_name, md) => {
    expect(nodeTypes(markdownToDoc(md))).toEqual(['doc', 'wikiRawBlock', 'text']);
    keepsBytes(`前文\n\n${md}\n\n后文`);
  });

  it('400KB 源码的模块：整篇序列化再读回，源码不变', () => {
    const code = Array.from({ length: 8000 }, (_, i) => `  const value${i} = compute(${i}, "padding-text-for-size");`).join('\n');
    expect(code.length).toBeGreaterThan(400 * 1024);
    const doc = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '前文' }] },
      { type: 'interactiveModule', attrs: { ...ATTRS, code } },
      { type: 'paragraph', content: [{ type: 'text', text: '后文' }] },
    ] };
    expect(modulesOf(markdownToDoc(docToMarkdown(doc)))[0].attrs?.code).toBe(code);
  });
});
