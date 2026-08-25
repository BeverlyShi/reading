/**
 * templateEngine.test.ts — 布局模板引擎验收（画布布局模板 · 批 1）
 *
 * 全是纯函数，直调即可（Worker 在 jsdom 里没有，也不该在这里被牵扯进来）。覆盖：
 *   AC-求值：三个预设都解析得通，manifest 字段与代码里写的一致。
 *   AC-坏代码：语法错 / 缺 layout / slotModel 不认，一律抛带中文说明的错。
 *   AC-拍平：折叠子树不下发、depth/parentId/order 正确、卡片标题带进 title。
 *   AC-骨架：三个预设 placement 数 == 拍平槽位数、坐标有限、区域尺寸不小于包围盒。
 *   AC-皮肤文档：token 注进 :root，能闭合标签的脏 token 值被挡在外面。
 *   AC-槽位操作：list/tree/grid 的每种操作都返回新数组、原数组不动。
 */
import { describe, it, expect } from 'vitest';
import {
  CARD_METRICS, buildSkinDoc, defaultParams, evaluateTemplate, flattenSlots, renderTemplate,
  runLayout, seedSlots, slotOps, type RawSlot, type RegionInput,
} from '../canvas/templateEngine';
import { TEMPLATE_SAMPLES } from '../canvas/templateSamples';

const sample = (key: 'timeline' | 'tree' | 'grid') => TEMPLATE_SAMPLES.find(s => s.key === key)!;

/** 造 id 的计数器：测试里要能预期新槽位叫什么 */
function counter(prefix = 'n') {
  let i = 0;
  return () => `${prefix}${++i}`;
}

const region = (over: Partial<RegionInput> = {}): RegionInput => ({
  w: 900, h: 900, rows: 2, cols: 2, ...CARD_METRICS, ...over,
});

describe('模板求值', () => {
  it('AC-求值：三个预设都解析得通，manifest 如实反映代码', () => {
    const timeline = evaluateTemplate(sample('timeline').source).manifest;
    expect(timeline.name).toBe('时间轴');
    expect(timeline.slotModel).toBe('list');
    expect(timeline.initialSlots).toHaveLength(2);
    expect(timeline.initialSlots[0].data).toEqual({ time_value: '2024', time_label: '2024' });
    expect(timeline.hasChrome).toBe(false);
    expect(timeline.hasSecondary).toBe(false);
    expect(timeline.hasReveal).toBe(false);
    expect(defaultParams(timeline).direction).toBe('horizontal');

    const tree = evaluateTemplate(sample('tree').source).manifest;
    expect(tree.slotModel).toBe('tree');
    expect(tree.hasReveal).toBe(true);
    expect(tree.initialSlots[0].children).toHaveLength(2);

    const grid = evaluateTemplate(sample('grid').source).manifest;
    expect(grid.slotModel).toBe('list');
    expect(grid.initialSlots).toHaveLength(3);
  });

  it('AC-坏代码：语法错 / 缺 layout / slotModel 不认，都抛中文错', () => {
    expect(() => evaluateTemplate('({ name: ')).toThrow(/模板代码求值失败/);
    expect(() => evaluateTemplate('')).toThrow(/空的/);
    expect(() => evaluateTemplate("({ slotModel: 'list', skin: function(){ return ''; } })"))
      .toThrow(/缺少 layout/);
    expect(() => evaluateTemplate("({ slotModel: 'list', layout: function(){ return {}; } })"))
      .toThrow(/缺少 skin/);
    expect(() => evaluateTemplate("({ slotModel: 'radial', layout: function(){}, skin: function(){} })"))
      .toThrow(/slotModel 必须是/);
    expect(() => evaluateTemplate('42')).toThrow(/求值出一个对象/);
  });

  it('AC-禁动态加载：import() / importScripts 的模板码一律拒（CSP 拦不住这条路）', () => {
    expect(() => evaluateTemplate("({ slotModel: 'list', layout: function(){ return import('https://evil.example.com/x.js'); }, skin: function(){ return ''; } })"))
      .toThrow(/不允许动态加载外部模块/);
    expect(() => evaluateTemplate("({ slotModel: 'list', layout: function(){ importScripts('//cdn.example.com/a.js'); }, skin: function(){ return ''; } })"))
      .toThrow(/不允许动态加载外部模块/);
  });
});

