/**
 * 阅读器数学公式渲染（KaTeX）
 *
 * 覆盖：
 *   - 定界符检测：含公式才跑渲染，普通文章零开销
 *   - 行内 / 块级四种定界符都能渲染成 .katex 节点，正文里不再留裸定界符
 *   - 代码块里的 $ 不当公式；写坏的 LaTeX 不抛异常、保留原文
 *   - 只改行内内容，不增删块级节点（阅读进度 para:N 依赖块级节点顺序）
 */

import { describe, it, expect } from 'vitest';
import { hasMathDelimiters, renderMathIn } from '../src/services/mathRender';

function mount(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

describe('公式检测', () => {
  it('出现任一定界符才认为有公式', () => {
    expect(hasMathDelimiters('<p>损失是 $L = \\sum x$</p>')).toBe(true);
    expect(hasMathDelimiters('<p>$$\\int_0^1 x\\,dx$$</p>')).toBe(true);
    expect(hasMathDelimiters('<p>\\(a+b\\)</p>')).toBe(true);
    expect(hasMathDelimiters('<p>\\[a+b\\]</p>')).toBe(true);
  });

  it('普通文章不触发渲染', () => {
    expect(hasMathDelimiters('<p>一段没有公式的中文正文</p><h2>小标题</h2>')).toBe(false);
  });
});

describe('渲染', () => {
  it('行内与块级公式都换成 KaTeX 节点，裸定界符消失', () => {
    const el = mount(
      '<p>能量 $E = mc^2$ 就这样</p>' +
      '<p>$$\\int_0^1 x\\,dx$$</p>' +
      '<p>又一个 \\(a + b\\)</p>' +
      '<p>\\[c + d\\]</p>',
    );
    renderMathIn(el);

    expect(el.querySelectorAll('.katex').length).toBe(4);
    expect(el.querySelectorAll('.katex-display').length).toBe(2); // $$…$$ 与 \[…\]
    expect(el.textContent).not.toContain('$');
    expect(el.textContent).not.toContain('\\(');
    expect(el.textContent).not.toContain('\\[');
    expect(el.textContent).toContain('能量');
    expect(el.textContent).toContain('就这样');
  });

  it('代码块里的 $ 不当公式', () => {
    const el = mount('<pre><code>echo $HOME && echo $PATH</code></pre>');
    renderMathIn(el);

    expect(el.querySelectorAll('.katex').length).toBe(0);
    expect(el.textContent).toBe('echo $HOME && echo $PATH');
  });

  it('写坏的 LaTeX 不抛异常', () => {
    const el = mount('<p>$\\frac{1}{$</p>');
    expect(() => renderMathIn(el)).not.toThrow();
  });

  it('不增删块级节点，段落索引不受影响', () => {
    const el = mount(
      '<p>前言</p><p>公式 $x^2$ 在这</p><li>$$y^2$$</li><blockquote>引用</blockquote>',
    );
    const before = Array.from(el.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote'));
    renderMathIn(el);
    const after = Array.from(el.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote'));

    expect(after).toEqual(before);
  });
});
