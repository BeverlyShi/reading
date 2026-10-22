import { beforeEach, describe, expect, it } from 'vitest';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import {
  compareTopics, defaultTopicsDisplay, readTopicsDisplay, TOPICS_DISPLAY_KEY, writeTopicsDisplay,
} from '../topicsDisplayPrefs';

beforeEach(() => localStorage.clear());

describe('readTopicsDisplay / writeTopicsDisplay', () => {
  it('没有记录时给默认：全部、最近编辑', () => {
    expect(readTopicsDisplay()).toEqual({ filter: 'all', sort: 'recent' });
  });

  it('写进去再读回来一致', () => {
    const prefs = { filter: '部分回答', sort: 'name' } as const;
    writeTopicsDisplay({ ...prefs });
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
    expect(readTopicsDisplay()).toEqual({ filter: 'all', sort: 'name' });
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
