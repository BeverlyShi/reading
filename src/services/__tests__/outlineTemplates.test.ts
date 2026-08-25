/**
 * outlineTemplates.test.ts — 大纲投影的三个内置模板（提炼到画布 · 批 3）
 *
 * 走**真引擎**（renderTemplate 求值 + 跑 layout + 拼皮肤），与模板库那三段样例同一条路。覆盖：
 *   AC-确定性：同样的输入跑两次，placements 一模一样（模板里不许有 Math.random / Date.now）。
 *   AC-时间轴：同一时间并成一条泳道、按时间从左到右，没写时间的排最右「未定时」。
 *   AC-四象限：两维度值按最小 / 最大归一化摆位（纵轴朝上），缺值的摆正中央。
 *   AC-网格：按 cols 换行。
 *   AC-属性翻译：观点 / 议题的 attrs 怎么变成槽位标签与分区参数。
 */
import { describe, it, expect } from 'vitest';
import { renderTemplate, type RawSlot } from '../canvas/templateEngine';
import {
  BUILTIN_OUTLINE_TEMPLATES,
  OUTLINE_TEMPLATES,
  isOutlineRegionSource,
  resolveOutlineTemplate,
} from '../outline/outlineTemplates';

const slotsOf = (labels: string[]): RawSlot[] =>
  labels.map((label, i) => ({ id: `s${i}`, label, cardId: `c${i}` }));

const xOf = (placements: Array<{ slotId: string; x: number; y: number }>, id: string) =>
  placements.find(p => p.slotId === id)!;

describe('内置模板 · 确定性', () => {
  it('AC-确定性：七个模板同输入跑两次，placements 完全一致', () => {
    const slots = slotsOf(['2019', '2019', '']);
    (['general', 'chronology', 'comparison', 'hierarchy', 'matrix', 'process', 'spatial'] as const).forEach(key => {
      const source = OUTLINE_TEMPLATES[key].source;
      const a = renderTemplate(source, { rawSlots: slots });
      const b = renderTemplate(source, { rawSlots: slots });
      expect(a.placements).toEqual(b.placements);
      expect(a.size).toEqual(b.size);
    });
  });

  it('AC-资产识别：七个真实 source 都能识别，只有 tag 的改写模板不能冒充内置资产', () => {
    BUILTIN_OUTLINE_TEMPLATES.forEach(template => {
      expect(isOutlineRegionSource(template.source)).toBe(true);
    });
    expect(isOutlineRegionSource('// @outline-template general\n({ name: "伪造" })')).toBe(false);
    expect(isOutlineRegionSource(
      OUTLINE_TEMPLATES.general.source.replace("name: '通用网格'", "name: '改写网格'"),
    )).toBe(false);
  });
});

describe('时间轴', () => {
  const source = OUTLINE_TEMPLATES.timeline.source;

  it('AC-时序：时间从左到右，没时间的排最右', () => {
    // 故意乱序给：1990 / 1980 / 没时间 / 1980
    const { placements } = renderTemplate(source, {
      rawSlots: slotsOf(['1990', '1980', '', '1980']),
    });

    const early = xOf(placements, 's1');
    const late = xOf(placements, 's0');
    const undated = xOf(placements, 's2');

    // 1980 在 1990 左边，没时间的垫底排最右
    expect(early.x).toBeLessThan(late.x);
    expect(late.x).toBeLessThan(undated.x);
  });

  it('AC-刻度：皮肤上写着每道的时间，缺时间的写「未定时」', () => {
    const { skinDoc } = renderTemplate(source, { rawSlots: slotsOf(['1980', '']) });
    expect(skinDoc).toContain('1980');
    expect(skinDoc).toContain('未定时');
  });
});

