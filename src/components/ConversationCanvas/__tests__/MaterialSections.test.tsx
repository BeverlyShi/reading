/**
 * MaterialSections.test.tsx — 内容卡里的材料区（大纲 2.0 · 批次二）
 *
 * 验收：每条材料渲成一个积木分节（小标题 = 材料主题，正文按积木类型渲染），存量纯文本
 * 材料降级为文本积木；可编辑态改积木即回调 onSave(materialId, block)；只读态不出加块入口。
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MaterialSections } from '../canvasNodeSections';
import type { CanvasMaterial } from '@/services/canvasService';

const mat = (id: string, over: Partial<CanvasMaterial> = {}): CanvasMaterial => ({
  id, clusterId: 'c1', content: '归纳后的材料',
  block: { type: 'text', title: '主题', body: '归纳后的材料' },
  role: null, sourceMessageId: null, origin: 'ai', orderIndex: 1000, createdAt: 1, ...over,
});

describe('MaterialSections', () => {
  it('每条材料渲成一个积木分节：小标题 = 材料主题，正文按类型渲染', () => {
    render(<MaterialSections materials={[
      mat('m1', { block: { type: 'text', title: '实验结论', body: '先检视再精读，理解度提高' } }),
      mat('m2', { block: { type: 'list', title: '三步法', items: ['检视', '分析', '主题'] } }),
    ]} />);

    expect(screen.getByText('实验结论')).toBeTruthy();
    expect(screen.getByText('先检视再精读，理解度提高')).toBeTruthy();
    expect(screen.getByText('三步法')).toBeTruthy();
    expect(screen.getByText('检视')).toBeTruthy();
    expect(screen.getByText('清单')).toBeTruthy(); // 类型徽章
    expect(screen.getByText('2 条')).toBeTruthy();
  });

  it('存量纯文本材料（无积木）降级为文本积木照常显示', () => {
    render(<MaterialSections materials={[{ id: 'm1', content: '存量的一段纯文本' }]} />);
    expect(screen.getByText('存量的一段纯文本')).toBeTruthy();
  });

  it('只读态（不传 onSave/onAdd）不出编辑器与加块入口', () => {
    render(<MaterialSections materials={[mat('m1')]} />);
    expect(screen.queryByText('添加内容')).toBeNull();
    fireEvent.doubleClick(screen.getByText('归纳后的材料'));
    expect(document.querySelector('[contenteditable]')).toBeNull();
  });

  it('可编辑态：改积木正文 → onSave(材料 id, 新积木)', () => {
    const onSave = vi.fn();
    render(<MaterialSections materials={[mat('m1')]} onSave={onSave} onAdd={vi.fn()} onRemove={vi.fn()} />);

    fireEvent.doubleClick(screen.getByText('归纳后的材料'));
    const box = document.querySelector('[contenteditable]')!;
    box.textContent = '用户改过的正文';
    fireEvent.blur(box);

    expect(onSave).toHaveBeenCalledWith('m1', { type: 'text', title: '主题', body: '用户改过的正文' });
  });

  it('可编辑态：「＋ 添加内容」选类型 → onAdd(类型)', () => {
    const onAdd = vi.fn();
    render(<MaterialSections materials={[]} onSave={vi.fn()} onAdd={onAdd} />);

    fireEvent.click(screen.getByText('添加内容'));
    fireEvent.click(screen.getByText('对比表'));
    expect(onAdd).toHaveBeenCalledWith('table');
  });

  it('卡头 = 节点标题（缺省回落「材料」）', () => {
    const { unmount } = render(<MaterialSections materials={[mat('m1')]} title="书的定位与作者" />);
    expect(screen.getByText('书的定位与作者')).toBeTruthy();
    expect(screen.queryByText('材料')).toBeNull();
    unmount();

    render(<MaterialSections materials={[mat('m1')]} />);
    expect(screen.getByText('材料')).toBeTruthy();
  });

  it('传 onSaveTitle：双击卡头改名 → onSaveTitle(新标题)', () => {
    const onSaveTitle = vi.fn();
    render(<MaterialSections materials={[mat('m1')]} title="旧标题" onSaveTitle={onSaveTitle} />);

    fireEvent.doubleClick(screen.getByText('旧标题'));
    const box = document.querySelector('[contenteditable]')!;
    box.textContent = '新标题';
    fireEvent.blur(box);

    expect(onSaveTitle).toHaveBeenCalledWith('新标题');
  });

  it('0 条材料：卡照常出（卡头 + 添加内容），可手工加第一条', () => {
    const onAdd = vi.fn();
    render(<MaterialSections materials={[]} title="空观点" onSave={vi.fn()} onAdd={onAdd} />);

    expect(screen.getByText('空观点')).toBeTruthy();
    expect(screen.getByText('0 条')).toBeTruthy();
    expect(screen.getByText('添加内容')).toBeTruthy();
  });
});
