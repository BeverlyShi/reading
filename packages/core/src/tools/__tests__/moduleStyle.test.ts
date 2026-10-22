// @vitest-environment node
/**
 * React 模块的样式自查（moduleStyle）：六类各有命中例子、带 hover: / md: 前缀也能命中、样例去重最多 3 个；
 * 语义色、合规字号、任意值尺寸等不误伤。skill 范例全部合规由根目录 tests/pluginSkills.test.ts 守着。
 */

import { describe, expect, it } from 'vitest';

import { checkModuleStyle } from '../moduleStyle.js';

const wrap = (classes: string) => `export default () => <div className="${classes}">x</div>`;
const kinds = (source: string) => checkModuleStyle(source).map(issue => issue.kind);
const samplesOf = (source: string, kind: string) => checkModuleStyle(source).find(issue => issue.kind === kind)?.samples;

describe('checkModuleStyle', () => {
  it('色板类名：各前缀与透明度都认，带前缀的连前缀一起出样例', () => {
    expect(samplesOf(wrap('bg-blue-500 p-2'), 'palette-color')).toEqual(['bg-blue-500']);
    expect(samplesOf(wrap('hover:text-emerald-600'), 'palette-color')).toEqual(['hover:text-emerald-600']);
    expect(samplesOf(wrap('border-gray-200/50'), 'palette-color')).toEqual(['border-gray-200/50']);
    expect(samplesOf(wrap('md:dark:fill-rose-950 from-sky-50 to-indigo-900'), 'palette-color'))
      .toEqual(['md:dark:fill-rose-950', 'from-sky-50', 'to-indigo-900']);
    expect(kinds(wrap('bg-black text-white bg-white/80'))).toEqual([]);
  });

  it('写死的色值：任意值颜色类名、整串色号字符串、rgb()/hsl() 字符串；var() 不算', () => {
    expect(samplesOf(wrap('bg-[#fff] text-[rgb(0,0,0)] border-[oklch(0.5_0.1_200)]'), 'raw-color'))
      .toEqual(['bg-[#fff]', 'text-[rgb(0,0,0)]', 'border-[oklch(0.5_0.1_200)]']);
    expect(samplesOf('const c = "#333"; const d = \'#ff0000\'; const e = `#ff000080`', 'raw-color'))
      .toEqual(['"#333"', '\'#ff0000\'', '`#ff000080`']);
    expect(samplesOf('<div style={{ color: "rgba(0,0,0,.5)", background: \'hsl(200 50% 50%)\' }} />', 'raw-color'))
      .toEqual(['"rgba(0,0,0,.5)"', '\'hsl(200 50% 50%)\'']);
    expect(kinds('const config = { a: { color: "var(--chart-1)" }, b: { color: "hsl(var(--chart-2))" } }; const x = "#heading"')).toEqual([]);
    expect(kinds(wrap('fill-[var(--color-x)]'))).toEqual([]);
  });

  it('dark: 前缀', () => {
    expect(samplesOf(wrap('dark:bg-muted md:dark:text-foreground'), 'dark-variant')).toEqual(['dark:bg-muted', 'md:dark:text-foreground']);
    expect(kinds('const theme = { light: "", dark: "" }')).toEqual([]);
  });

  it('space-x / space-y，含负值与前缀', () => {
    expect(samplesOf(wrap('space-y-2 -space-x-1 md:space-y-1.5'), 'space-utility')).toEqual(['space-y-2', '-space-x-1', 'md:space-y-1.5']);
  });

  it('字重：只认 font-normal / font-semibold', () => {
    expect(samplesOf(wrap('font-medium hover:font-bold font-[500]'), 'font-weight')).toEqual(['font-medium', 'hover:font-bold', 'font-[500]']);
    expect(kinds(wrap('font-normal font-semibold font-mono'))).toEqual([]);
  });

  it('字号：text-lg 及以上、规范外的像素值', () => {
    expect(samplesOf(wrap('text-lg md:text-2xl text-9xl'), 'font-size')).toEqual(['text-lg', 'md:text-2xl', 'text-9xl']);
    expect(samplesOf(wrap('text-[15px] text-[12.5px] text-[13px]'), 'font-size')).toEqual(['text-[15px]', 'text-[12.5px]']);
    expect(kinds(wrap('text-[10px] text-[11px] text-[12px] text-[13px] text-[14px] text-[16px]'))).toEqual([]);
  });

  it('合规写法不误伤', () => {
    const ok = wrap('text-muted-foreground text-primary text-success bg-success/10 text-xs text-sm text-base h-[220px] gap-2 '
      + 'bg-muted border ring-offset-background tabular-nums text-left text-foreground/80');
    expect(checkModuleStyle(ok)).toEqual([]);
    expect(checkModuleStyle('<img src="/img/bg-red-500.png" />')).toEqual([]);
  });

  it('样例去重，最多 3 个；多类按固定顺序', () => {
    expect(samplesOf(wrap('bg-red-500 bg-red-500 bg-red-600 bg-red-700 bg-red-800'), 'palette-color'))
      .toEqual(['bg-red-500', 'bg-red-600', 'bg-red-700']);
    expect(kinds(wrap('text-xl font-bold space-y-1 dark:bg-muted bg-[#000] bg-zinc-100')))
      .toEqual(['palette-color', 'raw-color', 'dark-variant', 'space-utility', 'font-weight', 'font-size']);
  });
});
