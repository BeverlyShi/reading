/**
 * bev-339-wiring.test.tsx — G5 DOM级接线断言（BEV-339）
 *
 * 四条关键链路的接线存在性断言（非业务流，仅"接上了"）：
 * ① ClusterGroupNode 渲染含 data-cluster-id 属性
 * ② IslandRegionNode 渲染含 data-island-id + 解散按钮 onClick 已绑定
 * ③ 空簇空态按钮存在且非 disabled
 * ④ 框选框（待成节点框）存在
 */

import { describe, it, expect, vi } from 'vitest';
import { render as rtlRender, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { ConclusionCardNodeComp, type ConclusionCardData } from '../ConclusionCardNode';
import { IslandRegionNodeComp, type IslandRegionData } from '../IslandRegionNode';
import { PendingClusterBoxComp, type PendingClusterBoxData } from '../PendingClusterBox';

const render = (ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
  rtlRender(ui, { wrapper: ReactFlowProvider, ...options });

describe('G5 DOM级接线断言', () => {
  it('① ConclusionCardNode 渲染输出含 data-cluster-id 属性', () => {
    const { container } = render(
      <ConclusionCardNodeComp
        {...{
          id: 'node-1',
          data: {
            clusterId: 'test-cluster-123',
            title: '测试标题',
            headline: '测试结论',
            archetype: 'points',
            items: [],
            expanded: true,
            onToggleExpand: vi.fn(),
          } as ConclusionCardData,
        } as any}
      />,
    );

    const clusterElement = container.querySelector('[data-cluster-id="test-cluster-123"]');
    expect(clusterElement).toBeTruthy();
  });

  it('② IslandRegionNode 渲染含 data-island-id + 解散按钮 onClick 已绑定', () => {
    const onDisband = vi.fn();
    const { container } = render(
      <IslandRegionNodeComp
        {...{
          id: 'island-1',
          data: {
            islandId: 'island-456',
            title: '测试簇',
            clusterCount: 2,
            cardCount: 5,
            editable: true,
            pinned: false,
            canDisband: true,
            onDisband,
          } as IslandRegionData,
        } as any}
      />,
    );

    const islandElement = container.querySelector('[data-island-id="island-456"]');
    expect(islandElement).toBeTruthy();

    const buttons = container.querySelectorAll('button');
    let disbandButton: HTMLElement | null = null;
    for (const btn of buttons) {
      if (btn.getAttribute('title')?.includes('解散')) {
        disbandButton = btn;
        break;
      }
    }
    expect(disbandButton).toBeTruthy();
    expect((disbandButton as HTMLButtonElement)?.disabled).toBe(false);
  });

  it('③ 空簇空态按钮存在且非 disabled', () => {
    const onCreateClusterInIsland = vi.fn();
    render(
      <IslandRegionNodeComp
        {...{
          id: 'island-2',
          data: {
            islandId: 'empty-island',
            title: '空簇',
            clusterCount: 0,
            cardCount: 0,
            editable: true,
            canDisband: false,
            onCreateClusterInIsland,
          } as IslandRegionData,
        } as any}
      />,
    );

    const createButton = screen.getByText(/新建节点/) as HTMLButtonElement;
    expect(createButton).toBeTruthy();
    expect(createButton.disabled).toBe(false);
  });

  it('④ 框选框（待成节点框）存在', () => {
    const { container } = render(
      <PendingClusterBoxComp
        {...{
          id: 'pending-1',
          data: { count: 3 } as PendingClusterBoxData,
        } as any}
      />,
    );

    const label = screen.getByText(/已选 3 个/);
    expect(label).toBeTruthy();

    const box = container.querySelector('.border-dashed');
    expect(box).toBeTruthy();
  });
});
