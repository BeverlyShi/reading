import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
const storage = vi.hoisted(() => ({
  UNCLASSIFIED_KEY: '__unclassified__',
  readMapLayout: vi.fn(), saveMapLayout: vi.fn(), readKnowledgeLayout: vi.fn(), readKnowledgeGroups: vi.fn(),
}));
vi.mock('@/services/wiki/knowledgeMapStorage', () => storage);
import { fromAbsolute, layoutInputOf, migrateLayout, toAbsolute, useKnowledgeMapLayout } from '../useKnowledgeMapLayout';

const U = '__unclassified__';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage?: (e: { data: GraphPositions }) => void;
  onerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { FakeWorker.instances.push(this); }
}
const graph: RelationMap = { nodes: [{ id: 'page:x', title: 'X', type: 'concept', summary: '', available: true, outputCitations: 0 }], edges: [] };
const node = (id: string, type: RelationMap['nodes'][number]['type']) => ({ id, title: id, type, summary: '', available: true, outputCitations: 0 });
const contains = (topic: string, target: string) => ({
  id: `${topic}-${target}`, source: topic, target, conflict: false,
  relations: [{ source: topic, target, kind: 'includes' as const }],
});
/** 老布局主题（questions/ 外、没有文件夹）：靠 includes 线判归属 */
function topics(spec: Record<string, string[]>, loose: string[] = []): RelationMap {
  return {
    nodes: [...Object.keys(spec).map(t => node(t, 'question')), ...Object.values(spec).flat().map(id => node(id, 'book')), ...loose.map(id => node(id, 'book'))],
    edges: Object.entries(spec).flatMap(([t, ids]) => ids.map(id => contains(t, id))),
  };
}
const sentPositions = (i = 0) => FakeWorker.instances[i].postMessage.mock.calls[0][0].positions as GraphPositions;
const lastSaved = () => storage.saveMapLayout.mock.lastCall![1];

