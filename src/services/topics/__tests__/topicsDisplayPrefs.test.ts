import { beforeEach, describe, expect, it } from 'vitest';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import {
  compareTopics, defaultTopicsDisplay, readTopicsDisplay, TOPICS_DISPLAY_KEY, writeTopicsDisplay,
} from '../topicsDisplayPrefs';

beforeEach(() => localStorage.clear());

describe('readTopicsDisplay / writeTopicsDisplay', () => {
  it('没有记录时给默认：文件夹、按状态、最近编辑、阶段完成收起', () => {
    expect(readTopicsDisplay()).toEqual({ layout: 'folder', group: 'status', sort: 'recent', collapsed: { 已回答: true } });
  });

  it('写进去再读回来一致', () => {
    const prefs = { layout: 'list', group: 'none', sort: 'name', collapsed: { 部分回答: true, 已回答: false } } as const;
    writeTopicsDisplay({ ...prefs, collapsed: { ...prefs.collapsed } });
    expect(JSON.parse(localStorage.getItem(TOPICS_DISPLAY_KEY)!)).toEqual(prefs);
    expect(readTopicsDisplay()).toEqual(prefs);
  });

  it('看板布局合法，读回一致', () => {
    writeTopicsDisplay({ layout: 'board', group: 'status', sort: 'name', collapsed: { 已回答: true } });
    expect(readTopicsDisplay()).toEqual({ layout: 'board', group: 'status', sort: 'name', collapsed: { 已回答: true } });
  });

  it('非法 JSON / 非对象回默认', () => {
    localStorage.setItem(TOPICS_DISPLAY_KEY, '{oops');
    expect(readTopicsDisplay()).toEqual(defaultTopicsDisplay());
    localStorage.setItem(TOPICS_DISPLAY_KEY, '[1,2]');
    expect(readTopicsDisplay()).toEqual(defaultTopicsDisplay());
  });

  it('不认识的字段值逐项回默认，收起只留认识的状态与布尔值', () => {
    localStorage.setItem(TOPICS_DISPLAY_KEY, JSON.stringify({
      layout: 'kanban', group: 'status', sort: 'size', collapsed: { 部分回答: true, 已回答: 'yes', 别的: true },
    }));
    expect(readTopicsDisplay()).toEqual({ layout: 'folder', group: 'status', sort: 'recent', collapsed: { 部分回答: true } });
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
