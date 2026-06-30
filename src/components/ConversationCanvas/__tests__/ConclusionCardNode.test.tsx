/**
 * ConclusionCardNode.test.tsx — BEV-285 / 阶段2 结论卡渲染（岛模式）
 *
 * jsdom 组件测试：验证卡按 archetype 渲染、可点要点触发下钻、抽屉显示积木 + 跳书回调。
 * 不依赖 Tauri / xyflow 运行时（直接渲染组件）。
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ConclusionCardNodeComp, ConclusionDrillDrawer, estimateCardSize, type ConclusionCardData } from '../ConclusionCardNode';
import type { NodeDetail } from '@/services/canvasService';

function data(partial: Partial<ConclusionCardData>): ConclusionCardData {
  return {
    clusterId: 'c1', title: '主题', headline: '一句话结论', archetype: 'points',
    items: [], expanded: true, onToggleExpand: vi.fn(), onOpenDrill: vi.fn(), ...partial,
  };
}

describe('ConclusionCardNode', () => {
  it('要点式：渲染结论 + 版式标签 + 所有要点；点可下钻的要点触发 onOpenDrill', () => {
    const onOpenDrill = vi.fn();
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      onOpenDrill,
      items: [
        { id: 'n1', label: '要点一', slot: 'point', hasDrill: true },
        { id: 'n2', label: '要点二', slot: 'point', hasDrill: false },
      ],
    })} />);

    expect(screen.getByText('一句话结论')).toBeTruthy();
    expect(screen.getByText('要点式')).toBeTruthy();
    expect(screen.getByText('要点一')).toBeTruthy();
    expect(screen.getByText('要点二')).toBeTruthy();

    fireEvent.click(screen.getByText('要点一'));
    expect(onOpenDrill).toHaveBeenCalledWith('n1');

    fireEvent.click(screen.getByText('要点二')); // 无下钻 → 不触发
    expect(onOpenDrill).toHaveBeenCalledTimes(1);
  });

  it('对比式：左右两栏 + VS', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'contrast',
      items: [
        { id: 'l', label: 'CPU 时代', slot: 'left', hasDrill: false },
        { id: 'r', label: 'AI 时代', slot: 'right', hasDrill: false },
      ],
    })} />);
    expect(screen.getByText('对比式')).toBeTruthy();
    expect(screen.getByText('VS')).toBeTruthy();
    expect(screen.getByText('CPU 时代')).toBeTruthy();
    expect(screen.getByText('AI 时代')).toBeTruthy();
  });

  it('指标卡：指标名 + 数值（slot 承载数值）', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'metric',
      items: [
        { id: 'm1', label: '三星', slot: '10.3%', hasDrill: false },
        { id: 'm2', label: '长鑫', slot: '32.8%', hasDrill: false },
      ],
    })} />);
    expect(screen.getByText('指标卡')).toBeTruthy();
    expect(screen.getByText('三星')).toBeTruthy();
    expect(screen.getByText('10.3%')).toBeTruthy();
    expect(screen.getByText('长鑫')).toBeTruthy();
    expect(screen.getByText('32.8%')).toBeTruthy();
  });

  it('分类层级卡：父类 + 子类（名称：说明 拆分）', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'hierarchy',
      items: [
        { id: 'r', label: 'DRAM', slot: 'root', hasDrill: false },
        { id: 'c1', label: 'HBM：高带宽内存', slot: 'child', hasDrill: false },
      ],
    })} />);
    expect(screen.getByText('分类层级卡')).toBeTruthy();
    expect(screen.getByText('DRAM')).toBeTruthy();
    expect(screen.getByText('HBM')).toBeTruthy();
    expect(screen.getByText('高带宽内存')).toBeTruthy();
  });

  it('问题→方案：问题块 + 方案步骤', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'problem_solution',
      items: [
        { id: 'p', label: '忙脑袋', slot: 'problem', hasDrill: false },
        { id: 's1', label: '复位节律', slot: 'solution', hasDrill: false },
      ],
    })} />);
    expect(screen.getByText('问题')).toBeTruthy();
    expect(screen.getByText('方案')).toBeTruthy();
    expect(screen.getByText('忙脑袋')).toBeTruthy();
    expect(screen.getByText('复位节律')).toBeTruthy();
  });

  it('要点挂内联子卡（方案B 嵌套）：渲染子卡标题 + 版式标签 + 子要点', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      items: [
        { id: 'p1', label: '解决方案：4 周计划', slot: 'point', hasDrill: false,
          subCard: { archetype: 'points', title: '4 周修复计划', items: [
            { label: '重置神经系统', slot: 'point' },
            { label: '优化睡眠', slot: 'point' },
          ] } },
        { id: 'p2', label: '最终目标', slot: 'point', hasDrill: false },
      ],
    })} />);
    expect(screen.getByText('4 周修复计划')).toBeTruthy();
    expect(screen.getByText('重置神经系统')).toBeTruthy();
    expect(screen.getByText('优化睡眠')).toBeTruthy();
  });

  it('estimateCardSize：对比式更宽；要点数影响高度', () => {
    expect(estimateCardSize('contrast', 4).w).toBeGreaterThan(estimateCardSize('points', 4).w);
    expect(estimateCardSize('points', 6).h).toBeGreaterThan(estimateCardSize('points', 2).h);
  });
});

describe('ConclusionDrillDrawer', () => {
  const detail: NodeDetail = {
    role: 'point', summary: '',
    sections: [
      { type: 'quote', title: '', body: 'token 产出是终极 KPI' },
      { type: 'text', title: '', body: '范式转移' },
    ],
  };

  it('显示积木内容；点「看原文」触发 onReadOrigin', () => {
    const onReadOrigin = vi.fn();
    render(<ConclusionDrillDrawer open label="某要点" detail={detail} onClose={vi.fn()} onReadOrigin={onReadOrigin} />);
    expect(screen.getByText('token 产出是终极 KPI')).toBeTruthy();
    expect(screen.getByText('范式转移')).toBeTruthy();
    fireEvent.click(screen.getByText(/看原文/));
    expect(onReadOrigin).toHaveBeenCalledTimes(1);
  });

  it('无下钻内容时给出占位提示', () => {
    render(<ConclusionDrillDrawer open label="空要点" detail={{ role: 'point', summary: '', sections: [] }} onClose={vi.fn()} />);
    expect(screen.getByText('这条要点暂无下钻内容。')).toBeTruthy();
  });
});
