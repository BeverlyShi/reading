import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

// jsdom 不实现 ResizeObserver，提供空实现
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// ── Mock Tauri SQL plugin ──────────────────────────────────────────────────
vi.mock('@tauri-apps/plugin-sql', () => ({
  default: { load: vi.fn() },
}));

vi.mock('@/services/db', () => ({
  getDb: vi.fn().mockResolvedValue({
    select: vi.fn().mockResolvedValue([]),
  }),
}));

// ── Mock knowledgeGraphService ─────────────────────────────────────────────
const mockService = vi.hoisted(() => ({
  getTopics: vi.fn(),
  getNodesForTopic: vi.fn(),
  getRelationsForTopic: vi.fn(),
  getSourcesForNode: vi.fn(),
}));

vi.mock('@/services/knowledgeGraphService', () => ({
  knowledgeGraphService: mockService,
}));

import { useKnowledgeGraphStore } from '@/stores/knowledgeGraphStore';
import { TopicSidebar } from '@/components/KnowledgeGraph/TopicSidebar';
import { GraphCanvas } from '@/components/KnowledgeGraph/GraphCanvas';
import { NodeDetailPanel } from '@/components/KnowledgeGraph/NodeDetailPanel';
import { KnowledgeGraphPage } from '@/pages/KnowledgeGraphPage';
import type { Topic, KgNode, KgRelation } from '@/services/knowledgeGraphService';

// ── Fixtures ───────────────────────────────────────────────────────────────
const TOPICS: Topic[] = [
  { id: 'topic-1', name: '个人知识管理', summary: null, node_count: 3 },
  { id: 'topic-2', name: 'AI Agent',    summary: null, node_count: 0 },
];

const NODES: KgNode[] = [
  { id: 'n1', topic_id: 'topic-1', name: '间隔复习', type: 'concept',  summary: '利用遗忘曲线进行复习的策略。', is_confirmed: 0, is_deleted: 0 },
  { id: 'n2', topic_id: 'topic-1', name: '主动回忆', type: 'concept',  summary: '主动提取记忆的认知策略。',     is_confirmed: 1, is_deleted: 0 },
  { id: 'n3', topic_id: 'topic-1', name: '收藏黑洞', type: 'claim',    summary: '大量收藏但极少回顾。',         is_confirmed: 0, is_deleted: 0 },
];

const RELATIONS: KgRelation[] = [
  { id: 'r1', topic_id: 'topic-1', from_node_id: 'n1', to_node_id: 'n2', type: 'supports',  explanation: '支撑关系' },
  { id: 'r2', topic_id: 'topic-1', from_node_id: 'n1', to_node_id: 'n3', type: 'applies_to', explanation: '可应用' },
];

