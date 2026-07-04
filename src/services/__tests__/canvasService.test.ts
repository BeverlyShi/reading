/**
 * canvasService.test.ts — 富节点数据层（BEV-128 / S1）
 *
 * 覆盖 parseNodeDetail 的存取闭环与容错：
 *   - null / 空 / 损坏 JSON / 结构非法 → 安全回退 null（不抛错）
 *   - 5 种 section（含 table 二维数组、timeline 对象数组）存取无损
 *   - role 非法兜底 point、summary 缺失兜底空串
 */

import { describe, it, expect } from 'vitest';
import { ensureSectionIds, parseNodeDetail, sanitizeSections, serializeNodeDetail, validateSection, type NodeDetail } from '../canvasService';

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

  it('坏 section 被净化：单个坏积木丢弃，节点其余存活', () => {
    // 含一个合法 text + 一个未知 type + 一个缺 body 的 quote
    const raw = JSON.stringify({
      role: 'concept', summary: 's',
      sections: [
        { type: 'text', title: 'T', body: 'B' },
        { type: 'unknown', title: 'X' },
        { type: 'quote', title: 'Q' },
      ],
    });
    expect(parseNodeDetail(raw)).toEqual({
      role: 'concept', summary: 's',
      sections: [{ type: 'text', title: 'T', body: 'B' }],
    });
  });
});

describe('validateSection（逐积木校验）', () => {
  it('text：body 非空通过；空则丢；title 缺失兜底空串', () => {
    expect(validateSection({ type: 'text', body: 'x' })).toEqual({ type: 'text', title: '', body: 'x' });
    expect(validateSection({ type: 'text', title: 'T', body: '  ' })).toBeNull();
    expect(validateSection({ type: 'text', title: 'T' })).toBeNull();
  });

  it('list：过滤空串后非空通过；全空则丢', () => {
    expect(validateSection({ type: 'list', title: 'L', items: ['a', '', '  ', 'b'] }))
      .toEqual({ type: 'list', title: 'L', items: ['a', 'b'] });
    expect(validateSection({ type: 'list', items: ['', ' '] })).toBeNull();
    expect(validateSection({ type: 'list', items: 'notarray' })).toBeNull();
  });

  it('table：行规整到 headers.length（截断/补空）；无表头或无有效行则丢', () => {
    expect(validateSection({
      type: 'table', title: 'T', headers: ['A', 'B'],
      rows: [['1', '2', '3'], ['x'], ['', '']],
    })).toEqual({
      type: 'table', title: 'T', headers: ['A', 'B'],
      rows: [['1', '2'], ['x', '']], // 第三行整行空被丢
    });
    expect(validateSection({ type: 'table', headers: [], rows: [['x']] })).toBeNull();
    expect(validateSection({ type: 'table', headers: ['A'], rows: [] })).toBeNull();
  });

  it('timeline：缺 label 的项被丢（time 可选，BEV-297 放宽）；项空则丢整块', () => {
    expect(validateSection({
      type: 'timeline', title: 'TL',
      items: [{ time: '清晨', label: '精力不足' }, { time: '', label: 'x' }, { time: '夜里' }],
    })).toEqual({ type: 'timeline', title: 'TL', items: [{ time: '清晨', label: '精力不足' }, { time: '', label: 'x' }] });
    expect(validateSection({ type: 'timeline', items: [{ time: '', label: '' }] })).toBeNull();
    expect(validateSection({ type: 'timeline', items: [{ time: '只有时间没内容' }] })).toBeNull();
  });

  it('quote：body 必填、source 可选', () => {
    expect(validateSection({ type: 'quote', title: 'Q', body: 'b', source: '《书》' }))
      .toEqual({ type: 'quote', title: 'Q', body: 'b', source: '《书》' });
    expect(validateSection({ type: 'quote', body: 'b' }))
      .toEqual({ type: 'quote', title: '', body: 'b' });
    expect(validateSection({ type: 'quote', title: 'Q' })).toBeNull();
  });

  it('未知 type / 非对象 → null', () => {
    expect(validateSection({ type: 'chart', title: 'x' })).toBeNull();
    expect(validateSection(null)).toBeNull();
    expect(validateSection('str')).toBeNull();
  });
});

