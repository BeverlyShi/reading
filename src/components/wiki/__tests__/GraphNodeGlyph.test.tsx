import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { GraphNodeGlyph, INK } from '../GraphNodeGlyph';
import type { RelationMapNode } from '@/services/wiki/relationMapTypes';

const node: RelationMapNode = { id: 'page:concepts/a.md', type: 'concept', title: '足够长的中文标题应该省略而不是缩小字体', summary: '完整摘要', available: true, outputCitations: 0 };
const pillOf = (container: HTMLElement) => container.querySelector('rect[data-pill]');

describe('GraphNodeGlyph', () => {
  it('照原型画成白色胶囊：小类型标记 + 一行名字（放不下省略号），完整信息可悬停读取', () => {
    const { container } = render(<svg><GraphNodeGlyph node={{ ...node, type: 'book', bookFormat: 'pdf' }} x={50} y={50} /></svg>);
    const pill = pillOf(container)!;
    expect(pill.getAttribute('height')).toBe('22');
    expect(pill.getAttribute('rx')).toBe('11');
    expect(pill.getAttribute('fill')).toBe('var(--background)');
    expect(Number(pill.getAttribute('width'))).toBeLessThanOrEqual(104);
    const text = container.querySelector('text')!;
    expect(text.textContent).toContain('…');
    expect(text.getAttribute('font-size')).toBe('11');
    expect(text.getAttribute('fill')).toBe(INK[900]);
    expect(container.querySelector('[data-glyph]')?.getAttribute('fill')).toBe('var(--type-pdf)');
    expect(container.querySelector('title')?.textContent).toContain('足够长的中文标题');
  });

  it('正开着的那一页、大图里选中的那一个是黑色胶囊、白字、大一号；已开着不加边框，未引用画虚线空心', () => {
    const { container, rerender } = render(<svg><GraphNodeGlyph node={node} x={0} y={0} current /></svg>);
    expect(pillOf(container)?.getAttribute('fill')).toBe('#1a1a1a');
    expect(pillOf(container)?.getAttribute('height')).toBe('26');
    expect(container.querySelector('text')?.getAttribute('fill')).toBe('#ffffff');
    expect(container.querySelector('text')?.getAttribute('font-size')).toBe('12');
    rerender(<svg><GraphNodeGlyph node={node} x={0} y={0} focused /></svg>);
    expect(pillOf(container)?.getAttribute('fill')).toBe('#1a1a1a');
    rerender(<svg><GraphNodeGlyph node={node} x={0} y={0} previewed lit /></svg>);
    expect(pillOf(container)?.getAttribute('fill')).toBe('var(--background)');
    expect(pillOf(container)?.getAttribute('stroke')).toBe('rgb(0 0 0 / 0.07)');
    rerender(<svg><GraphNodeGlyph node={node} x={0} y={0} cited={false} /></svg>);
    expect(pillOf(container)?.getAttribute('fill')).toBe('transparent');
    expect(pillOf(container)?.getAttribute('stroke-dasharray')).toBe('3 2');
  });

  it('键盘可操作交互节点；名字收起时只剩一颗小圆点、没有字也不可聚焦', () => {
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
    expect(pillOf(container)).toBeNull();
    expect(container.querySelector('rect[data-focus]')?.getAttribute('width')).toBe('28');
  });

  it('类型标记：原文按格式着色、照片集是小相框、总结方块、摘录浅灰点、概念空心圆、实体空心菱形', () => {
    const markOf = (patch: Partial<RelationMapNode>) => {
      const { container, unmount } = render(<svg><GraphNodeGlyph node={{ ...node, ...patch }} x={0} y={0} /></svg>);
      const el = container.querySelector('[data-glyph]')!;
      const attrs = { tag: el.tagName, fill: el.getAttribute('fill'), stroke: el.getAttribute('stroke'), photo: el.hasAttribute('data-photo-glyph') };
      unmount();
      return attrs;
    };
    expect(markOf({ type: 'book', bookFormat: 'article' })).toMatchObject({ tag: 'circle', fill: 'var(--type-article)' });
    expect(markOf({ type: 'book', bookFormat: 'transcript' })).toMatchObject({ tag: 'circle', fill: 'var(--type-video)' });
    expect(markOf({ type: 'book', bookFormat: 'photos' })).toMatchObject({ tag: 'rect', fill: 'none', photo: true });
    expect(markOf({ type: 'output' })).toMatchObject({ tag: 'rect', fill: INK[500] });
    expect(markOf({ type: 'excerpt' })).toMatchObject({ tag: 'circle', fill: INK[400] });
    expect(markOf({ type: 'concept' })).toMatchObject({ tag: 'circle', fill: 'none', stroke: 'var(--type-article)' });
    expect(markOf({ type: 'entity' })).toMatchObject({ tag: 'rect', fill: 'none', stroke: 'var(--type-video)' });
  });

  it('卫星（摘录）只画一个小点，命中区 20×20', () => {
    const { container } = render(<svg><GraphNodeGlyph node={{ ...node, type: 'excerpt' }} x={0} y={0} satellite focused /></svg>);
    expect(pillOf(container)).toBeNull();
    expect(container.querySelector('[data-glyph]')?.getAttribute('fill')).toBe(INK[400]);
    expect(container.querySelector('rect[data-focus]')?.getAttribute('width')).toBe('20');
    expect(container.querySelector('rect[data-focus]')?.getAttribute('height')).toBe('20');
  });

  it('不可用原文标记退成浅灰、整体变淡，仍可在大图键盘聚焦', () => {
    const onClick = vi.fn();
    const { container } = render(<svg><GraphNodeGlyph node={{ ...node, type: 'book', available: false }} x={0} y={0} onClick={onClick} /></svg>);
    expect(container.querySelector('circle[data-glyph]')?.getAttribute('fill')).toBe(INK[300]);
    expect(container.querySelector('[data-node]')?.getAttribute('opacity')).toBe('0.55');
    fireEvent.keyDown(container.querySelector('[role="button"]')!, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledOnce();
  });
});
