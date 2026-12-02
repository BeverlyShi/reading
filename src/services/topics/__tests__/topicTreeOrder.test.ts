import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ files: new Map<string, string>(), writes: [] as Array<{ rel: string; content: string }> }));
vi.mock('@/services/wiki/wikiService', () => ({
  statPaths: vi.fn(async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: disk.files.has(rel) ? 'file' : null, size: null, mtimeMs: null }))),
  readFile: vi.fn(async (_root: string, rel: string) => disk.files.get(rel) ?? ''),
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => {
    disk.files.set(rel, content);
    disk.writes.push({ rel, content });
  }),
}));

import { isTreeOrderRel, parseTreeOrderDoc, treeOrderRel } from '@reading/core/topicTreeOrder';
import type { TreeOrder } from '@/components/topics/topicTreeModel';
import {
  __resetTreeOrder, docToTreeOrder, forgetTreeOrder, getTopicTreeOrder, loadTreeOrder, rekeyOrder, rekeyTreeOrder, removeFromOrder,
  setTreeOrderLevel, treeOrderToDoc,
} from '../topicTreeOrder';

const ROOT = '/wiki';
const T = '学习路线';
const level = (order: TreeOrder | undefined, dir: string) => [...(order?.get(dir) ?? [])];
const stored = (topic: string) => parseTreeOrderDoc(disk.files.get(`${topic}/.tree-order.json`) ?? null).folders;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('顺序文件的位置与格式', () => {
  it('存在主题文件夹下的隐藏文件，不在 .data 里', () => {
    expect(treeOrderRel(T)).toBe(`${T}/.tree-order.json`);
    expect(isTreeOrderRel(`${T}/.tree-order.json`)).toBe(true);
    expect(isTreeOrderRel(`${T}/.data/tree-order.json`)).toBe(false);
    expect(isTreeOrderRel(`${T}/01 a/.tree-order.json`)).toBe(false);
    expect(treeOrderRel('a/b')).toBeNull();
  });

  it('键相对主题（主题根是空串），内存里换成完整 rel；坏文件当空记录', () => {
    const order = docToTreeOrder(T, { version: 1, folders: { '': ['学习指南.md', '01 a'], '01 a': ['乙.md'] } });
    expect(level(order, T)).toEqual(['学习指南.md', '01 a']);
    expect(level(order, `${T}/01 a`)).toEqual(['乙.md']);
    expect(treeOrderToDoc(T, order).folders).toEqual({ '': ['学习指南.md', '01 a'], '01 a': ['乙.md'] });
    expect(parseTreeOrderDoc('不是 JSON').folders).toEqual({});
    expect(parseTreeOrderDoc('{"folders":{"":["a.md",3,"a.md"]}}').folders).toEqual({ '': ['a.md'] });
  });
});

describe('改名、移动、删除后记录同步（纯函数）', () => {
  const base: TreeOrder = new Map([
    [T, ['学习指南.md', '01 a', '10 b']],
    [`${T}/01 a`, ['乙.md', '甲.md']],
    [`${T}/01 a/练习`, ['题.md']],
    [`${T}/10 b`, ['丙.md']],
  ]);

  it('改名：同一层原地换名字，位置不动；文件夹改名，里面各层的记录跟着换键', () => {
    expect(level(rekeyOrder(base, [{ from: `${T}/学习指南.md`, to: `${T}/总览.md` }]), T)).toEqual(['总览.md', '01 a', '10 b']);
    const folder = rekeyOrder(base, [{ from: `${T}/01 a`, to: `${T}/01 基础` }]);
    expect(level(folder, T)).toEqual(['学习指南.md', '01 基础', '10 b']);
    expect(level(folder, `${T}/01 基础`)).toEqual(['乙.md', '甲.md']);
    expect(level(folder, `${T}/01 基础/练习`)).toEqual(['题.md']);
    expect(folder.has(`${T}/01 a`)).toBe(false);
  });

  it('移动：从旧文件夹那层摘掉，挪走的文件夹带着里面的记录到新位置', () => {
    const moved = rekeyOrder(base, [{ from: `${T}/01 a/甲.md`, to: `${T}/10 b/甲.md` }, { from: `${T}/01 a/练习`, to: `${T}/练习` }]);
    expect(level(moved, `${T}/01 a`)).toEqual(['乙.md']);
    expect(level(moved, `${T}/练习`)).toEqual(['题.md']);
    // 新位置由拖放时先记好；这里不往新那层里塞
    expect(level(moved, `${T}/10 b`)).toEqual(['丙.md']);
  });

  it('删除：名字从所在那层摘掉，文件夹连同里面的记录一起丢；没变化原样返回', () => {
    const removed = removeFromOrder(base, [`${T}/01 a`, `${T}/10 b/丙.md`]);
    expect(level(removed, T)).toEqual(['学习指南.md', '10 b']);
    expect(removed.has(`${T}/01 a`)).toBe(false);
    expect(removed.has(`${T}/01 a/练习`)).toBe(false);
    expect(level(removed, `${T}/10 b`)).toEqual([]);
    expect(removeFromOrder(base, [`${T}/不在记录里.md`])).toBe(base);
    expect(rekeyOrder(base, [{ from: `${T}/不在记录里.md`, to: `${T}/别的.md` }])).toBe(base);
  });
});