describe('整库地图异步布局', () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    storage.readMapLayout.mockReset().mockResolvedValue(null);
    storage.saveMapLayout.mockReset().mockResolvedValue(undefined);
    storage.readKnowledgeLayout.mockReset().mockResolvedValue({});
    storage.readKnowledgeGroups.mockReset().mockResolvedValue({});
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
    expect(storage.saveMapLayout).not.toHaveBeenCalled();
    act(() => FakeWorker.instances[1].onmessage?.({ data: { 'page:x': { x: 1, y: 2 } } }));
    await waitFor(() => expect(storage.saveMapLayout).toHaveBeenCalledWith('/b', { topics: {}, members: { [U]: { 'page:x': { x: 1, y: 2 } } } }));
    expect(old.terminate).toHaveBeenCalled();
  });

  it('点线与归属没变（只改了状态、标题）的新图对象：不重读、不重排、不写盘', async () => {
    storage.readMapLayout.mockResolvedValue({ topics: {}, members: { [U]: { 'page:x': { x: 2, y: 3 } } } });
    const hook = renderHook(({ g }) => useKnowledgeMapLayout('/a', g, true, false), { initialProps: { g: graph } });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    const saves = storage.saveMapLayout.mock.calls.length;
    hook.rerender({ g: { ...graph, nodes: graph.nodes.map(node => ({ ...node, title: '改了名' })) } });
    expect(hook.result.current.busy).toBe(false);
    expect(storage.saveMapLayout).toHaveBeenCalledTimes(saves);
    expect(FakeWorker.instances).toHaveLength(0);
    hook.rerender({ g: { ...graph, nodes: [...graph.nodes, { ...graph.nodes[0], id: 'page:y' }] } });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
  });

  it('正在加载不布局不保存；图不完整时坐标只显示，不落盘', async () => {
    storage.readMapLayout.mockResolvedValue({ topics: {}, members: { [U]: { 'page:x': { x: 2, y: 3 }, missing: { x: 8, y: 9 } } } });
    const hook = renderHook(({ loading }) => useKnowledgeMapLayout('/a', graph, false, loading), { initialProps: { loading: true } });
    expect(storage.readMapLayout).not.toHaveBeenCalled();
    hook.rerender({ loading: false });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(FakeWorker.instances).toHaveLength(0);
    expect(hook.result.current.positions).toEqual({ 'page:x': { x: 2, y: 3 } });
    act(() => { hook.result.current.move('page:x', 7, 8); });
    act(() => hook.result.current.save());
    expect(storage.saveMapLayout).not.toHaveBeenCalled();
  });

  it('图不完整的一轮里拖一个节点：别的节点照旧在画面上，不会只剩被拖的那个', async () => {
    const two = topics({}, ['book:a', 'book:b']);
    storage.readMapLayout.mockResolvedValue({ topics: {}, members: { [U]: { 'book:a': { x: 0, y: 0 }, 'book:b': { x: 120, y: 0 } } } });
    const hook = renderHook(() => useKnowledgeMapLayout('/a', two, false, false));
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    act(() => { hook.result.current.move('book:a', 5, 5); });
    expect(hook.result.current.positions).toEqual({ 'book:a': { x: 5, y: 5 }, 'book:b': { x: 120, y: 0 } });
  });

  it('已有 v5 记录：不读 v4 与归属组', async () => {
    storage.readMapLayout.mockResolvedValue({ topics: {}, members: { [U]: { 'page:x': { x: 2, y: 3 } } } });
    const hook = renderHook(() => useKnowledgeMapLayout('/a', graph, true, false));
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(hook.result.current.positions).toEqual({ 'page:x': { x: 2, y: 3 } });
    expect(storage.readKnowledgeLayout).not.toHaveBeenCalled();
    expect(storage.readKnowledgeGroups).not.toHaveBeenCalled();
  });

  it('位置读取失败不能写回，位置保存失败保留画面并可重试', async () => {
    storage.readMapLayout.mockRejectedValueOnce(new Error('read failed'));
    const hook = renderHook(() => useKnowledgeMapLayout('/a', graph, true, false));
    await waitFor(() => expect(hook.result.current.error).toContain('读取失败'));
    expect(storage.saveMapLayout).not.toHaveBeenCalled();
    storage.readMapLayout.mockResolvedValue({ topics: {}, members: { [U]: { 'page:x': { x: 2, y: 3 } } } });
    storage.saveMapLayout.mockRejectedValueOnce(new Error('write failed'));
    act(() => hook.result.current.retry());
    await waitFor(() => expect(hook.result.current.error).toContain('位置未保存'));
    expect(hook.result.current.positions['page:x']).toEqual({ x: 2, y: 3 });
    act(() => { hook.result.current.move('page:x', 7, 8); });
    act(() => hook.result.current.save());
    await waitFor(() => expect(hook.result.current.error).toBe(null));
    expect(storage.saveMapLayout).toHaveBeenLastCalledWith('/a', { topics: {}, members: { [U]: { 'page:x': { x: 7, y: 8 } } } });
  });

  it('增量 worker 与拖动交错时，迟到结果仅补新点，不覆盖拖动位置', async () => {
    storage.readMapLayout.mockResolvedValue({ topics: {}, members: { [U]: { 'page:x': { x: 2, y: 3 } } } });
    const hook = renderHook(({ data }) => useKnowledgeMapLayout('/a', data, true, false), { initialProps: { data: graph } });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    const expanded = { ...graph, nodes: [...graph.nodes, { ...graph.nodes[0], id: 'page:new' }] };
    hook.rerender({ data: expanded });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    act(() => hook.result.current.move('page:x', 70, 80));
    act(() => FakeWorker.instances[0].onmessage?.({ data: { 'page:x': { x: 2, y: 3 }, 'page:new': { x: 90, y: 10 } } }));
    expect(hook.result.current.positions).toEqual({ 'page:x': { x: 70, y: 80 }, 'page:new': { x: 90, y: 10 } });
    await waitFor(() => expect(storage.saveMapLayout).toHaveBeenLastCalledWith('/a', {
      topics: {}, members: { [U]: { 'page:x': { x: 70, y: 80 }, 'page:new': { x: 90, y: 10 } } },
    }));
  });

  it('节点从未归类加入主题：在主题名下没有坐标，重新布局；组没变的节点坐标保持', async () => {
    const before = topics({ 'page:t': ['book:c'] }, ['book:b']);
    const after = topics({ 'page:t': ['book:c', 'book:b'] });
    storage.readMapLayout.mockResolvedValue({
      topics: { 'page:t': { x: 100, y: 100 } },
      members: { 'page:t': { 'book:c': { x: -10, y: -10 } }, [U]: { 'book:b': { x: 2, y: 3 } } },
    });
    const hook = renderHook(({ data }) => useKnowledgeMapLayout('/a', data, true, false), { initialProps: { data: before } });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(FakeWorker.instances).toHaveLength(0);

    hook.rerender({ data: after });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    expect(sentPositions()['book:b']).toBeUndefined();
    expect(sentPositions()['book:c']).toEqual({ x: 90, y: 90 });
    act(() => FakeWorker.instances[0].onmessage?.({ data: { 'page:t': { x: 100, y: 100 }, 'book:b': { x: 60, y: 70 }, 'book:c': { x: 90, y: 90 } } }));
    expect(hook.result.current.positions['book:b']).toEqual({ x: 60, y: 70 });
    await waitFor(() => expect(lastSaved()).toEqual({
      topics: { 'page:t': { x: 100, y: 100 } },
      members: { 'page:t': { 'book:c': { x: -10, y: -10 }, 'book:b': { x: -40, y: -30 } } },
    }));
  });

  it('节点从主题 A 换到主题 B：B 名下没有它的坐标，送进布局重摆；A 的其他成员不动', async () => {
    const before = topics({ 'page:a': ['book:a1', 'book:a2', 'book:x'], 'page:b': ['book:b1'] });
    const after = topics({ 'page:a': ['book:a1', 'book:a2'], 'page:b': ['book:b1', 'book:x'] });
    storage.readMapLayout.mockResolvedValue({
      topics: { 'page:a': { x: 0, y: 0 }, 'page:b': { x: 1000, y: 0 } },
      members: { 'page:a': { 'book:a1': { x: -50, y: 0 }, 'book:a2': { x: 0, y: 0 }, 'book:x': { x: 50, y: 0 } }, 'page:b': { 'book:b1': { x: 0, y: 0 } } },
    });
    const hook = renderHook(({ data }) => useKnowledgeMapLayout('/a', data, true, false), { initialProps: { data: before } });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(hook.result.current.positions['book:x']).toEqual({ x: 50, y: 0 });

    hook.rerender({ data: after });
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    const sent = sentPositions();
    expect(sent['book:x']).toBeUndefined();
    expect(sent['book:a1']).toEqual({ x: -50, y: 0 });
    expect(sent['book:a2']).toEqual({ x: 0, y: 0 });
    expect(sent['book:b1']).toEqual({ x: 1000, y: 0 });
    // 布局期间拖一下 x：缓存里没有它在 A 时的旧坐标，不会被折进 B
    act(() => hook.result.current.move('book:a1', -60, 0));
    act(() => FakeWorker.instances[0].onmessage?.({ data: { ...sent, 'page:a': { x: 0, y: 0 }, 'page:b': { x: 1000, y: 0 }, 'book:x': { x: 1050, y: 0 } } }));
    await waitFor(() => expect(lastSaved()).toEqual({
      topics: { 'page:a': { x: 0, y: 0 }, 'page:b': { x: 1000, y: 0 } },
      members: { 'page:a': { 'book:a1': { x: -60, y: 0 }, 'book:a2': { x: 0, y: 0 } }, 'page:b': { 'book:b1': { x: 0, y: 0 }, 'book:x': { x: 50, y: 0 } } },
    }));
  });

  it('拖成员后保存的是相对主题落点的位置；整块挪主题框，成员相对位置不变、只有落点变', async () => {
    const data = topics({ 'page:t': ['book:a', 'book:b'] });
    storage.readMapLayout.mockResolvedValue({
      topics: { 'page:t': { x: 100, y: 100 } },
      members: { 'page:t': { 'book:a': { x: -20, y: 0 }, 'book:b': { x: 20, y: 0 } } },
    });
    const hook = renderHook(() => useKnowledgeMapLayout('/a', data, true, false));
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(hook.result.current.positions['book:a']).toEqual({ x: 80, y: 100 });
    storage.saveMapLayout.mockClear();
    act(() => { hook.result.current.move('book:a', 90, 110); });
    act(() => hook.result.current.save());
    expect(storage.saveMapLayout).toHaveBeenLastCalledWith('/a', {
      topics: { 'page:t': { x: 100, y: 100 } },
      members: { 'page:t': { 'book:a': { x: -10, y: 10 }, 'book:b': { x: 20, y: 0 } } },
    });
    const now = hook.result.current.positions;
    act(() => { hook.result.current.moveMany(Object.fromEntries(['page:t', 'book:a', 'book:b'].map(id => [id, { x: now[id].x + 300, y: now[id].y - 40 }]))); });
    act(() => hook.result.current.save());
    expect(storage.saveMapLayout).toHaveBeenLastCalledWith('/a', {
      topics: { 'page:t': { x: 400, y: 60 } },
      members: { 'page:t': { 'book:a': { x: -10, y: 10 }, 'book:b': { x: 20, y: 0 } } },
    });
    expect(FakeWorker.instances).toHaveLength(0);
  });

  it('升级换算：跑丢的成员与组记录对不上的节点重摆，其他成员相对位置保持；落盘成 v5', async () => {
    const data = topics({ 'page:t': ['book:a', 'book:b', 'book:c', 'book:far'] }, ['book:loose']);
    storage.readKnowledgeLayout.mockResolvedValue({
      'page:t': { x: 0, y: 0 }, 'book:a': { x: 0, y: 0 }, 'book:b': { x: 50, y: 0 }, 'book:c': { x: 100, y: 0 },
      'book:far': { x: 1250, y: 0 }, 'book:loose': { x: 9, y: 9 },
    });
    storage.readKnowledgeGroups.mockResolvedValue({
      'book:a': 'member:page:t', 'book:b': 'member:page:t', 'book:c': 'near:page:t', 'book:far': 'member:page:t', 'book:loose': 'member:page:t',
    });
    renderHook(() => useKnowledgeMapLayout('/a', data, true, false));
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    expect(sentPositions()).toEqual({ 'page:t': { x: 0, y: 0 }, 'book:a': { x: 0, y: 0 }, 'book:b': { x: 50, y: 0 } });
    act(() => FakeWorker.instances[0].onmessage?.({ data: {
      'page:t': { x: 10, y: 0 }, 'book:a': { x: 0, y: 0 }, 'book:b': { x: 50, y: 0 }, 'book:c': { x: 100, y: 0 }, 'book:far': { x: 150, y: 0 }, 'book:loose': { x: 0, y: 300 },
    } }));
    await waitFor(() => expect(lastSaved()).toEqual({
      topics: { 'page:t': { x: 10, y: 0 } },
      members: {
        'page:t': { 'book:a': { x: -10, y: 0 }, 'book:b': { x: 40, y: 0 }, 'book:c': { x: 90, y: 0 }, 'book:far': { x: 140, y: 0 } },
        [U]: { 'book:loose': { x: 0, y: 300 } },
      },
    }));
  });

  it('送给布局的节点只有 cluster 或 unclassified', async () => {
    const two: RelationMap = { nodes: [...graph.nodes, { ...graph.nodes[0], id: 'page:y', title: 'Y' }], edges: [] };
    renderHook(() => useKnowledgeMapLayout('/a', two, true, false));
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    const message = FakeWorker.instances[0].postMessage.mock.calls[0][0];
    expect(message.positions).toEqual({});
    expect(message.ids).toBeUndefined();
    expect(message.nodes.map((n: { id: string; unclassified?: boolean; cluster?: string }) => [n.id, n.unclassified, n.cluster]))
      .toEqual([['page:x', true, undefined], ['page:y', true, undefined]]);
  });
});

