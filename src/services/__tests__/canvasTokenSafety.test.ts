/**
 * canvasTokenSafety.test.ts — 注进沙箱的 CSS 变量值那道闸门（画布资产 V2.1 · 批 1）
 *
 * 这道闸门同时守着皮肤文档与组件文档，规则松一点就是一个改写整份样式表的口子，
 * 所以两头都要钉死：设计 token 该有的写法（阴影的逗号括号、字体族的引号）必须放行，
 * 能闭合标签 / 另起一条声明 / 拉远程资源的写法必须拒。
 */
import { describe, it, expect } from 'vitest';
import { sanitizeCanvasTokens, isSafeCanvasTokenValue } from '../canvas/tokenSafety';

describe('sanitizeCanvasTokens', () => {
  it('AC-放行：颜色 / 尺寸 / 阴影 / 字体族这些设计 token 该有的写法都过', () => {
    const out = sanitizeCanvasTokens({
      '--canvas-accent': '#3457d5',
      '--canvas-bg': 'rgba(255, 255, 255, .5)',
      '--canvas-shadow-card': '0 1px 2px rgba(30,41,80,.05), 0 8px 22px rgba(30,41,80,.08)',
      '--canvas-font-body': 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
      '--canvas-pad-card': '10px 14px 16px',
      '--canvas-lh-body': '1.7',
      '--canvas-fw-title': '600',
      '--canvas-radius-chip': '999px',
    });

    expect(Object.keys(out)).toHaveLength(8);
    expect(out['--canvas-shadow-card']).toBe('0 1px 2px rgba(30,41,80,.05), 0 8px 22px rgba(30,41,80,.08)');
    expect(out['--canvas-font-body']).toContain('"PingFang SC"');
  });

  it('AC-拒收：能逃出变量值的写法一律丢掉', () => {
    const out = sanitizeCanvasTokens({
      '--a': 'red;}body{background:url(evil)',
      '--b': '</style><script>alert(1)</script>',
      '--c': 'url(https://evil.example/x.png)',
      '--d': 'URL("data:image/png;base64,AAA")',
      '--e': '@import "evil.css"',
      '--f': 'red\\3c /style\\3e ',
      '--g': '   ',
    });

    expect(out).toEqual({});
  });

  it('AC-名字：只放行 --foo 形状，其余整条丢掉', () => {
    const out = sanitizeCanvasTokens({
      '--canvas-accent': '#fff',
      'canvas-no-dashes': '#fff',
      '-canvas-one-dash': '#fff',
      '--canvas_underscore': '#fff',
      '--canvas-accent:x;--evil': '#fff',
    });

    expect(Object.keys(out)).toEqual(['--canvas-accent']);
  });

  it('AC-trim：值两头的空白收掉，非字符串当没有', () => {
    const out = sanitizeCanvasTokens({
      '--canvas-accent': '  #3457d5  ',
      '--canvas-num': 12 as unknown as string,
    });

    expect(out).toEqual({ '--canvas-accent': '#3457d5' });
    expect(isSafeCanvasTokenValue(12)).toBe(false);
    expect(isSafeCanvasTokenValue(undefined)).toBe(false);
  });
});
