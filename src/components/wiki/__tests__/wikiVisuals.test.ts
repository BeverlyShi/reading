import { describe, expect, it } from 'vitest';
import { MAP_CATEGORIES, mapCategoryOf } from '../wikiVisuals';

describe('地图六类显示分类', () => {
  it('顺序固定，内容总结与主题总结合成「总结」，七种底层类型各归一类', () => {
    expect(MAP_CATEGORIES.map(c => c.label)).toEqual(['原文', '总结', '概念', '实体', '摘录', '主题']);
    expect(mapCategoryOf('source').label).toBe('总结');
    expect(mapCategoryOf('output').label).toBe('总结');
    expect(mapCategoryOf('book').label).toBe('原文');
    expect(mapCategoryOf('question').label).toBe('主题');
    expect(MAP_CATEGORIES.flatMap(c => c.types).sort()).toEqual(['book', 'concept', 'entity', 'excerpt', 'output', 'question', 'source']);
  });
});
