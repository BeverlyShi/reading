/**
 * useCanvasNodes.identity.test.tsx —— 第二层装饰缓存回归：外观未变的节点跨渲染保持对象恒等，
 * 避免 xyflow 受控模式因节点对象换身份而清空 measured、触发全画布重测（详见 hooks/useCanvasNodes.ts 注释）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCanvasNodes } from '../hooks/useCanvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildIslandLayout } from '../canvasIslands';
import { cluNodeId, type CollapseState } from '../canvasTree';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

let seq = 0;
const clu = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: 'b1', projectId: null, sourceBookId: 'b1', sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: 'i1',
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

const node = (id: string, clusterId: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id, bookId: 'b1', projectId: null, clusterId, label: id, detail: null,
  slot: null, orderIndex: 0, nodeSource: 'ai', derivedFromNodeId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

const collapse: CollapseState = { topicCollapsed: false, collapsedSources: new Set(), collapsedClusters: new Set() };
const boxSizeOf = () => ({ w: 200, h: 100 });

// c1：单成员卡簇（archetype='card'）→ 渲 canvasNode；c2：结论卡簇（archetype='points'）→ 渲 conclusionCard
const c1 = clu('c1', { archetype: 'card' });
const c2 = clu('c2', { archetype: 'points', headline: '结论二' });
const n1 = node('n1', 'c1');
const n2 = node('n2', 'c2', { slot: 'point' });

function baseOpts(overrides: Record<string, unknown> = {}) {
  const islandLayout = buildIslandLayout(
    [{ id: 'i1', title: '岛一' }],
    new Map([['i1', [c1, c2]]]),
    collapse,
    boxSizeOf,
  );
  const clusterById = new Map([['c1', c1], ['c2', c2]]);
  return {
    foldedNodes: [n1, n2],
    metaByPrimary: new Map(),
    clusterBoxes: new Map(),
    clusterById,
    islandLayout,
    topCountByIsland: new Map([['i1', 2]]),
    cardCountByIsland: new Map([['i1', 2]]),
    totalClusterCountByIsland: new Map([['i1', 2]]),
    islandById: new Map([['i1', { positionLocked: false }]]),
    focusLayout: null,
    focusClusterId: null,
    inFocus: false,
    islandMode: true,
    curateMode: false,
    scope: { kind: 'book', id: 'b1' },
    selectedClusterId: null,
    selectedNodeId: null,
    highlightClusterId: null,
    lineageIds: null,
    recentClusterId: null,
    dismissedNewId: null,
    autoFocusNodeId: null,
    autoEditClusterId: null,
    expandedIds: new Set<string>(),
    setSelectedNodeId: vi.fn(),
    sourceColor: () => '#000',
    dimOpacity: () => 1,
    handleSaveIslandTitle: vi.fn(),
    handleTogglePin: vi.fn(),
    handleDisband: vi.fn(),
    handleDeleteEmptyIsland: vi.fn(),
    autoEditIslandId: null,
    boxSelectedIslandIds: null,
    handleToggleCardExpand: vi.fn(),
    handleOpenDetail: vi.fn(),
    handleCardReadOrigin: vi.fn(),
    handleToggleExpand: vi.fn(),
    handleJumpToSource: vi.fn(),
    handleReadOrigin: vi.fn(),
    handleAskFollowup: vi.fn(),
    handleEditSaveText: vi.fn(),
    handleEditSaveSubCard: vi.fn(),
    handleEditSaveHeadline: vi.fn(),
    handleEditSaveTitle: vi.fn(),
    handleAddSection: vi.fn(),
    handleAddFirstNode: vi.fn(),
    handleDeleteNodeById: vi.fn(),
    requestDeleteCluster: vi.fn(),
    handleDeleteNodeRow: vi.fn(),
    handleSaveClusterTitle: vi.fn(),
    handleExitFocus: vi.fn(),
    handleSaveNodeInline: vi.fn(),
    handleEnsureExpanded: vi.fn(),
    onCardDragPointerDown: vi.fn(),
    dragSrcSubtreeIds: new Set<string>(),
    droptargetClusterId: null,
    droptargetIslandId: null,
    ...overrides,
  } as Parameters<typeof useCanvasNodes>[0];
}

describe('useCanvasNodes · 跨渲染节点身份稳定', () => {
  beforeEach(() => {
    useCanvasStore.setState({ clusters: [c1, c2], pendingPlacementIds: new Set(), flashClusterIds: new Set() });
  });

  // 注：结构性 opts（foldedNodes/clusterById/islandLayout 等）在各用例内保持同一引用不变
  // （用 spread 只覆盖目标字段），模拟真实场景下这些字段由上游 memo 稳定提供——
  // 第一层 baseNodes 因而不重算，纯粹考察第二层装饰缓存的行为。

  it('研究主题把旧 archetype 簇也装配成完整 CanvasNode', () => {
    const opts = baseOpts({ scope: { kind: 'project', id: 'p1' } });
    const { result } = renderHook(() => useCanvasNodes(opts));
    expect(result.current.find(n => n.id === 'n2')?.type).toBe('canvasNode');
    expect(result.current.some(n => n.id === cluNodeId('c2') && n.type === 'conclusionCard')).toBe(false);
  });

  it('同批输入重渲染两次：每个节点对象恒等', () => {
    const opts = baseOpts();
    const { result, rerender } = renderHook((o) => useCanvasNodes(o), { initialProps: opts });
    const first = result.current;
    rerender({ ...opts }); // 新 opts 对象但每个字段仍是同一引用，模拟父组件重渲染
    const second = result.current;
    expect(second.length).toBe(first.length);
    expect(first.length).toBeGreaterThan(0);
    for (let i = 0; i < first.length; i++) {
      expect(second[i]).toBe(first[i]);
    }
  });

  it('选中某簇后：只有该簇相关节点对象变化，其余节点对象仍恒等', () => {
    const opts = baseOpts();
    const { result, rerender } = renderHook((o) => useCanvasNodes(o), { initialProps: opts });
    const before = new Map(result.current.map(n => [n.id, n]));

    rerender({ ...opts, selectedClusterId: 'c1' });
    const after = result.current;

    const c1Node = after.find(n => n.id === 'n1')!; // c1 的成员卡（canvasNode）
    expect(c1Node).not.toBe(before.get('n1'));
    expect((c1Node.data as any).selected).toBe(true);

    const c2Node = after.find(n => n.id === cluNodeId('c2'))!; // c2 的结论卡（conclusionCard）
    expect(c2Node).toBe(before.get(cluNodeId('c2')));

    const islandNode = after.find(n => n.id === 'island:i1')!;
    expect(islandNode).toBe(before.get('island:i1'));
  });

  it('框选命中岛：岛内成员卡对象变化且 selected/isSelected 为 true', () => {
    const opts = baseOpts();
    const { result, rerender } = renderHook((o) => useCanvasNodes(o), { initialProps: opts });
    const before = new Map(result.current.map(n => [n.id, n]));

    rerender({ ...opts, boxSelectedIslandIds: new Set(['i1']) });
    const after = result.current;

    const cardNode = after.find(n => n.id === 'n1')!; // canvasNode 成员卡
    expect(cardNode).not.toBe(before.get('n1'));
    expect((cardNode.data as any).selected).toBe(true);

    const conclusionNode = after.find(n => n.id === cluNodeId('c2'))!; // conclusionCard
    expect(conclusionNode).not.toBe(before.get(cluNodeId('c2')));
    expect((conclusionNode.data as any).isSelected).toBe(true);

    const islandNode = after.find(n => n.id === 'island:i1')!;
    expect(islandNode).not.toBe(before.get('island:i1'));
    expect((islandNode.data as any).isBoxSelected).toBe(true);
  });
});