describe('缓存与落盘', () => {
  beforeEach(() => {
    (window as unknown as { wenji?: unknown }).wenji = {};
    disk.files.clear();
    disk.writes = [];
    __resetTreeOrder();
  });
  afterEach(() => {
    delete (window as unknown as { wenji?: unknown }).wenji;
  });

  it('拖动排序后记下的顺序写进主题的隐藏文件，再读回来是同一份', async () => {
    await setTreeOrderLevel(ROOT, T, ['学习指南.md', '01 a', '10 b']);
    await setTreeOrderLevel(ROOT, `${T}/01 a`, ['乙.md', '甲.md']);
    await settle();
    expect(stored(T)).toEqual({ '': ['学习指南.md', '01 a', '10 b'], '01 a': ['乙.md', '甲.md'] });
    expect(disk.writes.every(write => write.rel === `${T}/.tree-order.json`)).toBe(true);

    __resetTreeOrder();
    await loadTreeOrder(ROOT, T);
    expect(level(getTopicTreeOrder(ROOT, T), T)).toEqual(['学习指南.md', '01 a', '10 b']);
  });

  it('改名、移动、删除收尾时盘上的记录跟着改', async () => {
    disk.files.set(`${T}/.tree-order.json`, JSON.stringify({ version: 1, folders: { '': ['学习指南.md', '01 a', '10 b'], '01 a': ['乙.md', '甲.md'] } }));
    await rekeyTreeOrder(ROOT, [{ from: `${T}/学习指南.md`, to: `${T}/总览.md` }]);
    await settle();
    expect(stored(T)['']).toEqual(['总览.md', '01 a', '10 b']);

    await rekeyTreeOrder(ROOT, [{ from: `${T}/01 a/甲.md`, to: `${T}/10 b/甲.md` }]);
    await settle();
    expect(stored(T)['01 a']).toEqual(['乙.md']);

    await forgetTreeOrder(ROOT, [`${T}/10 b`]);
    await settle();
    expect(stored(T)['']).toEqual(['总览.md', '01 a']);
  });

  it('主题文件夹本身改名：顺序文件跟着文件夹走，不改写', async () => {
    await setTreeOrderLevel(ROOT, T, ['b.md', 'a.md']);
    await settle();
    const before = disk.writes.length;
    await rekeyTreeOrder(ROOT, [{ from: T, to: '新名字' }]);
    await settle();
    expect(disk.writes.length).toBe(before);
    expect(getTopicTreeOrder(ROOT, T)).toBeUndefined();
  });

  it('读失败的主题不写，免得拿空记录盖掉用户排好的顺序', async () => {
    const { readFile } = await import('@/services/wiki/wikiService');
    disk.files.set(`${T}/.tree-order.json`, '{}');
    vi.mocked(readFile).mockRejectedValueOnce(new Error('busy'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await setTreeOrderLevel(ROOT, T, ['a.md']);
    await settle();
    expect(disk.writes).toEqual([]);
    warn.mockRestore();
  });
});
