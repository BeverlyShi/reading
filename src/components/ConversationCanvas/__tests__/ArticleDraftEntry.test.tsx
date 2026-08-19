/** ArticleDraftEntry：画布右上工具行的「生成文章」入口（左栏大纲下线后的唯一入口）。 */

import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';
import { EMPTY_DRAFT_HINT } from '../articleDraft';

const { ArticleDraftEntry } = await import('../ArticleDraftEntry');

let seq = 0;
const island = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: null, projectId: 'topic', title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, orderIndex: 1000, createdAt: seq++, ...over,
});
const cluster = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: null, projectId: 'topic', sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

function seed(over: { islands?: CanvasIsland[]; clusters?: CanvasCluster[]; topic?: boolean } = {}) {
  useCanvasStore.setState({
    islands: over.islands ?? [],
    clusters: over.clusters ?? [],
    nodes: [],
    edges: [],
    scope: over.topic === false ? { kind: 'book', id: 'book' } : { kind: 'project', id: 'topic' },
  });
}

beforeEach(() => {
  seq = 0;
  useCanvasStore.setState({ pendingAgentMessage: null });
  useAgentShellStore.setState({ open: false });
});

describe('ArticleDraftEntry · 生成文章入口', () => {
  it('主题镜头且大纲有观点：入口可点', () => {
    seed({
      islands: [island('chapter', { title: '睡眠债' })],
      clusters: [cluster('claim', { title: '补觉无法完全逆转损伤', islandId: 'chapter' })],
    });
    render(<ArticleDraftEntry />);
    expect(screen.getByTestId('outline-draft-entry').hasAttribute('disabled')).toBe(false);
  });

  it('点击：开助手面板并把一句请求交给 agent 代发，自己不生成', () => {
    seed({
      islands: [island('chapter', { title: '睡眠债' })],
      clusters: [cluster('claim', { title: '补觉无法完全逆转损伤', islandId: 'chapter' })],
    });
    render(<ArticleDraftEntry />);
    fireEvent.click(screen.getByTestId('outline-draft-entry'));

    expect(useAgentShellStore.getState().open).toBe(true);
    expect(useCanvasStore.getState().pendingAgentMessage)
      .toEqual({ text: '基于当前画布内容帮我生成文章' });
    // 旧的一次性草稿面板已下线：点完画布上不该多出任何弹窗
    expect(screen.queryByTestId('article-draft-panel')).toBeNull();
  });

  it('大纲为空：入口置灰并说明原因', () => {
    seed({ islands: [island('chapter', { title: '空章节' })], clusters: [] });
    render(<ArticleDraftEntry />);
    const entry = screen.getByTestId('outline-draft-entry');
    expect(entry.hasAttribute('disabled')).toBe(true);
    expect(entry.getAttribute('title')).toBe(EMPTY_DRAFT_HINT);
  });

  it('单书镜头没有大纲：整个入口不渲染', () => {
    seed({
      topic: false,
      islands: [island('chapter')],
      clusters: [cluster('claim', { islandId: 'chapter' })],
    });
    const { container } = render(<ArticleDraftEntry />);
    expect(container.innerHTML).toBe('');
  });
});