describe('槽位拍平', () => {
  const module = evaluateTemplate(sample('tree').source);

  it('AC-拍平：depth / parentId / order 正确，折叠的子树整棵不下发', () => {
    const raw = seedSlots([{
      id: '', label: '根', children: [{ id: '', label: '子', children: [{ id: '', label: '孙' }] }, { id: '', label: '子二' }],
    }], counter('s'));
    const full = flattenSlots(raw, 'tree', module);
    expect(full).toHaveLength(4);
    expect(full[0]).toMatchObject({ depth: 0, parentId: null, index: 0, order: 0, hasChildren: true });
    expect(full[1]).toMatchObject({ depth: 1, parentId: full[0].id, index: 0 });
    expect(full[2]).toMatchObject({ depth: 2, parentId: full[1].id, hasChildren: false });
    // depth >= 2 走模板的 reveal()
    expect(full[2].reveal).toBe('title');
    expect(full[0].reveal).toBe('full');

    const folded = flattenSlots(slotOps.toggleCollapse(raw, full[1].id), 'tree', module);
    expect(folded).toHaveLength(3);
    expect(folded.map(s => s.id)).not.toContain(full[2].id);
    expect(folded.find(s => s.id === full[1].id)).toMatchObject({ collapsed: true, hasChildren: true });
  });

  it('AC-拍平：槽里有卡时带上 hasCard 与卡片标题，用户手动 reveal 压过模板默认', () => {
    let raw = seedSlots([{
      id: '', label: '根', children: [{ id: '', label: '子', children: [{ id: '', label: '孙' }] }],
    }], counter('s'));
    const leafId = flattenSlots(raw, 'tree', module)[2].id;
    raw = slotOps.setCard(raw, leafId, 'card-9');
    raw = slotOps.setReveal(raw, leafId, 'dot');

    const leaf = flattenSlots(raw, 'tree', module, { 'card-9': '1% 的复利' }).find(s => s.id === leafId)!;
    expect(leaf).toMatchObject({ hasCard: true, title: '1% 的复利', reveal: 'dot' });
  });

  it('AC-拍平：非 tree 模型不吃 children，层级恒为 0', () => {
    const list = evaluateTemplate(sample('timeline').source);
    const raw: RawSlot[] = [{ id: 'a', label: 'A', children: [{ id: 'b', label: 'B' }] }];
    const flat = flattenSlots(raw, 'list', list);
    expect(flat).toHaveLength(1);
    expect(flat[0]).toMatchObject({ depth: 0, hasChildren: false });
  });

  it('AC-槽位数据：嵌套 JSON 经种子、拍平和克隆后保留，不与原值共享引用', () => {
    const list = evaluateTemplate(sample('timeline').source);
    const seeded = seedSlots([{
      id: '',
      label: '节点',
      data: { point: { x: 0.25, y: 0.75 }, tags: ['a', 'b'] },
    }], counter('s'));
    const flat = flattenSlots(seeded, 'list', list);
    expect(flat[0].data).toEqual({ point: { x: 0.25, y: 0.75 }, tags: ['a', 'b'] });

    const changed = slotOps.setData(seeded, seeded[0].id, { point: { x: 1, y: 0 } });
    expect(changed[0].data).toEqual({ point: { x: 1, y: 0 } });
    expect(seeded[0].data).toEqual({ point: { x: 0.25, y: 0.75 }, tags: ['a', 'b'] });
  });
});

describe('跑骨架', () => {
  it.each(['timeline', 'tree', 'grid'] as const)('AC-骨架：%s 的 placement 一一对应槽位且坐标有限', key => {
    const module = evaluateTemplate(sample(key).source);
    const raw = seedSlots(module.manifest.initialSlots, counter('s'));
    const flat = flattenSlots(raw, module.manifest.slotModel, module);
    const res = runLayout(module, flat, defaultParams(module), region());

    expect(res.placements).toHaveLength(flat.length);
    expect(res.placements.map(p => p.slotId).sort()).toEqual(flat.map(s => s.id).sort());
    res.placements.forEach(p => {
      [p.x, p.y, p.w, p.h].forEach(v => expect(Number.isFinite(v)).toBe(true));
    });

    // 区域不小于包围盒（否则卡片会被区域边界切掉）
    const maxX = Math.max(...res.placements.map(p => p.x + p.w));
    const maxY = Math.max(...res.placements.map(p => p.y + p.h));
    expect(res.size.w).toBeGreaterThanOrEqual(maxX);
    expect(res.size.h).toBeGreaterThanOrEqual(maxY);
  });

  it('AC-坏骨架：抛错 / 返回野 slotId / 返回 NaN，都被挡下并说清原因', () => {
    const base = "layout: LAYOUT, skin: function(){ return ''; }";
    const make = (layout: string) => evaluateTemplate(`({ slotModel: 'list', ${base.replace('LAYOUT', layout)} })`);
    const flat = flattenSlots([{ id: 'a', label: 'A' }], 'list', make('function(){ return { placements: [] }; }'));
    const params = {};

    expect(() => runLayout(make('function(){ throw new Error("炸了"); }'), flat, params, region()))
      .toThrow(/骨架 layout\(\) 抛错：炸了/);
    expect(() => runLayout(make('function(){ return {}; }'), flat, params, region()))
      .toThrow(/placements 不是数组/);
    expect(() => runLayout(make("function(){ return { placements: [{ slotId: 'zzz', x: 0, y: 0, w: 1, h: 1 }] }; }"), flat, params, region()))
      .toThrow(/slotId 不是拍平后的槽位/);
    expect(() => runLayout(make("function(){ return { placements: [{ slotId: 'a', x: 0, y: NaN, w: 1, h: 1 }] }; }"), flat, params, region()))
      .toThrow(/y 不是有限数字/);
  });
});