// ═══════════════════════════════════════════════════════════════════════════
// 1. Zustand Store
// ═══════════════════════════════════════════════════════════════════════════
describe('knowledgeGraphStore', () => {
  beforeEach(() => {
    useKnowledgeGraphStore.setState({
      topics: [], selectedTopicId: null, nodes: [], relations: [],
      selectedNodeId: null, isLoadingTopics: false, isLoadingNodes: false,
    });
  });

  it('初始状态正确', () => {
    const s = useKnowledgeGraphStore.getState();
    expect(s.topics).toEqual([]);
    expect(s.selectedTopicId).toBeNull();
    expect(s.selectedNodeId).toBeNull();
  });

  it('setTopics 更新主题列表', () => {
    useKnowledgeGraphStore.getState().setTopics(TOPICS);
    expect(useKnowledgeGraphStore.getState().topics).toHaveLength(2);
    expect(useKnowledgeGraphStore.getState().topics[0].name).toBe('个人知识管理');
  });

  it('setSelectedTopicId 清空 nodes / selectedNodeId', () => {
    useKnowledgeGraphStore.setState({ nodes: NODES, selectedNodeId: 'n1' });
    useKnowledgeGraphStore.getState().setSelectedTopicId('topic-2');
    const s = useKnowledgeGraphStore.getState();
    expect(s.selectedTopicId).toBe('topic-2');
    expect(s.nodes).toEqual([]);
    expect(s.selectedNodeId).toBeNull();
  });

  it('setSelectedNodeId 只更新 selectedNodeId', () => {
    useKnowledgeGraphStore.setState({ nodes: NODES });
    useKnowledgeGraphStore.getState().setSelectedNodeId('n2');
    expect(useKnowledgeGraphStore.getState().selectedNodeId).toBe('n2');
    expect(useKnowledgeGraphStore.getState().nodes).toHaveLength(3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. TopicSidebar
// ═══════════════════════════════════════════════════════════════════════════
describe('TopicSidebar', () => {
  it('加载中显示 spinner', () => {
    render(
      <TopicSidebar topics={[]} selectedTopicId={null} isLoading onSelectTopic={vi.fn()} />,
    );
    expect(document.querySelector('.animate-spin')).toBeTruthy();
  });

  it('无主题时显示空状态文案', () => {
    render(
      <TopicSidebar topics={[]} selectedTopicId={null} isLoading={false} onSelectTopic={vi.fn()} />,
    );
    expect(screen.getByText(/自动构建知识图谱/)).toBeInTheDocument();
  });

  it('渲染主题列表：名称 + 节点数', () => {
    render(
      <TopicSidebar topics={TOPICS} selectedTopicId={null} isLoading={false} onSelectTopic={vi.fn()} />,
    );
    expect(screen.getByText('个人知识管理')).toBeInTheDocument();
    expect(screen.getByText('AI Agent')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getAllByText('0')).toHaveLength(1);
  });

  it('选中主题时按钮获得 selected 样式类', () => {
    const { container } = render(
      <TopicSidebar
        topics={TOPICS}
        selectedTopicId="topic-1"
        isLoading={false}
        onSelectTopic={vi.fn()}
      />,
    );
    const buttons = container.querySelectorAll('button');
    expect(buttons[0].className).toMatch(/indigo/);
    expect(buttons[1].className).not.toMatch(/indigo/);
  });

  it('点击主题调用 onSelectTopic', () => {
    const onSelect = vi.fn();
    render(
      <TopicSidebar topics={TOPICS} selectedTopicId={null} isLoading={false} onSelectTopic={onSelect} />,
    );
    fireEvent.click(screen.getByText('AI Agent'));
    expect(onSelect).toHaveBeenCalledWith('topic-2');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. GraphCanvas — 空状态
// ═══════════════════════════════════════════════════════════════════════════
describe('GraphCanvas 空状态', () => {
  const baseProps = {
    nodes: [], relations: [], selectedNodeId: null,
    isLoading: false, onSelectNode: vi.fn(),
  };

  it('未选中主题：显示「从左侧选择一个主题」', () => {
    render(<GraphCanvas {...baseProps} selectedTopicId={null} />);
    expect(screen.getByText(/从左侧选择一个主题/)).toBeInTheDocument();
  });

  it('加载中：显示 spinner', () => {
    render(<GraphCanvas {...baseProps} selectedTopicId="topic-1" isLoading />);
    expect(document.querySelector('.animate-spin')).toBeTruthy();
  });

  it('有主题但无节点：显示「正在等待 AI 分析」', () => {
    render(<GraphCanvas {...baseProps} selectedTopicId="topic-1" />);
    expect(screen.getByText('正在等待 AI 分析')).toBeInTheDocument();
    expect(screen.getByText(/完成后知识节点将自动出现/)).toBeInTheDocument();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. GraphCanvas — 有节点时渲染 SVG 图谱
// ═══════════════════════════════════════════════════════════════════════════
describe('GraphCanvas 图谱渲染', () => {
  const props = {
    selectedTopicId: 'topic-1',
    nodes: NODES,
    relations: RELATIONS,
    selectedNodeId: null,
    isLoading: false,
    onSelectNode: vi.fn(),
  };

  it('渲染 SVG 元素', () => {
    const { container } = render(<GraphCanvas {...props} />);
    expect(container.querySelector('svg')).toBeTruthy();
  });

  it('每个节点渲染一个 circle', () => {
    const { container } = render(<GraphCanvas {...props} />);
    const circles = container.querySelectorAll('circle');
    // 每个节点有 2 个 circle（hit area + 节点本体）
    expect(circles.length).toBeGreaterThanOrEqual(NODES.length);
  });

  it('每条关系渲染一条 line', () => {
    const { container } = render(<GraphCanvas {...props} />);
    const lines = container.querySelectorAll('line');
    expect(lines.length).toBe(RELATIONS.length);
  });

  it('点击背景传 null（mousedown + mouseup 无移动）', () => {
    const onSelectNode = vi.fn();
    const { container } = render(<GraphCanvas {...props} onSelectNode={onSelectNode} />);
    const wrapper = container.firstElementChild as HTMLElement;
    // 模拟点击：mousedown 然后 mouseup（未移动 → 视为点击）
    fireEvent.mouseDown(wrapper, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseUp(document, { clientX: 100, clientY: 100 });
    expect(onSelectNode).toHaveBeenCalledWith(null);
  });

  it('有节点时不显示空状态文案', () => {
    render(<GraphCanvas {...props} />);
    expect(screen.queryByText(/从左侧选择/)).toBeNull();
    expect(screen.queryByText(/正在等待 AI 分析/)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. NodeDetailPanel
// ═══════════════════════════════════════════════════════════════════════════
describe('NodeDetailPanel', () => {
  beforeEach(() => {
    mockService.getSourcesForNode.mockResolvedValue([
      { node_id: 'n1', book_id: 'b1', book_title: 'Building a Second Brain' },
    ]);
  });

  it('selectedNode 为 null 时面板宽度为 0', () => {
    const { container } = render(
      <NodeDetailPanel selectedNode={null} nodes={[]} relations={[]} onClose={vi.fn()} />,
    );
    const panel = container.firstElementChild as HTMLElement;
    expect(panel.className).toMatch(/w-0/);
  });

  it('选中节点后显示名称和类型徽章', async () => {
    render(
      <NodeDetailPanel
        selectedNode={NODES[0]}
        nodes={NODES}
        relations={RELATIONS}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('间隔复习')).toBeInTheDocument();
    expect(screen.getByText('概念')).toBeInTheDocument();
  });

  it('显示节点摘要', () => {
    render(
      <NodeDetailPanel selectedNode={NODES[0]} nodes={NODES} relations={RELATIONS} onClose={vi.fn()} />,
    );
    expect(screen.getByText(/利用遗忘曲线进行复习/)).toBeInTheDocument();
  });

  it('渲染关联关系列表', () => {
    render(
      <NodeDetailPanel selectedNode={NODES[0]} nodes={NODES} relations={RELATIONS} onClose={vi.fn()} />,
    );
    expect(screen.getByText('支撑')).toBeInTheDocument();
    expect(screen.getByText('可应用于')).toBeInTheDocument();
    expect(screen.getByText('主动回忆')).toBeInTheDocument();
    expect(screen.getByText('收藏黑洞')).toBeInTheDocument();
  });

  it('异步加载来源书目', async () => {
    render(
      <NodeDetailPanel selectedNode={NODES[0]} nodes={NODES} relations={RELATIONS} onClose={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByText('Building a Second Brain')).toBeInTheDocument(),
    );
  });

  it('点击关闭按钮调用 onClose', () => {
    const onClose = vi.fn();
    render(
      <NodeDetailPanel selectedNode={NODES[0]} nodes={NODES} relations={RELATIONS} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. KnowledgeGraphPage — 集成
// ═══════════════════════════════════════════════════════════════════════════
describe('KnowledgeGraphPage', () => {
  beforeEach(() => {
    useKnowledgeGraphStore.setState({
      topics: [], selectedTopicId: null, nodes: [], relations: [],
      selectedNodeId: null, isLoadingTopics: false, isLoadingNodes: false,
    });
    mockService.getTopics.mockResolvedValue(TOPICS);
    mockService.getNodesForTopic.mockResolvedValue(NODES);
    mockService.getRelationsForTopic.mockResolvedValue(RELATIONS);
    mockService.getSourcesForNode.mockResolvedValue([]);
  });

  it('加载时调用 getTopics', async () => {
    await act(async () => { render(<KnowledgeGraphPage />); });
    expect(mockService.getTopics).toHaveBeenCalledOnce();
  });

  it('加载完成后渲染主题列表', async () => {
    await act(async () => { render(<KnowledgeGraphPage />); });
    await waitFor(() => expect(screen.getByText('个人知识管理')).toBeInTheDocument());
    expect(screen.getByText('AI Agent')).toBeInTheDocument();
  });

  it('点击主题后加载该主题的节点', async () => {
    await act(async () => { render(<KnowledgeGraphPage />); });
    await waitFor(() => screen.getByText('个人知识管理'));

    await act(async () => {
      fireEvent.click(screen.getByText('个人知识管理'));
    });

    expect(mockService.getNodesForTopic).toHaveBeenCalledWith('topic-1');
    expect(mockService.getRelationsForTopic).toHaveBeenCalledWith('topic-1');
  });

  it('选中主题有节点后渲染 SVG 图谱', async () => {
    await act(async () => { render(<KnowledgeGraphPage />); });
    await waitFor(() => screen.getByText('个人知识管理'));

    await act(async () => { fireEvent.click(screen.getByText('个人知识管理')); });
    await waitFor(() => {
      const svg = document.querySelector('svg');
      expect(svg).toBeTruthy();
    });
  });

  it('三列布局：侧栏 + 画布 + 详情面板（初始隐藏）', async () => {
    const { container } = await act(async () => render(<KnowledgeGraphPage />));
    // 顶层是三列 flex 容器
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toMatch(/flex/);
    // 详情面板初始宽度为 0
    expect(root.querySelector('.w-0')).toBeTruthy();
  });
});
