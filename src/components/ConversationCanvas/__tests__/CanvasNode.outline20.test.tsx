/**
 * CanvasNode.outline20.test.tsx — 画布卡片双形态与材料入口（大纲 2.0 · 阶段 3b）
 *
 * 验收：问题卡走浅暖底 + 暖边 + 暖字、观点卡不变，两者都不上类型标签；
 * 卡底「N 条材料」入口点开就地铺开正文（展开态由簇级 card_expanded 透传，点按只回调不自管）。
 */

import { describe, it, expect, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { CanvasNodeComp } from '../CanvasNode';
import type { CanvasNodeData } from '../canvasNodePrimitives';

// 卡带四向 Handle，渲染需要 ReactFlowProvider 包裹（同 cardEditIntegration.test.tsx）
const render = (ui: Parameters<typeof rtlRender>[0]) => rtlRender(ui, { wrapper: ReactFlowProvider });

function card(over: Partial<CanvasNodeData> = {}) {
  const data: CanvasNodeData = {
    label: '陈述句', cardTitle: '陈述句', clusterId: 'c1',
    detail: { role: 'point', summary: '', sections: [] },
    ...over,
  };
  // NodeProps 的位置字段与本组件无关（memo 比较只看 id/data/selected），测试只给这三个
  const props = { id: 'n1', data, selected: false } as unknown as Parameters<typeof CanvasNodeComp>[0];
  return <CanvasNodeComp {...props} />;
}

/** 卡壳（带底色/描边的内层容器，overflow-hidden 那层）。 */
const shellOf = (title: string) => screen.getByText(title).closest('.overflow-hidden')!;

describe('CanvasNode · 观点 / 问题双形态', () => {
  it('问题卡走浅暖底 + 暖边，标题走暖字', () => {
    render(card({ nodeKind: 'question' }));
    const shell = shellOf('陈述句');
    expect(shell.className).toContain('bg-[var(--canvas-question-bg)]');
    expect(shell.className).toContain('border-[var(--canvas-question-bd)]');
    expect(screen.getByText('陈述句').className).toContain('text-[var(--canvas-question-tx)]');
  });

  it('观点卡维持白底淡边（不吃暖色分支）', () => {
    render(card({ nodeKind: 'claim' }));
    const shell = shellOf('陈述句');
    expect(shell.className).toContain('bg-[var(--canvas-node)]');
    expect(shell.className).not.toContain('--canvas-question');
    expect(screen.getByText('陈述句').className).toContain('text-[var(--canvas-body)]');
  });

  it('nodeKind 缺省（存量卡）等同观点卡', () => {
    render(card());
    expect(shellOf('陈述句').className).not.toContain('--canvas-question');
  });

  it('两种形态都不在卡上出类型标签', () => {
    render(card({ nodeKind: 'question' }));
    expect(screen.queryByText('问题')).toBeNull();
    expect(screen.queryByText('观点')).toBeNull();
  });
});

describe('CanvasNode · 卡底材料入口', () => {
  const materials = [
    { id: 'm1', content: '实验：先检视再精读，理解度提高' },
    { id: 'm2', content: '案例：三小时读完一本方法书' },
  ];

  it('折叠态只出「N 条材料」入口，不铺正文', () => {
    render(card({ materials }));
    expect(screen.getByText(/2 条材料/)).toBeTruthy();
    expect(screen.queryByText('实验：先检视再精读，理解度提高')).toBeNull();
  });

  it('展开态（簇级 card_expanded）就地铺开全部材料正文', () => {
    render(card({ materials, materialsExpanded: true }));
    expect(screen.getByText('实验：先检视再精读，理解度提高')).toBeTruthy();
    expect(screen.getByText('案例：三小时读完一本方法书')).toBeTruthy();
  });

  it('点入口回调 onToggleMaterials(clusterId)——展开态由上层落库，组件不自管', () => {
    const onToggleMaterials = vi.fn();
    render(card({ materials, onToggleMaterials }));
    fireEvent.click(screen.getByText(/2 条材料/));
    expect(onToggleMaterials).toHaveBeenCalledWith('c1');
  });

  it('没有材料的卡不出入口', () => {
    render(card());
    expect(screen.queryByText(/条材料/)).toBeNull();
  });

  it('非卡头节点（无 cardTitle）不出材料入口', () => {
    render(card({ cardTitle: undefined, materials }));
    expect(screen.queryByText(/条材料/)).toBeNull();
  });
});

describe('CanvasNode · 卡底关系入口（PRD 12.4）', () => {
  it('有关系 → 出「N 条关系」；与材料入口并存', () => {
    render(card({ relationCount: 3, materials: [{ id: 'm1', content: '材料一' }] }));
    expect(screen.getByText(/3 条关系/)).toBeTruthy();
    expect(screen.getByText(/1 条材料/)).toBeTruthy();
  });

  it('0 条关系不显示入口', () => {
    render(card({ relationCount: 0 }));
    expect(screen.queryByText(/条关系/)).toBeNull();
  });

  it('非卡头节点（无 cardTitle）不出关系入口', () => {
    render(card({ cardTitle: undefined, relationCount: 3 }));
    expect(screen.queryByText(/条关系/)).toBeNull();
  });
});

describe('CanvasNode · 陈述句完整展示（PRD 12.4 / 12.7）', () => {
  const long = '默认模式网络在放空时接管大脑，这正是洞见诞生的时刻，所以刻意留白比连续输入更划算';

  it('长陈述句不截断、不 clamp，正文 12px / 1.55', () => {
    render(card({ cardTitle: long, label: long }));
    const cls = screen.getByText(long).className;
    expect(cls).not.toContain('truncate');
    expect(cls).not.toContain('line-clamp');
    expect(cls).toContain('text-xs');
    expect(cls).toContain('leading-[1.55]');
  });

  it('卡壳不再锁 40px 单行定高（h-10）', () => {
    render(card({ cardTitle: long, label: long }));
    expect(shellOf(long).className).not.toContain('h-10');
  });

  it('卡片宽度跟随 React Flow 布局槽位，不在组件内写死 340px', () => {
    render(card({ cardTitle: long, label: long }));
    const outer = screen.getByText(long).closest('.group')!;
    expect(outer.className).toContain('w-full');
    expect(outer.className).not.toContain('w-[340px]');
  });
});

describe('CanvasNode · 空 detail 的大纲卡（detail_json = NULL）', () => {
  // Agent 建的大纲节点 detail_json 恒为 NULL（lib.rs create_node）——必须走完整卡壳，
  // 不得掉进「旧节点无 detail」的 112px 截断小胶囊兼容回退。
  it('detail 为 null 且有陈述句 → 渲完整卡壳，不进小胶囊回退', () => {
    render(card({ detail: null }));
    const shell = shellOf('陈述句');
    expect(shell).toBeTruthy(); // 小胶囊回退无 overflow-hidden 卡壳层
    expect(shell.className).toContain('canvas-card-shell');
    expect(screen.getByText('陈述句').className).not.toContain('truncate');
  });

  it('detail 为 null 的卡底入口照常可用（材料 + 关系）', () => {
    render(card({ detail: null, relationCount: 2, materials: [{ id: 'm1', content: '材料一' }] }));
    expect(screen.getByText(/1 条材料/)).toBeTruthy();
    expect(screen.getByText(/2 条关系/)).toBeTruthy();
  });

  it('无 cardTitle 的存量旧节点仍走原兼容回退（行为不变）', () => {
    render(card({ detail: null, cardTitle: undefined }));
    expect(screen.getByText('陈述句').closest('.overflow-hidden')).toBeNull();
  });
});
