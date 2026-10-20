// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({ select: vi.fn(), execute: vi.fn() }));
vi.mock('@/services/db', () => ({ getDb: async () => db }));
import {
  mergeKnowledgeLayout, parseKnowledgeGroups, parseKnowledgeLayouts, readKnowledgeGroups, readKnowledgeLayout, saveKnowledgeGroups, saveKnowledgeLayout,
} from '../knowledgeMapStorage';

describe('整库地图坐标持久化', () => {
  let stored: string | null;
  beforeEach(() => {
    stored = null;
    db.select.mockReset().mockImplementation(async () => stored === null ? [] : [{ value: stored }]);
    db.execute.mockReset().mockImplementation(async (_sql, args) => { stored = args[1]; });
  });

  it('按根目录与类型化节点 ID 隔离，保存书的坐标', async () => {
    await Promise.all([
      saveKnowledgeLayout('/a', { 'page:x': { x: 1, y: 2 }, 'book:b': { x: 3, y: 4 } }, ['page:x', 'book:b'], true),
      saveKnowledgeLayout('/b', { 'page:x': { x: 99, y: 80 } }, ['page:x'], true),
    ]);
    expect(await readKnowledgeLayout('/a')).toEqual({ 'page:x': { x: 1, y: 2 }, 'book:b': { x: 3, y: 4 } });
    expect(await readKnowledgeLayout('/b')).toEqual({ 'page:x': { x: 99, y: 80 } });
  });

  it('读取不完整时保留缺席节点，完整读取后才清理', () => {
    const store = { '/a': { old: { x: 1, y: 2 }, grayBook: { x: 3, y: 4 } }, '/b': { other: { x: 9, y: 9 } } };
    expect(mergeKnowledgeLayout(store, '/a', {}, ['grayBook'], false)).toEqual(store);
    expect(mergeKnowledgeLayout(store, '/a', {}, ['grayBook'], true)).toEqual({ '/a': { grayBook: { x: 3, y: 4 } }, '/b': store['/b'] });
  });

  it('保存失败向调用方报告，后续保存仍能成功', async () => {
    db.execute.mockRejectedValueOnce(new Error('disk full'));
    await expect(saveKnowledgeLayout('/a', { x: { x: 1, y: 2 } }, ['x'], true)).rejects.toThrow('disk full');
    await saveKnowledgeLayout('/b', { y: { x: 2, y: 3 } }, ['y'], true);
    expect(await readKnowledgeLayout('/b')).toEqual({ y: { x: 2, y: 3 } });
  });

  it('不能读取原状态时不覆盖 settings；损坏格式也要明确失败', async () => {
    db.select.mockRejectedValueOnce(new Error('read failed'));
    await expect(saveKnowledgeLayout('/a', {}, [], true)).rejects.toThrow('read failed');
    expect(db.execute).not.toHaveBeenCalled();
    expect(() => parseKnowledgeLayouts('{oops')).toThrow();
    expect(() => parseKnowledgeLayouts('{"/a":{"x":{"x":null,"y":0}}}')).toThrow();
  });
});

describe('整库地图归属组持久化', () => {
  let rows: Record<string, string>;
  beforeEach(() => {
    rows = {};
    db.select.mockReset().mockImplementation(async (_sql, args) => rows[args[0]] === undefined ? [] : [{ value: rows[args[0]] }]);
    db.execute.mockReset().mockImplementation(async (_sql, args) => { rows[args[0]] = args[1]; });
  });

  it('与坐标分开存、按根目录隔离，完整读取时清理失效节点', async () => {
    await Promise.all([
      saveKnowledgeLayout('/a', { 'page:x': { x: 1, y: 2 } }, ['page:x'], true),
      saveKnowledgeGroups('/a', { 'page:x': 'member:page:t', 'page:gone': 'between' }, ['page:x'], true),
      saveKnowledgeGroups('/b', { 'page:y': 'unclassified' }, ['page:y'], false),
    ]);
    expect(await readKnowledgeLayout('/a')).toEqual({ 'page:x': { x: 1, y: 2 } });
    expect(await readKnowledgeGroups('/a')).toEqual({ 'page:x': 'member:page:t' });
    expect(await readKnowledgeGroups('/b')).toEqual({ 'page:y': 'unclassified' });
    expect(() => parseKnowledgeGroups('{"/a":{"x":1}}')).toThrow();
  });
});
