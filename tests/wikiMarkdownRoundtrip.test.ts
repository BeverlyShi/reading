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
import { Editor } from '@tiptap/react';
import {
  docToMarkdown,
  markdownToDoc,
  roundtripMarkdown,
  wikiMarkdownExtensions,
} from '@/services/wiki/markdownRoundtrip';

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
