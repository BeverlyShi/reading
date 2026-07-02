/**
 * ConclusionCardNode.test.tsx — BEV-285 / 阶段2 结论卡渲染（岛模式）
 *
 * jsdom 组件测试：验证卡按 archetype 渲染 + 卡底「看原文」（BEV-294 / PR1 卡级溯源）。
 * 下钻抽屉（ConclusionDrillDrawer）已随 BEV-294 / PR1 退役。
 * 不依赖 Tauri / xyflow 运行时（直接渲染组件）。
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ConclusionCardNodeComp, estimateCardSize, type ConclusionCardData } from '../ConclusionCardNode';

function data(partial: Partial<ConclusionCardData>): ConclusionCardData {
  return {
    clusterId: 'c1', title: '主题', headline: '一句话结论', archetype: 'points',
    items: [], expanded: true, onToggleExpand: vi.fn(), ...partial,
  };
}

describe('ConclusionCardNode', () => {
  it('要点式：渲染结论 + 版式标签 + 所有要点', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      items: [
        { id: 'n1', label: '要点一', slot: 'point' },
        { id: 'n2', label: '要点二', slot: 'point' },
      ],
    })} />);

    expect(screen.getByText('一句话结论')).toBeTruthy();
    expect(screen.getByText('要点式')).toBeTruthy();
    expect(screen.getByText('要点一')).toBeTruthy();
    expect(screen.getByText('要点二')).toBeTruthy();
  });

  it('对比式：左右两栏 + VS', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'contrast',
      items: [
        { id: 'l', label: 'CPU 时代', slot: 'left' },
        { id: 'r', label: 'AI 时代', slot: 'right' },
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
        { id: 'm1', label: '三星', slot: '10.3%' },
        { id: 'm2', label: '长鑫', slot: '32.8%' },
      ],
    })} />);
    expect(screen.getByText('指标卡')).toBeTruthy();
    expect(screen.getByText('三星')).toBeTruthy();
    expect(screen.getByText('10.3%')).toBeTruthy();
    expect(screen.getByText('长鑫')).toBeTruthy();
    expect(screen.getByText('32.8%')).toBeTruthy();
  });

  it('分类层级卡（只读遗留版式）：父类 + 子类（名称：说明 拆分）', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'hierarchy',
      items: [
        { id: 'r', label: 'DRAM', slot: 'root' },
        { id: 'c1', label: 'HBM：高带宽内存', slot: 'child' },
      ],
    })} />);
    expect(screen.getByText('分类层级卡')).toBeTruthy();
    expect(screen.getByText('DRAM')).toBeTruthy();
    expect(screen.getByText('HBM')).toBeTruthy();
    expect(screen.getByText('高带宽内存')).toBeTruthy();
  });

  it('问题→方案（只读遗留版式）：问题块 + 方案步骤', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'problem_solution',
      items: [
        { id: 'p', label: '忙脑袋', slot: 'problem' },
        { id: 's1', label: '复位节律', slot: 'solution' },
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
        { id: 'p1', label: '解决方案：4 周计划', slot: 'point',
          subCard: { archetype: 'points', title: '4 周修复计划', items: [
            { label: '重置神经系统', slot: 'point' },
            { label: '优化睡眠', slot: 'point' },
          ] } },
        { id: 'p2', label: '最终目标', slot: 'point' },
      ],
    })} />);
    expect(screen.getByText('4 周修复计划')).toBeTruthy();
    expect(screen.getByText('重置神经系统')).toBeTruthy();
    expect(screen.getByText('优化睡眠')).toBeTruthy();
  });

  it('卡底「看原文」（BEV-294 / PR1）：展开态渲染、点击回传 clusterId；折叠态不渲染', () => {
    const onReadOrigin = vi.fn();
    const { rerender } = render(<ConclusionCardNodeComp data={data({
      items: [{ id: 'n1', label: '要点一', slot: 'point' }],
      expanded: true, onReadOrigin,
    })} />);
    fireEvent.click(screen.getByText(/看原文/));
    expect(onReadOrigin).toHaveBeenCalledWith('c1');

    rerender(<ConclusionCardNodeComp data={data({
      items: [{ id: 'n1', label: '要点一', slot: 'point' }],
      expanded: false, onReadOrigin,
    })} />);
    expect(screen.queryByText(/看原文/)).toBeNull();
  });

  it('递归子卡（BEV-294 / PR3）：第 3 层折 pill，点击就地展开；叶子块就地铺开', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      items: [
        { id: 'p1', label: '供给侧四步周期', slot: 'point',
          subCard: { archetype: 'chain', title: '周期链路', items: [
            { label: '需求旺 → 扩产', slot: null },
            { label: '产能释放 → 过剩', slot: null, children: [
              { label: '库存堆积', slot: null },
              { label: '互相杀价', slot: null },
            ] },
            { label: '历代带宽', slot: null, layout: 'metric', children: [
              { label: 'A100', slot: null, value: '2 TB/s' },
              { label: 'H100', slot: null, value: '3.35 TB/s' },
            ] },
          ] } },
      ],
    })} />);
    // 叶子（metric）就地铺开
    expect(screen.getByText('2 TB/s')).toBeTruthy();
    // 容器子级（第 3 层）折 pill：未展开时看不到内容
    expect(screen.queryByText('库存堆积')).toBeNull();
    fireEvent.click(screen.getByText(/2 节点/));
    expect(screen.getByText('库存堆积')).toBeTruthy();
    expect(screen.getByText('互相杀价')).toBeTruthy();
    fireEvent.click(screen.getByText(/收起/));
    expect(screen.queryByText('库存堆积')).toBeNull();
  });

  it('追问（BEV-294 / PR4）：卡头按钮回传首要点 id；要点行按钮回传该要点 id', () => {
    const onAskFollowup = vi.fn();
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points', onAskFollowup,
      items: [
        { id: 'n1', label: '要点一', slot: 'point' },
        { id: 'n2', label: '要点二', slot: 'point' },
      ],
    })} />);
    fireEvent.click(screen.getByLabelText('追问整卡'));
    expect(onAskFollowup).toHaveBeenCalledWith('n1'); // 卡级 = 锚卡内首要点
    fireEvent.click(screen.getAllByLabelText('追问')[1]);
    expect(onAskFollowup).toHaveBeenCalledWith('n2');
  });

  it('estimateCardSize：对比式更宽；要点数影响高度', () => {
    expect(estimateCardSize('contrast', 4).w).toBeGreaterThan(estimateCardSize('points', 4).w);
    expect(estimateCardSize('points', 6).h).toBeGreaterThan(estimateCardSize('points', 2).h);
  });
});
