import { beforeEach, describe, expect, it } from 'vitest';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import {
  compareTopics, defaultTopicsDisplay, matchesStatuses, normalizeStatuses, readTopicsDisplay, TOPICS_DISPLAY_KEY, writeTopicsDisplay,
} from '../topicsDisplayPrefs';

beforeEach(() => localStorage.clear());

describe('readTopicsDisplay / writeTopicsDisplay', () => {
  it('没有记录时给默认：全部、最近编辑', () => {
    expect(readTopicsDisplay()).toEqual({ statuses: [], sort: 'recent' });
  });

  it('写进去再读回来一致', () => {
    const prefs = { statuses: ['部分回答', '未解答'], sort: 'name' } as const;
    writeTopicsDisplay({ ...prefs, statuses: [...prefs.statuses] });
    expect(JSON.parse(localStorage.getItem(TOPICS_DISPLAY_KEY)!)).toEqual(prefs);
    expect(readTopicsDisplay()).toEqual(prefs);
  });

  it('非法 JSON / 非对象回默认', () => {
    localStorage.setItem(TOPICS_DISPLAY_KEY, '{oops');
    expect(readTopicsDisplay()).toEqual(defaultTopicsDisplay());
    localStorage.setItem(TOPICS_DISPLAY_KEY, '[1,2]');
    expect(readTopicsDisplay()).toEqual(defaultTopicsDisplay());
  });

  it('不认识的字段值逐项回默认；老版本的布局 / 分组 / 收起字段直接忽略', () => {
    localStorage.setItem(TOPICS_DISPLAY_KEY, JSON.stringify({
      layout: 'board', group: 'status', collapsed: { 已回答: true }, filter: '别的', sort: 'name',
    }));
    expect(readTopicsDisplay()).toEqual({ statuses: [], sort: 'name' });
  });

  it('老版本单选的 filter 换成 statuses：某个状态 → 只含它，all → 空', () => {
    localStorage.setItem(TOPICS_DISPLAY_KEY, JSON.stringify({ filter: '已回答', sort: 'recent' }));
    expect(readTopicsDisplay()).toEqual({ statuses: ['已回答'], sort: 'recent' });
    localStorage.setItem(TOPICS_DISPLAY_KEY, JSON.stringify({ filter: 'all', sort: 'recent' }));
    expect(readTopicsDisplay()).toEqual({ statuses: [], sort: 'recent' });
  });

  it('statuses 里不认识的值丢掉、去重、按固定顺序；三个全选收成空', () => {
    localStorage.setItem(TOPICS_DISPLAY_KEY, JSON.stringify({ statuses: ['已回答', '别的', '部分回答', '已回答'], sort: 'recent' }));
    expect(readTopicsDisplay().statuses).toEqual(['部分回答', '已回答']);
    expect(normalizeStatuses(['已回答', '未解答', '部分回答'])).toEqual([]);
  });
});

describe('matchesStatuses', () => {
  it('空 = 全部；缺省状态按待研究算', () => {
    expect(matchesStatuses([], '已回答')).toBe(true);
    expect(matchesStatuses(['未解答'], undefined)).toBe(true);
    expect(matchesStatuses(['部分回答', '已回答'], '未解答')).toBe(false);
    expect(matchesStatuses(['部分回答', '已回答'], '已回答')).toBe(true);
  });
});

describe('compareTopics', () => {
  const page = (title: string, mtimeMs?: number) => ({ title, mtimeMs } as WikiPage);

  it('最近编辑：mtime 倒序', () => {
    const list = [page('甲', 1), page('乙', 3), page('丙', 2)].sort(compareTopics('recent'));
    expect(list.map(p => p.title)).toEqual(['乙', '丙', '甲']);
  });

  it('名称：按中文排序规则', () => {
    const list = [page('研究一'), page('待办'), page('完成')].sort(compareTopics('name'));
    expect(list.map(p => p.title)).toEqual(['待办', '完成', '研究一']);
  });
});
