/**
 * slashMenuComponents.test.ts — / 菜单的组件库分组（画布交互重构 · 批 2）
 *
 * 只测清单装配这一段纯逻辑（浮层与插入走人肉验收）。覆盖：
 *   AC-空库：末尾多一条置灰提示项，不可选。
 *   AC-有组件：每个组件一项，带着组件本体，副行是字段数。
 *   AC-过滤：能按组件名搜到；一旦开始搜，空库提示项不再露面（那是噪音）。
 */
import { describe, it, expect } from 'vitest';
import { SLASH_ITEMS, componentSlashItems, filterSlashItems } from '../SlashMenu';
import type { CanvasComponent } from '@/services/canvas/componentLibrary';

const comp = (id: string, name: string, fieldCount = 0): CanvasComponent => ({
  id,
  name,
  height: 220,
  fields: Array.from({ length: fieldCount }, (_, i) => ({ key: `k${i}`, label: `字段${i}`, default: '' })),
  body: '<div></div>',
  source: '',
  createdAt: 0,
});

describe('/ 菜单 · 组件库分组', () => {
  it('AC-空库：一条置灰的「去入库」提示，不可选', () => {
    const items = componentSlashItems([]);

    expect(items).toHaveLength(1);
    expect(items[0].disabled).toBe(true);
    expect(items[0].component).toBeUndefined();
    expect(items[0].hint).toContain('组件库');
  });

  it('AC-有组件：每个组件一项，带本体、副行是字段数', () => {
    const items = componentSlashItems([comp('c1', '旅行行程', 7)]);

    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('旅行行程');
    expect(items[0].hint).toBe('7 个数据字段');
    expect(items[0].component?.id).toBe('c1');
    expect(items[0].group).toBe('组件库');
  });

  it('AC-空查询：基本方块在前，组件分组在末尾', () => {
    const items = filterSlashItems('', [comp('c1', '旅行行程')]);

    expect(items).toHaveLength(SLASH_ITEMS.length + 1);
    expect(items[items.length - 1].component?.id).toBe('c1');
  });

  it('AC-过滤：搜得到组件名，搜的时候不再露空库提示', () => {
    expect(filterSlashItems('旅行', [comp('c1', '旅行行程')]).map(i => i.title)).toEqual(['旅行行程']);
    expect(filterSlashItems('biao', []).some(i => i.disabled)).toBe(false);
  });
});
