import { beforeEach, describe, expect, it } from 'vitest';
import { readTreeOpen, writeTreeOpen } from '../topicTreeOpen';

beforeEach(() => localStorage.clear());

describe('主题文件树开合：每个主题各记各的', () => {
  it('默认展开；只有在这个主题里收起过才是收起的，别的主题（含新建的）照样展开', () => {
    expect(readTreeOpen('questions/甲.md')).toBe(true);
    writeTreeOpen('questions/甲.md', false);
    expect(readTreeOpen('questions/甲.md')).toBe(false);
    expect(readTreeOpen('questions/乙.md')).toBe(true);
    expect(readTreeOpen('questions/新主题.md')).toBe(true);
  });

  it('再展开就从记录里去掉；重复收起不重复记', () => {
    writeTreeOpen('questions/甲.md', false);
    writeTreeOpen('questions/甲.md', false);
    expect(JSON.parse(localStorage.getItem('wiki.topicTreeCollapsed')!)).toEqual(['questions/甲.md']);
    writeTreeOpen('questions/甲.md', true);
    expect(readTreeOpen('questions/甲.md')).toBe(true);
    expect(JSON.parse(localStorage.getItem('wiki.topicTreeCollapsed')!)).toEqual([]);
  });

  it('老版本全局的收起记录不再生效；记录坏了按展开算', () => {
    localStorage.setItem('wiki.topicTreeShown', 'false');
    expect(readTreeOpen('questions/甲.md')).toBe(true);
    localStorage.setItem('wiki.topicTreeCollapsed', '{oops');
    expect(readTreeOpen('questions/甲.md')).toBe(true);
  });
});
