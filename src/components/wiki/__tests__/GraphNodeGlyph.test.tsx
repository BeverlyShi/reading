import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { GraphNodeGlyph, INK } from '../GraphNodeGlyph';
import type { RelationMapNode } from '@/services/wiki/relationMapTypes';

const node: RelationMapNode = { id: 'page:concepts/a.md', type: 'concept', title: '足够长的中文标题应该省略而不是缩小字体', summary: '完整摘要', available: true, outputCitations: 0 };

describe('GraphNodeGlyph', () => {
  it('未引用只把填充换成背景、描边沿用类型灰阶，选中是两圈，完整信息可悬停读取', () => {
    const { container } = render(<svg><GraphNodeGlyph node={node} x={50} y={50} focused previewed cited={false} /></svg>);
    expect(container.querySelector('[data-glyph]')?.getAttribute('fill')).toBe('var(--background)');
    expect(container.querySelector('[data-glyph]')?.getAttribute('stroke')).toBe(INK[400]);
    expect(container.querySelector('[data-focus-ring]')?.getAttribute('r')).toBe('9.5');
    expect(container.querySelector('[data-focus-gap]')?.getAttribute('stroke')).toBe('var(--background)');
    expect(container.querySelector('[data-preview-ring]')?.getAttribute('r')).toBe('8.5');
    expect(container.querySelector('[data-focus-ring]')).toBeTruthy();
    expect(container.querySelector('[data-preview-ring]')).toBeTruthy();
    expect(container.querySelector('title')?.textContent).toContain(node.summary);
    expect(container.querySelector('text')?.textContent).toContain('…');
    expect(container.querySelector('text')?.getAttribute('font-size')).toBe('11');
    expect(container.querySelector('text')?.getAttribute('fill')).toBe('var(--muted-foreground)');
    expect(container.querySelector('rect[data-focus]')?.getAttribute('width')).toBe('76');
  });

  it('键盘可操作交互节点，嵌在星图按钮里的被动节点没有二重button', () => {
    const onClick = vi.fn();
    const { container, rerender } = render(<svg><GraphNodeGlyph node={node} x={0} y={0} onClick={onClick} /></svg>);
    const button = container.querySelector('[role="button"]')!;
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: ' ' });
    expect(onClick).toHaveBeenCalledTimes(2);
    rerender(<svg><GraphNodeGlyph node={node} x={0} y={0} labelVisible={false} /></svg>);
    expect(container.querySelector('[role="button"]')).toBeNull();
    expect(container.querySelector('[tabindex]')).toBeNull();
    expect(container.querySelector('text')).toBeNull();
  });

  it('六类图形与灰阶按层级区分', () => {
    const glyphOf = (type: RelationMapNode['type']) => {
      const { container, unmount } = render(<svg><GraphNodeGlyph node={{ ...node, type }} x={0} y={0} /></svg>);
      const el = container.querySelector('[data-glyph]')!;
      const attrs = { tag: el.tagName, r: el.getAttribute('r'), width: el.getAttribute('width'), rx: el.getAttribute('rx'), fill: el.getAttribute('fill'), stroke: el.getAttribute('stroke'), transform: el.getAttribute('transform') };
      const text = container.querySelector('text')!;
      const label = { size: text.getAttribute('font-size'), weight: text.getAttribute('font-weight') };
      unmount();
      return { ...attrs, label };
    };
    expect(glyphOf('book')).toMatchObject({ tag: 'circle', r: '8', fill: INK[900], label: { size: '12', weight: '600' } });
    for (const type of ['source', 'output'] as const) expect(glyphOf(type)).toMatchObject({ tag: 'rect', width: '13', rx: '3', fill: INK[700] });
    expect(glyphOf('concept')).toMatchObject({ tag: 'circle', r: '4.5', fill: INK[400], label: { size: '11' } });
    expect(glyphOf('entity')).toMatchObject({ tag: 'rect', width: '9', fill: 'var(--background)', stroke: INK[500], transform: 'rotate(45 0 -8)' });
    expect(glyphOf('excerpt')).toMatchObject({ tag: 'circle', r: '3', fill: INK[300] });
    expect(glyphOf('question')).toMatchObject({ tag: 'circle', r: '7', fill: INK[100], stroke: INK[500], label: { size: '12', weight: null } });
  });

  it('卫星：内容总结缩成 7×7 浅灰小方块，摘录不变，选中圈按各自半径外扩，命中区 20×20', () => {
    const render1 = (type: RelationMapNode['type']) => render(<svg><GraphNodeGlyph node={{ ...node, type }} x={0} y={0} satellite focused /></svg>);
    const source = render1('source');
    const glyph = source.container.querySelector('[data-glyph]')!;
    expect([glyph.tagName, glyph.getAttribute('width'), glyph.getAttribute('height'), glyph.getAttribute('rx'), glyph.getAttribute('fill')]).toEqual(['rect', '7', '7', '1.5', INK[400]]);
    expect(source.container.querySelector('[data-focus-ring]')?.getAttribute('r')).toBe('8.5');
    expect(source.container.querySelector('rect[data-focus]')?.getAttribute('width')).toBe('20');
    expect(source.container.querySelector('rect[data-focus]')?.getAttribute('height')).toBe('20');
    source.unmount();
    const excerpt = render1('excerpt');
    expect(excerpt.container.querySelector('[data-glyph]')).toMatchObject({ tagName: 'circle' });
    expect(excerpt.container.querySelector('[data-glyph]')?.getAttribute('r')).toBe('3');
    expect(excerpt.container.querySelector('[data-glyph]')?.getAttribute('fill')).toBe(INK[300]);
    expect(excerpt.container.querySelector('[data-focus-ring]')?.getAttribute('r')).toBe('8');
    expect(excerpt.container.querySelector('rect[data-focus]')?.getAttribute('width')).toBe('20');
  });

  it('不可用原文退成浅灰，仍可在大图键盘聚焦', () => {
    const onClick = vi.fn();
    const { container } = render(<svg><GraphNodeGlyph node={{ ...node, type: 'book', available: false }} x={0} y={0} onClick={onClick} /></svg>);
    expect(container.querySelector('circle[data-glyph]')?.getAttribute('fill')).toBe(INK[300]);
    fireEvent.keyDown(container.querySelector('[role="button"]')!, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledOnce();
  });
});
