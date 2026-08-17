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

  // 阅读态收干净：内容卡是成品而不是待填表单——空的可选字段与添加类入口默认不占位，
  // 只在悬停积木（group/sec）或字段正在编辑（focus-within）时现形。
  describe('阅读态收干净', () => {
    /** 空字段的显隐容器（占位灰字 span → EditableText 壳 → 显隐容器） */
    const wrapOf = (placeholder: string) => screen.getByText(placeholder).parentElement!.parentElement!;
    /** 有值字段的显隐容器（EditableText 壳直接渲值 → 上一层是显隐容器） */
    const wrapOfValue = (text: string) => screen.getByText(text).parentElement!;

    it('空的可选字段（时间 / 回环 / 出处 / 小标题）默认隐藏，悬停才现形', () => {
      render(<MaterialSections materials={[
        mat('m1', { block: { type: 'timeline', title: '', items: [{ time: '', label: '先检视' }] } }),
        mat('m2', { block: { type: 'quote', title: '原话', body: '读书是与作者对话', source: '' } }),
      ]} onSave={vi.fn()} onRemove={vi.fn()} />);

      for (const ph of ['时间', '回环说明（可选）', '— 出处（可选）', '小标题（可选）']) {
        expect(wrapOf(ph).className).toContain('hidden');
        expect(wrapOf(ph).className).toContain('group-hover/sec');
        expect(wrapOf(ph).className).toContain('focus-within');
      }
    });

    it('可选字段有值时照常常驻（不进悬停态）', () => {
      render(<MaterialSections materials={[
        mat('m1', { block: { type: 'timeline', title: '三板块', items: [{ time: '第一板块', label: '怎么读一本书' }], loop: '回到检视' } }),
      ]} onSave={vi.fn()} onRemove={vi.fn()} />);

      expect(wrapOfValue('第一板块').className).not.toContain('hidden');
      expect(wrapOfValue('三板块').className).not.toContain('hidden');
      expect(wrapOfValue('回到检视').className).toContain('flex');
      expect(wrapOfValue('回到检视').className).not.toContain('hidden');
    });

    it('添加类入口（＋ 清单项 / ＋ 行 / ＋ 列 / ＋ 时间节点）收进悬停态', () => {
      render(<MaterialSections materials={[
        mat('m1', { block: { type: 'list', title: '三步法', items: ['检视'] } }),
        mat('m2', { block: { type: 'table', title: '对照', headers: ['板块', '重点'], rows: [['第一板块', '检视']] } }),
        mat('m3', { block: { type: 'timeline', title: '链条', items: [{ time: '第一步', label: '检视' }] } }),
      ]} onSave={vi.fn()} onRemove={vi.fn()} />);

      for (const label of ['＋ 清单项', '＋ 行', '＋ 列', '＋ 时间节点']) {
        expect(screen.getByText(label).className).toContain('hidden');
        expect(screen.getByText(label).className).toContain('group-hover/sec');
      }
    });

    it('必填内容为空仍给占位提示（正文 / 清单项 / 时间线 label）', () => {
      render(<MaterialSections materials={[
        mat('m1', { block: { type: 'text', title: '主题', body: '' } }),
        mat('m2', { block: { type: 'timeline', title: '链条', items: [{ time: '第一步', label: '' }] } }),
      ]} onSave={vi.fn()} onRemove={vi.fn()} />);

      expect(screen.getByText('输入正文…').parentElement!.className).not.toContain('hidden');
      expect(screen.getByText('发生了什么…').parentElement!.className).not.toContain('hidden');
    });
  });

  it('0 条材料：卡照常出（卡头 + 添加内容），可手工加第一条', () => {
    const onAdd = vi.fn();
    render(<MaterialSections materials={[]} title="空观点" onSave={vi.fn()} onAdd={onAdd} />);

    expect(screen.getByText('空观点')).toBeTruthy();
    expect(screen.getByText('0 条')).toBeTruthy();
    expect(screen.getByText('添加内容')).toBeTruthy();
  });
});
