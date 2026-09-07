import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { GraphNodeGlyph } from '../GraphNodeGlyph';
import type { RelationMapNode } from '@/services/wiki/relationMapTypes';

const node: RelationMapNode = { id: 'page:concepts/a.md', type: 'concept', title: '足够长的中文标题应该省略而不是缩小字体', summary: '完整摘要', available: true, outputCitations: 0 };

describe('GraphNodeGlyph', () => {
  it('焦点保留类型色，引用状态只控制填充，完整信息可悬停读取', () => {
    const { container } = render(<svg><GraphNodeGlyph node={node} x={50} y={50} focused previewed cited={false} /></svg>);
    expect(container.querySelector('[data-glyph]')?.getAttribute('fill')).toBe('var(--background)');
    expect(container.querySelector('[data-glyph]')?.getAttribute('stroke')).toBe('var(--type-article)');
    expect(container.querySelector('[data-focus-ring]')).toBeTruthy();
    expect(container.querySelector('[data-preview-ring]')).toBeTruthy();
    expect(container.querySelector('title')?.textContent).toContain(node.summary);
    expect(container.querySelector('text')?.textContent).toContain('…');
    expect(container.querySelector('text')?.getAttribute('font-size')).toBe('12');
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

  it('输出是方形、书是菱形，不可用书仍可在大图键盘聚焦', () => {
    const onClick = vi.fn();
    const { container, rerender } = render(<svg><GraphNodeGlyph node={{ ...node, type: 'output' }} x={0} y={0} /></svg>);
    expect(container.querySelector('rect[data-glyph]')).toBeTruthy();
    rerender(<svg><GraphNodeGlyph node={{ ...node, type: 'book', available: false }} x={0} y={0} onClick={onClick} /></svg>);
    expect(container.querySelector('path[data-glyph]')).toBeTruthy();
    fireEvent.keyDown(container.querySelector('[role="button"]')!, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledOnce();
  });
});
