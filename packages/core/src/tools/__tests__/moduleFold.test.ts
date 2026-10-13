/**
 * moduleFold：模块折成占位、按占位还原——标题里的 ] 与换行、挪了缩进的占位、占位不独占一行。
 */

import { describe, it, expect } from 'vitest';

import { collapseModules, expandModules } from '../moduleFold.js';
import { McpToolError } from '../types.js';

const block = (title: string) =>
  `\`\`\`reading-module ${JSON.stringify({ version: 1, title, format: 'html', layout: 'block', width: 100 })}\n<p>a</p>\n\n<p>b</p>\n\`\`\``;

describe('collapseModules / expandModules', () => {
  it('占位一行、按出现顺序编号；标题里的 ] 与换行换成空格；还原逐字节一致', () => {
    const md = `前\n\n${block('a]b\nc')}\n\n${block('二')}\n`;
    const { text, modules } = collapseModules(md);
    expect(text).toBe('前\n\n[reading-module m1: a b c (html, code omitted)]\n\n[reading-module m2: 二 (html, code omitted)]\n');
    expect(expandModules(text, modules)).toBe(md);
  });

  it('JSON 坏了的块也折叠，格式记 unknown', () => {
    const { text } = collapseModules('```reading-module {"a":\nx\n```');
    expect(text).toBe('[reading-module m1:  (unknown, code omitted)]');
  });

  it('占位挪到别的缩进：整段按新缩进重排', () => {
    const listed = block('列').split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
    const { modules } = collapseModules(`- 项\n${listed}`);
    expect(expandModules('[reading-module m1: 列]', modules)).toBe(block('列'));
    expect(expandModules('- 项\n  [reading-module m1: 列]', modules)).toBe(`- 项\n${listed}`);
  });

  it('占位前后接了别的文字 → 拒绝', () => {
    const { modules } = collapseModules(block('x'));
    expect(() => expandModules('看 [reading-module m1: x]', modules)).toThrow(McpToolError);
    expect(() => expandModules('[reading-module m1: x] 之后', modules)).toThrow(/单独占一行/);
  });
});