describe('sanitizeSections', () => {
  it('非数组 → []', () => {
    expect(sanitizeSections('x')).toEqual([]);
    expect(sanitizeSections(undefined)).toEqual([]);
    expect(sanitizeSections({})).toEqual([]);
  });

  it('混合数组：保留合法、丢弃非法', () => {
    expect(sanitizeSections([
      { type: 'text', title: 'T', body: 'B' },
      { type: 'list', items: [] },        // 空 → 丢
      { type: 'bogus' },                  // 未知 → 丢
      { type: 'quote', body: 'q' },
    ])).toEqual([
      { type: 'text', title: 'T', body: 'B' },
      { type: 'quote', title: '', body: 'q' },
    ]);
  });
});

// ── BEV-297：块 id + timeline.loop ──────────────────────────────────────────
describe('BEV-297 块 id 与 timeline.loop', () => {
  it('validateSection：合法 id 保留，空串/非串 id 剥除，其余未知字段照旧剥除', () => {
    expect(validateSection({ type: 'text', id: 'blk-1', title: 'T', body: 'B' }))
      .toEqual({ type: 'text', id: 'blk-1', title: 'T', body: 'B' });
    expect(validateSection({ type: 'text', id: '  ', body: 'B' }))
      .toEqual({ type: 'text', title: '', body: 'B' });
    expect(validateSection({ type: 'text', id: 42, body: 'B' }))
      .toEqual({ type: 'text', title: '', body: 'B' });
    expect(validateSection({ type: 'text', body: 'B', children: [1], extra: 'x' }))
      .toEqual({ type: 'text', title: '', body: 'B' });
  });

  it('timeline：loop 非空保留、空缺省略', () => {
    expect(validateSection({
      type: 'timeline', title: 'TL', items: [{ time: 't1', label: 'l1' }], loop: '回到起点',
    })).toEqual({ type: 'timeline', title: 'TL', items: [{ time: 't1', label: 'l1' }], loop: '回到起点' });
    expect(validateSection({
      type: 'timeline', title: 'TL', items: [{ time: 't1', label: 'l1' }], loop: '  ',
    })).toEqual({ type: 'timeline', title: 'TL', items: [{ time: 't1', label: 'l1' }] });
  });

  it('ensureSectionIds：缺 id 补发，已有 id 不动，入参对象不被改写', () => {
    const src: ReturnType<typeof sanitizeSections> = [
      { type: 'text', title: '', body: 'a' },
      { type: 'quote', id: 'keep-me', title: '', body: 'q' },
    ];
    const out = ensureSectionIds(src);
    expect(out[0].id).toBeTruthy();
    expect(out[1].id).toBe('keep-me');
    expect(src[0].id).toBeUndefined(); // 不改入参
  });

  it('serializeNodeDetail：落库前每块积木都有 id；null/undefined → null', () => {
    const detail: NodeDetail = {
      role: 'point', summary: 's',
      sections: [{ type: 'text', title: '', body: 'a' }, { type: 'list', title: '', items: ['x'] }],
    };
    const parsed = JSON.parse(serializeNodeDetail(detail)!);
    expect(parsed.sections).toHaveLength(2);
    for (const s of parsed.sections) expect(typeof s.id).toBe('string');
    expect(detail.sections[0].id).toBeUndefined(); // 序列化不污染入参
    expect(serializeNodeDetail(null)).toBeNull();
    expect(serializeNodeDetail(undefined)).toBeNull();
  });

  it('存取闭环：serializeNodeDetail 写出的 JSON 经 parseNodeDetail 读回,id/loop 均存活', () => {
    const detail: NodeDetail = {
      role: 'concept', summary: 'S',
      sections: [{ type: 'timeline', title: 'TL', items: [{ time: 't', label: 'l' }], loop: '循环' }],
    };
    const back = parseNodeDetail(serializeNodeDetail(detail));
    expect(back?.sections[0]).toMatchObject({ type: 'timeline', loop: '循环' });
    expect((back?.sections[0] as { id?: string }).id).toBeTruthy();
  });
});