describe('皮肤文档', () => {
  it('AC-token：干净的值注进 :root，能闭合标签的脏值被挡在外面', () => {
    const doc = buildSkinDoc({
      skinHtml: '<svg></svg>',
      size: { w: 400, h: 300 },
      tokens: {
        '--canvas-accent': '#3457d5',
        '--canvas-bg': 'rgba(255, 255, 255, .5)',
        '--canvas-evil': '</style><script>alert(1)</script>',
        'canvas-no-dashes': '#fff',
      },
    });

    expect(doc).toContain('--canvas-accent:#3457d5;');
    expect(doc).toContain('--canvas-bg:rgba(255, 255, 255, .5);');
    expect(doc).not.toContain('--canvas-evil');
    expect(doc).not.toContain('<script>');
    expect(doc).not.toContain('canvas-no-dashes');
    expect(doc).toContain('<svg></svg>');
  });

  it('AC-禁网：皮肤文档是完整 HTML，head 里带禁网 CSP', () => {
    const doc = buildSkinDoc({ skinHtml: '<svg></svg>', size: { w: 400, h: 300 } });

    expect(doc.startsWith('<!doctype html><html><head>')).toBe(true);
    expect(doc).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('img-src data:');
    expect(doc).toContain('</body></html>');
  });

  it('AC-拼装：外衣钉在 placement 左上角，有图例时文档加宽 240', () => {
    const doc = buildSkinDoc({
      skinHtml: '',
      chromes: [{ placement: { slotId: 'a', x: 12, y: 34, w: 380, h: 460 }, html: '<span>站名</span>' }],
      secondaryHtml: '<ol><li>一</li></ol>',
      size: { w: 400, h: 300 },
    });
    expect(doc).toContain('left:12px;top:34px;width:380px');
    expect(doc).toContain('width:640px');
    expect(doc).toContain('<li>一</li>');
  });
});

describe('整段渲染', () => {
  it('AC-总入口：不给槽位就用 initialSlots 现搭一套，皮肤文档带上外衣与图例', () => {
    const res = renderTemplate(sample('timeline').source, { tokens: { '--canvas-accent': '#3457d5' } });
    expect(res.flat).toHaveLength(2);
    expect(res.placements).toHaveLength(2);
    expect(res.skinDoc).toContain('--canvas-accent:#3457d5;');
    expect(res.skinDoc).toContain('<svg');
    expect(res.size.w).toBeGreaterThan(0);
  });

  it('AC-参数：传进来的方向压过声明里的默认值', () => {
    const horizontal = renderTemplate(sample('timeline').source, { params: { direction: 'horizontal' } });
    const vertical = renderTemplate(sample('timeline').source, { params: { direction: 'vertical' } });
    expect(horizontal.placements[1].y).toBe(horizontal.placements[0].y);
    expect(vertical.placements[1].y).toBeGreaterThan(vertical.placements[0].y);
  });
});

