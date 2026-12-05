/**
 * AgentMarkdown.test.tsx — 回复按顶层段落切块缓存：切开渲染和整段渲染出来的 HTML 一样；
 * 列表续段、松散列表、代码围栏里的空行、引用式链接 / 脚注都不切；流式变长时写完的块文字不再变。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentMarkdown, MarkdownBlock, splitMarkdownBlocks } from '../AgentMarkdown';

/** 块与块之间的换行文字节点不同（块级元素之间的空白不显示），比较时去掉 */
const html = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/>\n</g, '><');
const whole = (text: string) => html(<div className="ag-md"><MarkdownBlock text={text} /></div>);
const chunked = (text: string) => html(<AgentMarkdown text={text} />);

const SAMPLES = {
  paragraphs: '第一段 **加粗**\n\n第二段 [链接](https://example.com)\n\n## 标题\n\n第三段',
  listContinuation: '- 第一项\n\n  第一项的续段\n- 第二项\n\n收尾一段',
  looseList: '1. 一\n\n2. 二\n\n3. 三\n\n后面一段',
  fence: '看代码：\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n完了',
  tildeFence: '~~~\nx\n\ny\n~~~\n\n后文',
  table: '| A | B |\n|---|---|\n| 1 | 2 |\n\n表后一段',
  quote: '> 引用一\n>\n> 引用二\n\n正文',
  indentedCode: '段落\n\n    缩进代码\n\n    还是代码\n\n正文',
  refLink: '见 [文档][d]\n\n中间一段\n\n[d]: https://example.com',
  footnote: '有脚注[^1]\n\n中间\n\n[^1]: 注释',
};

describe('splitMarkdownBlocks', () => {
  it.each(Object.entries(SAMPLES))('%s：切块渲染和整段渲染一样', (_, text) => {
    expect(chunked(text)).toBe(whole(text));
  });

  it('只在顶格的空行后切；围栏里的空行、列表续段、松散列表不切', () => {
    expect(splitMarkdownBlocks(SAMPLES.paragraphs)).toHaveLength(4);
    expect(splitMarkdownBlocks(SAMPLES.fence)).toEqual(['看代码：\n', '```ts\nconst a = 1;\n\nconst b = 2;\n```\n', '完了']);
    expect(splitMarkdownBlocks(SAMPLES.listContinuation)).toEqual(['- 第一项\n\n  第一项的续段\n- 第二项\n', '收尾一段']);
    expect(splitMarkdownBlocks(SAMPLES.looseList)).toEqual(['1. 一\n\n2. 二\n\n3. 三\n', '后面一段']);
  });

  it('有引用式链接定义或脚注：整段不切', () => {
    expect(splitMarkdownBlocks(SAMPLES.refLink)).toEqual([SAMPLES.refLink]);
    expect(splitMarkdownBlocks(SAMPLES.footnote)).toEqual([SAMPLES.footnote]);
  });

  it('流式变长：前面写完的块文字不再变（memo 能命中）', () => {
    const full = SAMPLES.paragraphs;
    let prev: string[] = [];
    for (let n = 1; n <= full.length; n++) {
      const cur = splitMarkdownBlocks(full.slice(0, n));
      // 除了上一次的最后一块（正在写），之前的块都原样保留
      for (let i = 0; i < prev.length - 1; i++) expect(cur[i]).toBe(prev[i]);
      prev = cur;
    }
    expect(prev.join('\n')).toBe(full);
  });
});
