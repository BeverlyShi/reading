/**
 * recentStore.test.ts — 最近列表：去重置顶、上限、按 wiki 根分开、坏数据容错。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RECENT_LIMIT, readRecent, recentStorageKey, recordRecent } from '../recentStore';

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('recordRecent', () => {
  it('最新的在最前；同一条再打开挪到最前，不重复', () => {
    recordRecent('/w', { kind: 'wiki', key: 'questions/甲.md' });
    recordRecent('/w', { kind: 'reader', key: 'b1' });
    recordRecent('/w', { kind: 'outputDoc', key: '输出/稿.md' });
    recordRecent('/w', { kind: 'wiki', key: 'questions/甲.md' });
    expect(readRecent('/w')).toEqual([
      { kind: 'wiki', key: 'questions/甲.md' },
      { kind: 'outputDoc', key: '输出/稿.md' },
      { kind: 'reader', key: 'b1' },
    ]);
  });

  it('kind 不同的同名 key 算两条', () => {
    recordRecent('/w', { kind: 'wiki', key: 'x' });
    recordRecent('/w', { kind: 'outputDoc', key: 'x' });
    expect(readRecent('/w')).toHaveLength(2);
  });

  it(`最多 ${RECENT_LIMIT} 条，超出的从尾部丢掉`, () => {
    for (let i = 0; i < RECENT_LIMIT + 5; i++) recordRecent('/w', { kind: 'reader', key: `b${i}` });
    const list = readRecent('/w');
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]).toEqual({ kind: 'reader', key: `b${RECENT_LIMIT + 4}` });
    expect(list[list.length - 1]).toEqual({ kind: 'reader', key: 'b5' });
  });

  it('按 wiki 根分开记', () => {
    recordRecent('/a', { kind: 'reader', key: 'b1' });
    recordRecent('/b', { kind: 'reader', key: 'b2' });
    recordRecent(null, { kind: 'reader', key: 'b3' });
    expect(readRecent('/a')).toEqual([{ kind: 'reader', key: 'b1' }]);
    expect(readRecent('/b')).toEqual([{ kind: 'reader', key: 'b2' }]);
    expect(readRecent(null)).toEqual([{ kind: 'reader', key: 'b3' }]);
  });

  it('写不进去不抛错', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => recordRecent('/w', { kind: 'reader', key: 'b1' })).not.toThrow();
  });
});

describe('readRecent 容错', () => {
  it('不是 JSON / 不是数组时退回空列表', () => {
    localStorage.setItem(recentStorageKey('/w'), '{oops');
    expect(readRecent('/w')).toEqual([]);
    localStorage.setItem(recentStorageKey('/w'), '{"kind":"wiki"}');
    expect(readRecent('/w')).toEqual([]);
  });

  it('逐条丢掉坏数据与重复项，多余字段不带出来', () => {
    localStorage.setItem(recentStorageKey('/w'), JSON.stringify([
      { kind: 'wiki', key: 'a.md', extra: 1 },
      { kind: 'bogus', key: 'b' },
      { kind: 'reader', key: '' },
      { kind: 'reader' },
      null,
      'str',
      { kind: 'wiki', key: 'a.md' },
      { kind: 'reader', key: 'b1' },
    ]));
    expect(readRecent('/w')).toEqual([{ kind: 'wiki', key: 'a.md' }, { kind: 'reader', key: 'b1' }]);
  });

  it('读出错时退回空列表', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readRecent('/w')).toEqual([]);
  });
});
