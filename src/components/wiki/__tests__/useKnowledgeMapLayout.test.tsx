import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
const storage = vi.hoisted(() => ({
  readKnowledgeLayout: vi.fn(), saveKnowledgeLayout: vi.fn(), readKnowledgeGroups: vi.fn(), saveKnowledgeGroups: vi.fn(),
}));
vi.mock('@/services/wiki/knowledgeMapStorage', () => storage);
import { useKnowledgeMapLayout } from '../useKnowledgeMapLayout';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage?: (e: { data: GraphPositions }) => void;
  onerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { FakeWorker.instances.push(this); }
}
const graph: RelationMap = { nodes: [{ id: 'page:x', title: 'X', type: 'concept', summary: '', available: true, outputCitations: 0 }], edges: [] };

describe('整库地图异步布局', () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    storage.readKnowledgeLayout.mockReset().mockResolvedValue({});
    storage.saveKnowledgeLayout.mockReset().mockResolvedValue(undefined);
    storage.readKnowledgeGroups.mockReset().mockResolvedValue({ 'page:x': 'unclassified' });
    storage.saveKnowledgeGroups.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('切换根目录后不接受旧 worker 结果，只保存当前根的位置', async () => {
    const hook = renderHook(({ root }) => useKnowledgeMapLayout(root, graph, true, false), { initialProps: { root: '/a' } });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    const old = FakeWorker.instances[0];
    hook.rerender({ root: '/b' });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(2));
    act(() => old.onmessage?.({ data: { 'page:x': { x: 99, y: 99 } } }));
    expect(hook.result.current.positions).toEqual({});
    expect(storage.saveKnowledgeLayout).not.toHaveBeenCalled();
    act(() => FakeWorker.instances[1].onmessage?.({ data: { 'page:x': { x: 1, y: 2 } } }));
    await waitFor(() => expect(storage.saveKnowledgeLayout).toHaveBeenCalledWith('/b', { 'page:x': { x: 1, y: 2 } }, ['page:x'], true));
    expect(old.terminate).toHaveBeenCalled();
  });

  it('正在加载不布局不保存；不完整索引保存时不清旧节点', async () => {
    storage.readKnowledgeLayout.mockResolvedValue({ 'page:x': { x: 2, y: 3 }, missing: { x: 8, y: 9 } });
    const hook = renderHook(({ loading }) => useKnowledgeMapLayout('/a', graph, false, loading), { initialProps: { loading: true } });
    expect(storage.readKnowledgeLayout).not.toHaveBeenCalled();
    hook.rerender({ loading: false });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(FakeWorker.instances).toHaveLength(0);
    expect(storage.saveKnowledgeLayout).toHaveBeenCalledWith('/a', { 'page:x': { x: 2, y: 3 }, missing: { x: 8, y: 9 } }, ['page:x'], false);
  });

  it('位置读取失败不能写回，位置保存失败保留画面并可重试', async () => {
    storage.readKnowledgeLayout.mockRejectedValueOnce(new Error('read failed'));
    const hook = renderHook(() => useKnowledgeMapLayout('/a', graph, true, false));
    await waitFor(() => expect(hook.result.current.error).toContain('读取失败'));
    expect(storage.saveKnowledgeLayout).not.toHaveBeenCalled();
    storage.readKnowledgeLayout.mockResolvedValue({ 'page:x': { x: 2, y: 3 } });
    storage.saveKnowledgeLayout.mockRejectedValueOnce(new Error('write failed'));
    act(() => hook.result.current.retry());
    await waitFor(() => expect(hook.result.current.error).toContain('位置未保存'));
    expect(hook.result.current.positions['page:x']).toEqual({ x: 2, y: 3 });
    act(() => { hook.result.current.move('page:x', 7, 8); });
    act(() => hook.result.current.save());
    await waitFor(() => expect(hook.result.current.error).toBe(null));
    expect(storage.saveKnowledgeLayout).toHaveBeenLastCalledWith('/a', { 'page:x': { x: 7, y: 8 } }, ['page:x'], true);
  });

  it('增量 worker 与拖动交错时，迟到结果仅补新点，不覆盖拖动位置', async () => {
    storage.readKnowledgeLayout.mockResolvedValue({ 'page:x': { x: 2, y: 3 } });
    const hook = renderHook(({ data }) => useKnowledgeMapLayout('/a', data, true, false), { initialProps: { data: graph } });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    const expanded = { ...graph, nodes: [...graph.nodes, { ...graph.nodes[0], id: 'page:new' }] };
    hook.rerender({ data: expanded });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    act(() => hook.result.current.move('page:x', 70, 80));
    act(() => FakeWorker.instances[0].onmessage?.({ data: { 'page:x': { x: 2, y: 3 }, 'page:new': { x: 90, y: 10 } } }));
    expect(hook.result.current.positions).toEqual({ 'page:x': { x: 70, y: 80 }, 'page:new': { x: 90, y: 10 } });
    await waitFor(() => expect(storage.saveKnowledgeLayout).toHaveBeenLastCalledWith('/a', { 'page:x': { x: 70, y: 80 }, 'page:new': { x: 90, y: 10 } }, ['page:x', 'page:new'], true));
  });

  it('节点从未归类加入主题：丢掉旧坐标重新布局；组没变的节点坐标保持', async () => {
    const node = (id: string, type: RelationMap['nodes'][number]['type']) => ({ id, title: id, type, summary: '', available: true, outputCitations: 0 });
    const contains = (book: string) => ({
      id: `page:t-${book}`, source: 'page:t', target: book, conflict: false,
      relations: [{ source: 'page:t', target: book, kind: 'includes' as const }],
    });
    const nodes = [node('page:t', 'question'), node('book:b', 'book'), node('book:c', 'book')];
    const before: RelationMap = { nodes, edges: [contains('book:c')] };
    const after: RelationMap = { nodes, edges: [contains('book:c'), contains('book:b')] };
    storage.readKnowledgeLayout.mockResolvedValue({ 'page:t': { x: 100, y: 100 }, 'book:b': { x: 2, y: 3 }, 'book:c': { x: 90, y: 90 } });
    storage.readKnowledgeGroups.mockResolvedValue({ 'book:b': 'unclassified', 'book:c': 'member:page:t' });
    const hook = renderHook(({ data }) => useKnowledgeMapLayout('/a', data, true, false), { initialProps: { data: before } });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(FakeWorker.instances).toHaveLength(0);

    hook.rerender({ data: after });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    const sent = FakeWorker.instances[0].postMessage.mock.calls[0][0].positions as GraphPositions;
    expect(sent['book:b']).toBeUndefined();
    expect(sent['book:c']).toEqual({ x: 90, y: 90 });
    act(() => FakeWorker.instances[0].onmessage?.({ data: { 'page:t': { x: 100, y: 100 }, 'book:b': { x: 60, y: 70 }, 'book:c': { x: 90, y: 90 } } }));
    expect(hook.result.current.positions['book:b']).toEqual({ x: 60, y: 70 });
    expect(hook.result.current.positions['book:c']).toEqual({ x: 90, y: 90 });
    await waitFor(() => expect(storage.saveKnowledgeGroups).toHaveBeenLastCalledWith(
      '/a', { 'book:b': 'member:page:t', 'book:c': 'member:page:t' }, ['book:b', 'book:c', 'page:t'], true,
    ));
  });

  it('升级后第一次没有旧组：不是主题成员的节点重排，成员保留坐标', async () => {
    storage.readKnowledgeLayout.mockResolvedValue({ 'page:x': { x: 2, y: 3 } });
    storage.readKnowledgeGroups.mockResolvedValue({});
    renderHook(() => useKnowledgeMapLayout('/a', graph, true, false));
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    expect(FakeWorker.instances[0].postMessage.mock.calls[0][0].positions).toEqual({});
  });
});
