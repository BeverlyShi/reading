/**
 * materialBlock.test.ts — 材料积木的解析与压平（大纲 2.0 · 批次二）
 *
 * 纯函数验收，不碰 DB：
 *   AC-五种压平：文本 / 引用取正文、清单逐条换行、时间线「时间：事件」+ 回环、对比表出 markdown 表格。
 *   AC-字段翻译：模型侧字段名（content / steps）翻成存储侧（body / items），尺寸与空值按 Section 净化。
 *   AC-容错降级：未知类型有正文 → 文本积木；坏 JSON / 空列 → 拿 content 当文本积木；一律不抛错。
 */
import { describe, it, expect } from 'vitest';
import {
  flattenMaterialBlock, materialBlockOf, normalizeMaterialBlock, parseMaterialBlockJson, textMaterialBlock,
} from '../canvas/materialBlock';

describe('积木压平（写入 content 列的那段文本）', () => {
  it('AC-文本 / 引用：主题标题一行 + 正文原样', () => {
    const text = normalizeMaterialBlock({ type: 'text', title: '慢性压力的神经炎症假说', content: '长期皮质醇升高会让小胶质细胞持续激活。' })!;
    expect(flattenMaterialBlock(text)).toBe('慢性压力的神经炎症假说\n长期皮质醇升高会让小胶质细胞持续激活。');

    const quote = normalizeMaterialBlock({ type: 'quote', title: '作者原话', content: '大脑不是坏了，是过载了。', source: '第 3 章' })!;
    expect(quote.type).toBe('quote');
    expect(flattenMaterialBlock(quote)).toBe('作者原话\n大脑不是坏了，是过载了。');
  });

  it('AC-清单：条目逐条换行', () => {
    const list = normalizeMaterialBlock({ type: 'list', title: '三连症的表现', items: ['注意力涣散', '', '情绪易激惹', '入睡困难'] })!;
    expect(list).toMatchObject({ type: 'list', items: ['注意力涣散', '情绪易激惹', '入睡困难'] });
    expect(flattenMaterialBlock(list)).toBe('三连症的表现\n注意力涣散\n情绪易激惹\n入睡困难');
  });

  it('AC-时间线：「时间：事件」逐条，回环说明另起一行', () => {
    const timeline = normalizeMaterialBlock({
      type: 'timeline',
      title: '兴奋剂—镇静剂循环',
      steps: [{ time: '白天', label: '靠咖啡因强撑专注' }, { time: '晚上', label: '靠酒精褪黑素求入睡' }],
      loop: '睡眠更差，回到白天更疲惫',
    })!;
    expect(flattenMaterialBlock(timeline)).toBe(
      '兴奋剂—镇静剂循环\n白天：靠咖啡因强撑专注\n晚上：靠酒精褪黑素求入睡\n回环：睡眠更差，回到白天更疲惫',
    );
  });

  it('AC-时间线：没有时间点的步骤只出内容，不留空冒号', () => {
    const chain = normalizeMaterialBlock({ type: 'timeline', title: '因果链', steps: ['压力升高', { label: '睡眠变浅' }] })!;
    expect(flattenMaterialBlock(chain)).toBe('因果链\n压力升高\n睡眠变浅');
  });

  it('AC-对比表：压成 markdown 表格（替代旧链路的「a | b；c | d」有损格式）', () => {
    const table = normalizeMaterialBlock({
      type: 'table',
      title: '两种应对方式的差别',
      headers: ['做法', '短期', '长期'],
      rows: [['靠咖啡因', '清醒', '睡眠更差'], ['规律短睡', '略慢', '恢复稳定']],
    })!;
    expect(flattenMaterialBlock(table)).toBe(
      '两种应对方式的差别\n'
      + '| 做法 | 短期 | 长期 |\n'
      + '| --- | --- | --- |\n'
      + '| 靠咖啡因 | 清醒 | 睡眠更差 |\n'
      + '| 规律短睡 | 略慢 | 恢复稳定 |',
    );
  });

  it('AC-对比表：行长与表头对齐（多的截断、少的补空），单元格里的竖线转义', () => {
    const table = normalizeMaterialBlock({
      type: 'table', title: '', headers: ['A', 'B'], rows: [['1', '2', '3'], ['只有一格'], ['含|竖线', 'x']],
    })!;
    expect(flattenMaterialBlock(table)).toBe(
      '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 只有一格 |  |\n| 含\\|竖线 | x |',
    );
  });
});

describe('容错解析（坏结构只降级，不抛错）', () => {
  it('AC-未知类型有正文 → 文本积木；一个字都捞不出 → 丢弃', () => {
    expect(normalizeMaterialBlock({ type: 'matrix', title: 'X', content: '还是有话说' }))
      .toEqual({ type: 'text', title: 'X', body: '还是有话说' });
    expect(normalizeMaterialBlock({ type: 'matrix', title: 'X' })).toBeNull();
    expect(normalizeMaterialBlock({ type: 'list', title: '空清单', items: [] })).toBeNull();
    expect(normalizeMaterialBlock(null)).toBeNull();
    expect(normalizeMaterialBlock('一段字符串')).toBeNull();
  });

  it('AC-结构填坏 → 降级文本积木保住内容（对比表少表头、时间线只剩残片都不丢字）', () => {
    expect(normalizeMaterialBlock({ type: 'table', title: '缺表头', rows: [['甲', '乙'], ['丙', '丁']] }))
      .toEqual({ type: 'text', title: '缺表头', body: '甲 | 乙\n丙 | 丁' });
    expect(normalizeMaterialBlock({ type: 'timeline', title: '残缺链', steps: [], loop: '又绕回起点' }))
      .toEqual({ type: 'text', title: '残缺链', body: '回环：又绕回起点' });
  });

  it('AC-结构填坏但给了备选正文：正文优先，不拿捞出来的残片顶替', () => {
    expect(normalizeMaterialBlock(
      { type: 'table', title: '缺表头', rows: [['甲', '乙']] },
      '这段是模型另外给的完整正文',
    )).toEqual({ type: 'text', title: '缺表头', body: '这段是模型另外给的完整正文' });
  });

  it('AC-坏 JSON / 空列 → 拿 content 当文本积木', () => {
    expect(parseMaterialBlockJson('{不是 JSON')).toBeNull();
    expect(parseMaterialBlockJson(null)).toBeNull();
    expect(materialBlockOf(null, '存量的一段纯文本材料'))
      .toEqual({ type: 'text', title: '', body: '存量的一段纯文本材料' });
    expect(materialBlockOf('{坏了', '正文还在'))
      .toEqual({ type: 'text', title: '', body: '正文还在' });
    // 连正文都空：给一块空文本积木，调用方不必再兜底
    expect(materialBlockOf(null, '')).toEqual({ type: 'text', title: '', body: '' });
  });

  it('AC-积木 JSON 原样回读（存进去什么形状，读出来还是什么形状）', () => {
    const block = normalizeMaterialBlock({ type: 'list', title: '两条', items: ['甲', '乙'] })!;
    expect(parseMaterialBlockJson(JSON.stringify(block))).toEqual(block);
  });

  it('AC-纯文本 → 文本积木；空文本没有积木', () => {
    expect(textMaterialBlock('  一段总结  ')).toEqual({ type: 'text', title: '', body: '一段总结' });
    expect(textMaterialBlock('   ')).toBeNull();
  });
});
