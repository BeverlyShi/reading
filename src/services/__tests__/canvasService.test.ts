/**
 * canvasService.test.ts — 富节点数据层（BEV-128 / S1）
 *
 * 覆盖 parseNodeDetail 的存取闭环与容错：
 *   - null / 空 / 损坏 JSON / 结构非法 → 安全回退 null（不抛错）
 *   - 5 种 section（含 table 二维数组、timeline 对象数组）存取无损
 *   - role 非法兜底 point、summary 缺失兜底空串
 */

import { describe, it, expect } from 'vitest';
import { parseNodeDetail, type NodeDetail } from '../canvasService';

describe('parseNodeDetail', () => {
  it('null / 空字符串 → null（迁移前旧节点回退）', () => {
    expect(parseNodeDetail(null)).toBeNull();
    expect(parseNodeDetail('')).toBeNull();
  });

  it('损坏 JSON → null，不抛错', () => {
    expect(parseNodeDetail('{不是合法 json')).toBeNull();
  });

  it('非对象 / sections 非数组 → null', () => {
    expect(parseNodeDetail('123')).toBeNull();
    expect(parseNodeDetail('"str"')).toBeNull();
    expect(parseNodeDetail('null')).toBeNull();
    expect(parseNodeDetail('{"role":"concept","summary":"x"}')).toBeNull(); // 无 sections
    expect(parseNodeDetail('{"sections":"notarray"}')).toBeNull();
  });

  it('5 种 section 存取闭环（含 table 二维数组、timeline 对象数组）', () => {
    const detail: NodeDetail = {
      role: 'concept',
      summary: '长期看不到尽头的高压状态',
      sections: [
        { type: 'text', title: '定义', body: '长期持续、看不到尽头的高压状态' },
        { type: 'list', title: '常见例子', items: ['与伴侣争吵', '巨额债务', '慢性疾病'] },
        { type: 'table', title: '三种压力', headers: ['类型', '临时放松'], rows: [['急性', '有效'], ['慢性', '无效']] },
        { type: 'timeline', title: '被打乱的一天', items: [{ time: '清晨', label: '精力不足' }, { time: '夜里', label: '难以入睡' }] },
        { type: 'quote', title: '书中原文', body: '只有当压力源持续很长……', source: '《忙碌的大脑》' },
      ],
    };
    const parsed = parseNodeDetail(JSON.stringify(detail));
    expect(parsed).toEqual(detail);
  });

  it('role 非法 → 兜底 point；summary 缺失 → 空串', () => {
    expect(parseNodeDetail('{"role":"xxx","sections":[]}')).toEqual({
      role: 'point', summary: '', sections: [],
    });
  });

  it('合法 role / 空 sections 原样保留', () => {
    expect(parseNodeDetail('{"role":"point","summary":"机制说明","sections":[]}')).toEqual({
      role: 'point', summary: '机制说明', sections: [],
    });
  });
});
