import { describe, expect, it } from 'vitest';

import { APP_CATALOG, appToolInputSchema, appToolSpec, searchAppCatalog, tokenizeForSearch } from '../catalog.js';

const ids = (query: string) => searchAppCatalog(query).map(app => app.id);

describe('应用目录', () => {
  it('工具名一律以应用 id 加下划线开头（助手侧靠前缀认应用、给白名单写通配）', () => {
    for (const app of APP_CATALOG) {
      for (const tool of app.tools) expect(tool.name.startsWith(`${app.id}_`)).toBe(true);
    }
  });

  it('工具名 → 应用与工具', () => {
    expect(appToolSpec('notes_delete')?.app.id).toBe('notes');
    expect(appToolSpec('notes_delete')?.tool.annotations?.destructiveHint).toBe(true);
    expect(appToolSpec('edit_page')).toBeUndefined();
  });

  it('参数 → JSON Schema：按语言取说明，必填项列进 required', () => {
    const schema = appToolInputSchema(appToolSpec('notes_update')!.tool, 'en');
    expect(schema).toMatchObject({ type: 'object', required: ['id', 'text'] });
    expect((schema.properties as Record<string, { description: string }>).text.description).toBe('New text');
    expect(appToolInputSchema(appToolSpec('notes_list')!.tool, 'zh').required).toBeUndefined();
  });
});

describe('找应用（汉字切两字词）', () => {
  it('切词：汉字切成重叠两字词 + 单字，拉丁字母小写、去虚词', () => {
    expect(tokenizeForSearch('记一下')).toEqual({ bigrams: ['记一', '一下'], chars: ['记', '一', '下'], words: [] });
    expect(tokenizeForSearch('Add to Notes').words).toEqual(['notes']);
  });

  it('「记一下」「便签」「notes」都找到便签', () => {
    expect(ids('记一下')).toEqual(['notes']);
    expect(ids('便签')).toEqual(['notes']);
    expect(ids('notes')).toEqual(['notes']);
    expect(ids('帮我记到便签里')).toEqual(['notes']);
    expect(ids('memo')).toEqual(['notes']);
  });

  it('不相干的说法找不到（说明里的单字、泛词不算）', () => {
    expect(ids('天气怎么样')).toEqual([]);
    expect(ids('下载视频')).toEqual([]);
    expect(ids('用户')).toEqual([]);
    expect(ids('weather forecast')).toEqual([]);
    expect(ids('')).toEqual([]);
  });

  it('最多 5 个', () => {
    expect(searchAppCatalog('便签', 5).length).toBeLessThanOrEqual(5);
  });
});
