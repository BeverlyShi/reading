// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({ select: vi.fn(), execute: vi.fn() }));
vi.mock('@/services/api/inProcessDb', () => ({ inProcessDb: async () => db }));
import {
  parseKnowledgeGroups, parseKnowledgeLayouts, parseMapLayouts, readKnowledgeGroups, readKnowledgeLayout, readMapLayout,
  remapKnowledgeMapIds, remapMapLayouts, saveMapLayout, UNCLASSIFIED_KEY, type MapLayoutDoc,
} from '../knowledgeMapStorage';

const V5 = 'wiki_graph_layout_v5';

describe('整库地图坐标持久化（v5：按主题存）', () => {
  let rows: Record<string, string>;
  beforeEach(() => {
    rows = {};
    db.select.mockReset().mockImplementation(async (_sql, args) => rows[args[0]] === undefined ? [] : [{ value: rows[args[0]] }]);
    db.execute.mockReset().mockImplementation(async (_sql, args) => { rows[args[0]] = args[1]; });
  });

  const doc = (x: number): MapLayoutDoc => ({
    topics: { 'page:t': { x, y: 0 } },
    members: { 'page:t': { 'book:a': { x: 10, y: 20 } }, [UNCLASSIFIED_KEY]: { 'page:x': { x: 300, y: 400 } } },
  });

  it('按根目录隔离、整份替换；没有记录的根读出 null', async () => {
    await Promise.all([saveMapLayout('/a', doc(1)), saveMapLayout('/b', doc(2))]);
    expect(await readMapLayout('/a')).toEqual(doc(1));
    expect(await readMapLayout('/b')).toEqual(doc(2));
    expect(await readMapLayout('/c')).toBeNull();
    await saveMapLayout('/a', { topics: {}, members: {} });
    expect(await readMapLayout('/a')).toEqual({ topics: {}, members: {} });
    expect(await readMapLayout('/b')).toEqual(doc(2));
  });

  it('保存失败向调用方报告，后续保存仍能成功；读不出原状态时不覆盖', async () => {
    db.execute.mockRejectedValueOnce(new Error('disk full'));
    await expect(saveMapLayout('/a', doc(1))).rejects.toThrow('disk full');
    await saveMapLayout('/b', doc(2));
    expect(await readMapLayout('/b')).toEqual(doc(2));
    db.execute.mockClear();
    db.select.mockRejectedValueOnce(new Error('read failed'));
    await expect(saveMapLayout('/a', doc(1))).rejects.toThrow('read failed');
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('坏数据明确失败', () => {
    expect(parseMapLayouts(null)).toEqual({});
    expect(() => parseMapLayouts('{oops')).toThrow();
    expect(() => parseMapLayouts('{"/a":{"topics":{}}}')).toThrow();
    expect(() => parseMapLayouts('{"/a":{"topics":{"t":{"x":null,"y":0}},"members":{}}}')).toThrow();
    expect(() => parseMapLayouts('{"/a":{"topics":{},"members":{"t":[]}}}')).toThrow();
    expect(() => parseMapLayouts('{"/a":{"topics":{},"members":{"t":{"m":{"x":1}}}}}')).toThrow();
    expect(() => parseKnowledgeLayouts('{"/a":{"x":{"x":null,"y":0}}}')).toThrow();
    expect(() => parseKnowledgeGroups('{"/a":{"x":1}}')).toThrow();
  });

  it('老两行只读：升级换算时按根读出 v4 坐标与归属组', async () => {
    rows.wiki_graph_layout_v4 = JSON.stringify({ '/a': { 'page:x': { x: 1, y: 2 } } });
    rows.wiki_graph_groups_v1 = JSON.stringify({ '/a': { 'page:x': 'member:page:t' } });
    expect(await readKnowledgeLayout('/a')).toEqual({ 'page:x': { x: 1, y: 2 } });
    expect(await readKnowledgeGroups('/a')).toEqual({ 'page:x': 'member:page:t' });
    expect(await readKnowledgeLayout('/b')).toEqual({});
  });
});

describe('v5 坐标改键', () => {
  const ROOT = '/w';
  const store = {
    [ROOT]: {
      topics: { 'page:甲/甲.md': { x: 100, y: 100 }, 'page:乙/乙.md': { x: 500, y: 100 } },
      members: {
        'page:甲/甲.md': { 'page:甲/a.md': { x: 1, y: 2 }, 'book:b1': { x: 3, y: 4 } },
        'page:乙/乙.md': { 'page:乙/c.md': { x: 5, y: 6 } },
        [UNCLASSIFIED_KEY]: { 'page:x.md': { x: 900, y: 900 } },
      },
    },
    other: { topics: {}, members: {} },
  };

  it('页面改名：成员表里的成员换键，坐标不动；没变化原样返回', () => {
    const next = remapMapLayouts(store, ROOT, rel => (rel === '甲/a.md' ? '甲/a2.md' : null));
    expect(next[ROOT].members['page:甲/甲.md']).toEqual({ 'page:甲/a2.md': { x: 1, y: 2 }, 'book:b1': { x: 3, y: 4 } });
    expect(next[ROOT].topics).toBe(store[ROOT].topics);
    expect(next.other).toBe(store.other);
    expect(remapMapLayouts(store, ROOT, () => null)).toBe(store);
    expect(remapMapLayouts(store, '/none', () => 'x')).toBe(store);
  });

  it('挪到别的主题文件夹：只换键、留在旧主题名下（新主题名下没有坐标，地图会重摆）', () => {
    const next = remapMapLayouts(store, ROOT, rel => (rel === '甲/a.md' ? '乙/a.md' : null));
    expect(next[ROOT].members['page:甲/甲.md']).toEqual({ 'page:乙/a.md': { x: 1, y: 2 }, 'book:b1': { x: 3, y: 4 } });
    expect(next[ROOT].members['page:乙/乙.md']).toEqual({ 'page:乙/c.md': { x: 5, y: 6 } });
  });

  it('删除：成员整条丢掉；主题没了，落点和整组成员一起丢掉', () => {
    const member = remapMapLayouts(store, ROOT, rel => (rel === 'x.md' ? false : null));
    expect(member[ROOT].members[UNCLASSIFIED_KEY]).toEqual({});
    const topic = remapMapLayouts(store, ROOT, rel => (rel === '甲/甲.md' ? false : null));
    expect(topic[ROOT].topics).toEqual({ 'page:乙/乙.md': { x: 500, y: 100 } });
    expect(Object.keys(topic[ROOT].members).sort()).toEqual(['page:乙/乙.md', UNCLASSIFIED_KEY].sort());
  });

  it('主题改名（整个文件夹换名）：落点、成员表的主题和成员一起换，相对位置不变', () => {
    const map = (rel: string) => (rel === '甲' || rel.startsWith('甲/') ? `丙${rel.slice(1)}` : null);
    const next = remapMapLayouts(store, ROOT, rel => {
      const to = map(rel);
      return to === '丙/甲.md' ? '丙/丙.md' : to;
    });
    expect(next[ROOT].topics).toEqual({ 'page:丙/丙.md': { x: 100, y: 100 }, 'page:乙/乙.md': { x: 500, y: 100 } });
    expect(next[ROOT].members['page:丙/丙.md']).toEqual({ 'page:丙/a.md': { x: 1, y: 2 }, 'book:b1': { x: 3, y: 4 } });
    expect(next[ROOT].members['page:甲/甲.md']).toBeUndefined();
  });

  it('remapKnowledgeMapIds 改写落盘的 v5，与老两行一起排在写链上', async () => {
    const rows: Record<string, string> = {
      [V5]: JSON.stringify(store),
      wiki_graph_layout_v4: JSON.stringify({ [ROOT]: { 'page:x.md': { x: 1, y: 1 } } }),
    };
    db.select.mockReset().mockImplementation(async (_sql, args) => rows[args[0]] === undefined ? [] : [{ value: rows[args[0]] }]);
    db.execute.mockReset().mockImplementation(async (_sql, args) => { rows[args[0]] = args[1]; });
    await remapKnowledgeMapIds(ROOT, rel => (rel === 'x.md' ? 'y.md' : null));
    expect((await readMapLayout(ROOT))!.members[UNCLASSIFIED_KEY]).toEqual({ 'page:y.md': { x: 900, y: 900 } });
    expect(await readKnowledgeLayout(ROOT)).toEqual({ 'page:y.md': { x: 1, y: 1 } });
    expect(rows.wiki_graph_groups_v1).toBeUndefined();
  });
});