describe('槽位操作', () => {
  const list: RawSlot[] = [
    { id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' },
  ];

  it('AC-list：前插 / 后插 / 上移 / 下移 / 删除，都返回新数组且原数组不动', () => {
    const before = slotOps.insertBefore(list, 'b', counter());
    expect(before.map(s => s.id)).toEqual(['a', 'n1', 'b', 'c']);
    expect(before[1].label).toBe('新槽位');

    expect(slotOps.insertAfter(list, 'b', counter()).map(s => s.id)).toEqual(['a', 'b', 'n1', 'c']);
    expect(slotOps.moveUp(list, 'c').map(s => s.id)).toEqual(['a', 'c', 'b']);
    expect(slotOps.moveUp(list, 'a').map(s => s.id)).toEqual(['a', 'b', 'c']);
    expect(slotOps.moveDown(list, 'a').map(s => s.id)).toEqual(['b', 'a', 'c']);
    expect(slotOps.moveDown(list, 'c').map(s => s.id)).toEqual(['a', 'b', 'c']);
    expect(slotOps.remove(list, 'b').map(s => s.id)).toEqual(['a', 'c']);

    expect(list.map(s => s.id)).toEqual(['a', 'b', 'c']);
    expect(slotOps.setLabel(list, 'a', '改过')[0].label).toBe('改过');
    expect(list[0].label).toBe('A');
  });

  it('AC-tree：加子节点 / 加兄弟 / 折叠 / 删除连子树', () => {
    const tree: RawSlot[] = [
      { id: 'root', label: '根', children: [{ id: 'k1', label: '子', children: [{ id: 'k11', label: '孙' }] }] },
    ];

    const withChild = slotOps.addChild(tree, 'k1', counter());
    expect(withChild[0].children![0].children!.map(s => s.id)).toEqual(['k11', 'n1']);
    expect(tree[0].children![0].children).toHaveLength(1);

    const withSibling = slotOps.addSibling(tree, 'k1', counter());
    expect(withSibling[0].children!.map(s => s.id)).toEqual(['k1', 'n1']);

    expect(slotOps.toggleCollapse(tree, 'k1')[0].children![0].collapsed).toBe(true);

    const pruned = slotOps.remove(tree, 'k1');
    expect(pruned[0].children).toHaveLength(0);
    expect(slotOps.findSlot(pruned, 'k11')).toBeNull();
    expect(slotOps.findSlot(tree, 'k11')).not.toBeNull();
  });

  it('AC-grid：加一行 / 加一列后，新格子都有槽位盖住', () => {
    const module = evaluateTemplate(`({
      name: '测试格子', slotModel: 'grid',
      initialSlots: [
        { cell: { row: 0, col: 0 } }, { cell: { row: 0, col: 1 } },
        { cell: { row: 1, col: 0 } }, { cell: { row: 1, col: 1 } }
      ],
      layout: function (slots, p, region) { return { placements: slots.map(function (s) { return { slotId: s.id, x: s.cell.col * region.cardW, y: s.cell.row * region.cardH, w: region.cardW, h: region.cardH }; }) }; },
      skin: function () { return ''; }
    })`);
    const raw = seedSlots(module.manifest.initialSlots, counter('s'));

    const rowAdded = slotOps.addRow(raw, 2, 2, counter('r'));
    expect(rowAdded).toMatchObject({ rows: 3, cols: 2 });
    expect(rowAdded.slots.filter(s => s.cell?.row === 2).map(s => s.cell!.col)).toEqual([0, 1]);

    const colAdded = slotOps.addCol(rowAdded.slots, rowAdded.rows, rowAdded.cols, counter('c'));
    expect(colAdded).toMatchObject({ rows: 3, cols: 3 });
    expect(colAdded.slots.filter(s => s.cell?.col === 2).map(s => s.cell!.row)).toEqual([0, 1, 2]);

    // 每一格都被盖住了，跑一遍骨架看看没有漏网的
    const flat = flattenSlots(colAdded.slots, 'grid', module);
    const cells = new Set(flat.map(s => `${s.cell?.row},${s.cell?.col}`));
    expect(cells.size).toBe(9);
    const res = runLayout(module, flat, defaultParams(module), region({ rows: 3, cols: 3 }));
    expect(res.placements).toHaveLength(9);
  });

  it('AC-通用：偏移 / 露出 / 装卸卡片，找不到槽位时原样返回', () => {
    const moved = slotOps.setOffset(list, 'a', { dx: 12, dy: -8 });
    expect(moved[0].offset).toEqual({ dx: 12, dy: -8 });

    const dotted = slotOps.setReveal(list, 'a', 'dot');
    expect(dotted[0].reveal).toBe('dot');
    expect(slotOps.setReveal(dotted, 'a', null)[0].reveal).toBeUndefined();

    const filled = slotOps.setCard(list, 'a', 'card-1');
    expect(filled[0].cardId).toBe('card-1');
    expect(slotOps.setCard(filled, 'a', null)[0].cardId).toBeUndefined();

    expect(slotOps.remove(list, '不存在')).toBe(list);
  });
});
