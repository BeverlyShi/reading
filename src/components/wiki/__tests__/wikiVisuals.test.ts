// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAP_CATEGORIES, mapCategoryOf } from '../wikiVisuals';

describe('地图四类显示分类', () => {
  it('顺序固定，总结叫「页面」，四种底层类型各归一类', () => {
    expect(MAP_CATEGORIES.map(c => c.label)).toEqual(['原文', '页面', '摘录', '主题']);
    expect(mapCategoryOf('output').label).toBe('页面');
    expect(mapCategoryOf('book').label).toBe('原文');
    expect(mapCategoryOf('question').label).toBe('主题');
    expect(MAP_CATEGORIES.flatMap(c => c.types).sort()).toEqual(['book', 'excerpt', 'output', 'question']);
  });
});
