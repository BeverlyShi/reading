/**
 * 消毒白名单 · 内联 style 的选择性放行
 *
 * 覆盖：
 *   - 排版类声明（对齐、缩进、字号、间距等）原样保留——微信公众号文章全靠这些撑排版
 *   - 非白名单声明（颜色、定位、显示）被剥；全剥光时整个 style 属性消失
 *   - 值安全：括号（url()/calc()/expression()）、引号、反斜杠、javascript 字样整条丢弃
 *   - style 标签仍被整体剥除，referrerpolicy hook 不受影响
 */

import { describe, it, expect } from 'vitest';
import { sanitizeArticleHtml } from '../src/services/htmlSanitize';

/** 从消毒结果里取出第一个元素的 style 属性值，没有则返回 null */
function styleOf(html: string): string | null {
  const doc = new DOMParser().parseFromString(sanitizeArticleHtml(html), 'text/html');
  return doc.body.firstElementChild?.getAttribute('style') ?? null;
}

describe('排版类声明放行', () => {
  it('text-align / text-indent 完整保留', () => {
    const style = styleOf('<p style="text-align: center; text-indent: 2em;">正文</p>');
    expect(style).toContain('text-align: center');
    expect(style).toContain('text-indent: 2em');
  });

  it('字号、行高、间距、边框等常见排版属性都在白名单里', () => {
    const style = styleOf(
      '<p style="font-size: 17px; line-height: 1.75; margin: 0 0 16px; padding-left: 8px; ' +
        'letter-spacing: 0.5px; border-left: 3px solid; max-width: 100%; vertical-align: middle;">x</p>',
    );
    for (const decl of [
      'font-size: 17px',
      'line-height: 1.75',
      'margin: 0 0 16px',
      'padding-left: 8px',
      'letter-spacing: 0.5px',
      'border-left: 3px solid',
      'max-width: 100%',
      'vertical-align: middle',
    ]) {
      expect(style).toContain(decl);
    }
  });

  it('属性名大小写不敏感', () => {
    expect(styleOf('<p style="TEXT-ALIGN: center">x</p>')).toContain('text-align: center');
  });
});

describe('非白名单声明被剥', () => {
  it('颜色与定位剥掉，只留 text-align', () => {
    const style = styleOf('<section style="color: red; text-align: right; position: fixed;">x</section>');
    expect(style).toBe('text-align: right');
  });

  it('暗色主题杀手（color / background）与 display、opacity、z-index 一律不放行', () => {
    const style = styleOf(
      '<div style="color:#333; background-color:#fff; display:none; visibility:hidden; ' +
        'float:left; opacity:0; z-index:9999; width: 60%;">x</div>',
    );
    expect(style).toBe('width: 60%');
  });

  it('全部被剥时整个 style 属性消失，不留空壳', () => {
    const html = sanitizeArticleHtml('<p style="color: red; background: url(http://x/y)">正文</p>');
    expect(html).not.toContain('style');
    expect(styleOf('<p style="color: red; background: url(http://x/y)">正文</p>')).toBeNull();
  });
});

describe('值安全', () => {
  it('含括号的值（calc / url / expression）整条丢弃，正常声明不受牵连', () => {
    const style = styleOf(
      '<p style="width: calc(100% - 10px); background-image:url(http://x/y.png); ' +
        'font-size: 17px; margin: 0 0 16px">x</p>',
    );
    expect(style).toBe('font-size: 17px; margin: 0 0 16px');
  });

  it('引号、反斜杠转义、javascript 字样的值都丢弃', () => {
    expect(styleOf('<p style="width: \\77 idth; text-align: left">x</p>')).toBe('text-align: left');
    expect(styleOf(`<p style="font-size: '17px'; text-align: left">x</p>`)).toBe('text-align: left');
    expect(styleOf('<p style="width: javascript:alert(1); text-align: left">x</p>')).toBe('text-align: left');
  });

  it('畸形声明被忽略且不抛异常', () => {
    expect(() => sanitizeArticleHtml('<p style=";;: ;text-align:;:center;">x</p>')).not.toThrow();
    expect(styleOf('<p style=";;: ;text-align:;:center; text-indent: 2em">x</p>')).toBe('text-indent: 2em');
  });

  it('过滤后超过 1000 字符的病态输入整体丢弃', () => {
    const huge = Array.from({ length: 200 }, (_, i) => `margin-top: ${i}px`).join('; ');
    expect(styleOf(`<p style="${huge}">x</p>`)).toBeNull();
  });
});

describe('现有白名单行为不回归', () => {
  it('style 标签仍被整体剥除（只放行内联属性，不放行样式表）', () => {
    const html = sanitizeArticleHtml('<style>p{color:red}</style><p style="text-align:center">x</p>');
    expect(html).not.toContain('<style');
    expect(html).not.toContain('color:red');
    expect(html).toContain('text-align: center');
  });

  it('图片仍被强制加上 referrerpolicy', () => {
    expect(sanitizeArticleHtml('<img src="https://mmbiz.qpic.cn/a.png" style="max-width: 100%">'))
      .toContain('referrerpolicy="no-referrer"');
  });

  it('script 与 javascript: 链接仍被拦', () => {
    expect(sanitizeArticleHtml('<script>alert(1)</script><p style="text-align:center">x</p>')).not.toContain('alert');
    expect(sanitizeArticleHtml('<a href="javascript:alert(1)" style="text-align:center">x</a>')).not.toContain('javascript:');
  });
});

describe('微信文章片段整体过消毒', () => {
  it('排版类声明保留、颜色类剥净', () => {
    const wechat = `
      <section style="margin: 0 8px; line-height: 1.75;" data-role="outer">
        <section style="text-align: center; margin-bottom: 16px;">
          <img src="https://mmbiz.qpic.cn/mmbiz_jpg/abc/640" style="max-width: 100%; width: 578px; height: auto;">
        </section>
        <p style="text-indent: 2em; font-size: 17px; color: rgb(51, 51, 51); background-color: rgb(255, 255, 255);">
          第一段正文。
        </p>
        <p style="text-align: justify; letter-spacing: 0.5px; text-decoration: none;">
          <strong style="font-weight: bold; color: #e53333;">重点</strong>后面的话。
        </p>
      </section>
    `;
    const html = sanitizeArticleHtml(wechat);

    for (const decl of [
      'line-height: 1.75',
      'text-align: center',
      'margin-bottom: 16px',
      'max-width: 100%',
      'text-indent: 2em',
      'font-size: 17px',
      'text-align: justify',
      'letter-spacing: 0.5px',
      'text-decoration: none',
      'font-weight: bold',
    ]) {
      expect(html).toContain(decl);
    }

    expect(html).not.toContain('color');
    expect(html).not.toContain('rgb(');
    expect(html).not.toContain('#e53333');
    // height: auto 是白名单里的，被保留；这里顺带确认 section 嵌套结构没被吃掉
    expect(html).toContain('height: auto');
    expect(html.match(/<section/g)?.length).toBe(2);
  });
});
