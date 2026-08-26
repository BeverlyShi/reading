/**
 * canvasStyleStore.test.tsx — 画布样式预设的内存层（画布资产 V2 · 批 3）
 *
 * 钉住「注在哪一层」这件事：画布底色（--canvas-bg）画在工作台那一列上，所以预设与预览的
 * token 得由 useCanvasStyleVars 交到那一层写成内联变量，退出预览要原样退回去（回落 :root
 * 的默认值）。区域级那层不掺和——它写在各自的节点上，靠 DOM 级联压过画布级。
 */
import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import type { CSSProperties } from 'react';

import { useCanvasStyleStore, useCanvasStyleVars, canvasStyleTokensFor } from '../canvasStyleStore';

/** 探针：把 hook 给的那份变量原样写成内联样式，跟工作台列上的写法一致 */
function Probe() {
  const vars = useCanvasStyleVars();
  return <div data-testid="col" style={vars as CSSProperties} />;
}

const bg = () => screen.getByTestId('col').style.getPropertyValue('--canvas-bg');

beforeEach(() => {
  useCanvasStyleStore.getState().reset();
});

describe('画布级样式变量', () => {
  it('没有预设时一个变量都不注，交给 :root 的默认值', () => {
    render(<Probe />);
    expect(screen.getByTestId('col').getAttribute('style')).toBeFalsy();
  });

  it('画布级预设注上去，预览压在它上面', () => {
    useCanvasStyleStore.setState({ canvas: { '--canvas-bg': '#eaedf3', '--canvas-node': '#ffffff' } });
    render(<Probe />);
    expect(bg()).toBe('#eaedf3');

    act(() => useCanvasStyleStore.getState().setPreview('暖色', { '--canvas-bg': '#f4ece1' }));
    expect(bg()).toBe('#f4ece1');
    // 预览只覆盖它写到的那几个，其余照旧
    expect(screen.getByTestId('col').style.getPropertyValue('--canvas-node')).toBe('#ffffff');
  });

  it('退出预览回到画布级那一份', () => {
    useCanvasStyleStore.setState({ canvas: { '--canvas-bg': '#eaedf3' } });
    render(<Probe />);
    act(() => useCanvasStyleStore.getState().setPreview('暖色', { '--canvas-bg': '#f4ece1' }));
    act(() => useCanvasStyleStore.getState().clearPreview());
    expect(bg()).toBe('#eaedf3');
  });

  it('区域级覆盖不进这一层，只在区域自己的合并里', () => {
    useCanvasStyleStore.setState({
      canvas: { '--canvas-bg': '#eaedf3' },
      regions: new Map([['rg-1', { '--canvas-node': '#111111' }]]),
    });
    render(<Probe />);
    expect(screen.getByTestId('col').style.getPropertyValue('--canvas-node')).toBe('');
    expect(canvasStyleTokensFor('rg-1')['--canvas-node']).toBe('#111111');
  });
});
