import { describe, expect, it } from 'vitest';
import { blocksInRange, inRuns, mergeRuns, windowCss } from '../viewportWindow';

describe('viewportWindow 的纯函数', () => {
  it('mergeRuns：重叠与相邻的段并起来，空段丢掉', () => {
    expect(mergeRuns([[10, 20], [0, 3], [4, 6], [18, 25], [30, 29]])).toEqual([[0, 6], [10, 25]]);
    expect(inRuns([[0, 6], [10, 25]], 8)).toBe(false);
    expect(inRuns([[0, 6], [10, 25]], 25)).toBe(true);
  });

  it('blocksInRange：按块高找出与区间相交的块', () => {
    const heights = [100, 100, 100, 100, 100];
    expect(blocksInRange(heights, 0, 150)).toEqual([0, 1]);
    expect(blocksInRange(heights, 250, 320)).toEqual([2, 3]);
    // 区间在文末之后：落到最后一块
    expect(blocksInRange(heights, 900, 1200)).toEqual([4, 4]);
    // 区间在开头之前
    expect(blocksInRange(heights, -500, -100)).toEqual([0, 0]);
    expect(blocksInRange([], 0, 100)).toBeNull();
  });

  it('windowCss：窗口外隐藏，段前补外边距、末尾补内边距；下标按根的子元素数（挂件也算）', () => {
    const css = windowCss('.ProseMirror[data-vwin="1"]', [[2, 4], [9, 9]], [1, 2, 3, 5, 6, 7, 8, 9, 10, 11], [180, 240], 60);
    expect(css).toContain('> :not(.ProseMirror-widget):not(:nth-child(n+3):nth-child(-n+6), :nth-child(11)) { display: none !important; }');
    expect(css).toContain('> :nth-child(3) { margin-top: 180px !important; }');
    expect(css).toContain('> :nth-child(11) { margin-top: 240px !important; }');
    expect(css).toContain('.ProseMirror[data-vwin="1"] { padding-bottom: 60px !important; }');
    // 从第 0 块开始、到最后一块结束：不补
    expect(windowCss('.x', [[0, 9]], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [0], 0)).not.toContain('margin-top');
    expect(windowCss('.x', [], [], [], 0)).toBe('');
  });
});