describe('四象限', () => {
  const source = OUTLINE_TEMPLATES.quadrant.source;

  it('AC-归一化：极值摆两角（纵轴朝上），缺值的摆正中央', () => {
    const { placements } = renderTemplate(source, { rawSlots: [
      { id: 's0', label: '', cardId: 'c0', data: { x: 0, y: 0 } },
      { id: 's1', label: '', cardId: 'c1', data: { x: 1, y: 1 } },
      { id: 's2', label: '', cardId: 'c2', data: {} },
    ] });

    const lowLeft = xOf(placements, 's0');
    const topRight = xOf(placements, 's1');
    const missing = xOf(placements, 's2');

    expect(lowLeft.x).toBeLessThan(topRight.x);
    // y 越小越靠上：值大的那张在上面
    expect(topRight.y).toBeLessThan(lowLeft.y);
    expect(missing.x).toBe((lowLeft.x + topRight.x) / 2);
    expect(missing.y).toBe((lowLeft.y + topRight.y) / 2);
  });

  it('AC-轴名：参数里的轴名进皮肤', () => {
    const { skinDoc } = renderTemplate(source, {
      rawSlots: slotsOf(['1,1']),
      params: { x_axis_label: '成本', y_axis_label: '效果' },
    });
    expect(skinDoc).toContain('成本');
    expect(skinDoc).toContain('效果');
  });
});

describe('网格', () => {
  it('AC-换行：每行 cols 张，第 cols+1 张落到下一行', () => {
    const { placements } = renderTemplate(OUTLINE_TEMPLATES.grid.source, {
      rawSlots: slotsOf(['', '', '']),
      params: { direction: 'vertical' },
    });

    expect(xOf(placements, 's1').x).toBe(xOf(placements, 's0').x);
    expect(xOf(placements, 's1').y).toBeGreaterThan(xOf(placements, 's0').y);
  });
});

describe('并列对比', () => {
  it('AC-列头：直接使用槽位 comparison_group，不接受隐藏 group_labels 覆盖', () => {
    const { skinDoc } = renderTemplate(OUTLINE_TEMPLATES.comparison.source, {
      rawSlots: [
        { id: 's0', label: '', cardId: 'c0', data: { comparison_group: '方案甲', order: 0 } },
        { id: 's1', label: '', cardId: 'c1', data: { comparison_group: '方案乙', order: 0 } },
      ],
      params: { group_labels: ['错误甲', '错误乙'], axis_label: '成本' },
    });

    expect(skinDoc).toContain('方案甲');
    expect(skinDoc).toContain('方案乙');
    expect(skinDoc).not.toContain('错误甲');
    expect(skinDoc).not.toContain('错误乙');
  });
});

describe('属性翻译', () => {
  it('AC-选模板：认得的名字取对应模板，其余一律回落网格', () => {
    expect(resolveOutlineTemplate('timeline').key).toBe('timeline');
    expect(resolveOutlineTemplate('Quadrant').key).toBe('quadrant');
    expect(resolveOutlineTemplate(undefined).key).toBe('grid');
    expect(resolveOutlineTemplate('斐波那契').key).toBe('grid');
  });

  it('AC-槽位标签：时间轴吃 time，四象限吃 x_value/y_value（缺一个当没给）', () => {
    expect(OUTLINE_TEMPLATES.timeline.labelFrom({ time: '2019-03' })).toBe('2019-03');
    expect(OUTLINE_TEMPLATES.timeline.labelFrom({})).toBe('');
    expect(OUTLINE_TEMPLATES.quadrant.labelFrom({ x_value: 1, y_value: '2' })).toBe('1,2');
    expect(OUTLINE_TEMPLATES.quadrant.labelFrom({ x_value: 1 })).toBe('');
    expect(OUTLINE_TEMPLATES.grid.labelFrom({ time: '2019' })).toBe('');
  });

  it('AC-分区参数：议题的轴名进四象限的参数，没写就不覆盖', () => {
    expect(OUTLINE_TEMPLATES.quadrant.paramsFrom({ axis_x: '成本', axis_y: '效果' }))
      .toEqual({ axisX: '成本', axisY: '效果' });
    expect(OUTLINE_TEMPLATES.quadrant.paramsFrom({})).toEqual({});
  });
});
