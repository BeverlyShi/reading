/**
 * cardEditIntegration.test.tsx — BEV-294 PR6：结论卡编辑落库全链路（组件 → index 同款回调 → 真实 store）。
 * svc 层在非 Tauri 环境自动 no-op，store 内存更新真实执行。
 * 回归：项目镜头下结论卡板块不得走 BEV-172 fork（副本 clusterId=null 会让板块从卡上消失）。
 */

import { describe, it, expect, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { ConclusionCardNodeComp, type ConclusionCardData } from '../ConclusionCardNode';

// BEV-295：卡组件带四向 Handle，渲染需要 ReactFlowProvider 包裹
const render = (ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
  rtlRender(ui, { wrapper: ReactFlowProvider, ...options });
import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasCluster, CanvasNode, NodeDetail, NodeSubCard } from '@/services/canvasService';

const CARD_CLUSTER: CanvasCluster = {
  id: 'c1', bookId: 'b1', projectId: null, sourceBookId: 'b1',
  sourceMessageId: null, sourceQuote: null, title: '主题', headline: '结论',
  archetype: 'points', clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, cardExpanded: true, createdAt: 1,
};

const NODE: CanvasNode = {
  id: 'n1', bookId: 'b1', projectId: null, clusterId: 'c1', label: '核心问题',
  detail: { role: 'point', summary: '', sections: [] },
  slot: 'point', orderIndex: 0, nodeSource: 'ai', derivedFromNodeId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
};

// index.tsx handleEditSaveSubCard 的逐行复刻
function handleEditSaveSubCard(nodeId: string, sub: NodeSubCard | null) {
  const st = useCanvasStore.getState();
  const n = st.nodes.find(x => x.id === nodeId);
  if (!n) return;
  const base: NodeDetail = n.detail ?? { role: 'point', summary: '', sections: [] };
  const detail: NodeDetail = { ...base };
  if (sub) detail.subCard = sub;
  else delete detail.subCard;
  void st.updateNodeContent(nodeId, n.label, detail);
}

function data(): ConclusionCardData {
  return {
    clusterId: 'c1', title: '主题', headline: '结论', archetype: 'points',
    items: [{ id: 'n1', label: '核心问题', slot: 'point' }],
    expanded: true, onToggleExpand: vi.fn(),
    onEditSaveText: vi.fn(), onEditSaveSubCard: handleEditSaveSubCard,
    onEditSaveHeadline: vi.fn(), onEditSaveTitle: vi.fn(),
    onAddSection: vi.fn(), onDeleteSection: vi.fn(),
  };
}

describe('模板落库全链路（真实 store）', () => {
  it('＋子级 → 选要点列表 → 填写 Enter → store 节点 detail.subCard 更新', async () => {
    useCanvasStore.setState({ nodes: [NODE], clusters: [CARD_CLUSTER], scope: null });
    render(<ConclusionCardNodeComp data={data()} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getByTitle('加子级'));
    fireEvent.click(screen.getByText('要点列表'));
    const ta = document.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '第一条子级' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    await new Promise(r => setTimeout(r, 10)); // updateNodeContent 异步
    const n = useCanvasStore.getState().nodes.find(x => x.id === 'n1')!;
    expect(n.detail?.subCard?.items?.[0]?.label).toBe('第一条子级');
  });

  it('回归：项目镜头下编辑结论卡板块原地保存，不 fork 成游离副本（BEV-294 修复）', async () => {
    useCanvasStore.setState({
      nodes: [NODE], clusters: [CARD_CLUSTER],
      scope: { kind: 'project', id: 'p1' }, // 工作台默认项目全景（CanvasWorkspacePage）
    });
    render(<ConclusionCardNodeComp data={data()} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getByTitle('加子级'));
    fireEvent.click(screen.getByText('要点列表'));
    const ta = document.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '项目镜头子级' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    await new Promise(r => setTimeout(r, 10));
    const st = useCanvasStore.getState();
    const n = st.nodes.find(x => x.id === 'n1')!;
    expect(n.clusterId).toBe('c1');                              // 原节点仍在簇内（未被副本替换）
    expect(n.detail?.subCard?.items?.[0]?.label).toBe('项目镜头子级');
    expect(st.nodes.some(x => x.derivedFromNodeId === 'n1')).toBe(false); // 没有产生 fork 副本
  });

  it('对照：项目镜头下旧图簇（archetype=null）的引用节点仍走 fork（BEV-172 语义不变）', async () => {
    useCanvasStore.setState({
      nodes: [NODE],
      clusters: [{ ...CARD_CLUSTER, archetype: null, headline: null }],
      scope: { kind: 'project', id: 'p1' },
    });
    await useCanvasStore.getState().updateNodeContent('n1', '改文字', NODE.detail);
    const st = useCanvasStore.getState();
    const copy = st.nodes.find(x => x.id !== 'n1')!;
    expect(copy.derivedFromNodeId).toBe('n1'); // fork 副本
    expect(st.nodes.some(x => x.id === 'n1')).toBe(false); // 原节点被副本原位替换
  });
});