describe('坐标换算（纯函数）', () => {
  const input = layoutInputOf(topics({ 'page:t': ['book:a'] }, ['book:u']));

  it('toAbsolute 只认节点眼下所在那一组，别的主题名下的旧条目不认；主题没有落点时成员也没有坐标', () => {
    const doc = {
      topics: { 'page:t': { x: 100, y: 50 }, 'page:old': { x: 0, y: 0 } },
      members: { 'page:t': { 'book:a': { x: 5, y: 5 } }, 'page:old': { 'book:u': { x: 1, y: 1 } }, [U]: {} },
    };
    expect(toAbsolute(doc, input)).toEqual({ 'page:t': { x: 100, y: 50 }, 'book:a': { x: 105, y: 55 } });
    expect(toAbsolute({ topics: {}, members: doc.members }, input)).toEqual({});
  });

  it('fromAbsolute 按当前归属折回；成员要它的主题有坐标', () => {
    const abs = { 'page:t': { x: 100, y: 50 }, 'book:a': { x: 105, y: 55 }, 'book:u': { x: 7, y: 8 }, 'book:gone': { x: 1, y: 1 } };
    expect(fromAbsolute(abs, input)).toEqual({
      topics: { 'page:t': { x: 100, y: 50 } },
      members: { 'page:t': { 'book:a': { x: 5, y: 5 } }, [U]: { 'book:u': { x: 7, y: 8 } } },
    });
    expect(fromAbsolute({ 'book:a': { x: 1, y: 1 } }, input)).toEqual({ topics: {}, members: {} });
  });

  it('migrateLayout 没有组记录的节点一律不带', () => {
    expect(migrateLayout({ 'page:t': { x: 1, y: 1 }, 'book:a': { x: 2, y: 2 } }, {}, input)).toEqual({ topics: { 'page:t': { x: 1, y: 1 } }, members: {} });
  });
});
