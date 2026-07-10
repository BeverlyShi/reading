/**
 * aiChatHistory.test.ts — 引用标记正则（单一事实源）形态测试
 *
 * BEV-324 S6-② 历史清洗退役、BEV-326 S8 清账（stripCitationMarkers 无生产调用方已删）后，
 * 本模块仅剩两个正则：
 *   citationMarkerRegExp（[段落 N] 体系，历史消息渲染兼容）
 *   evidenceMarkerRegExp（[E n] 体系）
 */

import { describe, it, expect } from 'vitest';
import { citationMarkerRegExp, evidenceMarkerRegExp } from '@/services/aiChatHistory';

describe('citationMarkerRegExp', () => {
  it('匹配 [段落 N] 与 [段落 N："片段"] 两形态并捕获编号/片段', () => {
    const re = citationMarkerRegExp();
    const text = '结论一。[段落 2]结论二。[段落 3："逐字片段"]';
    const hits = [...text.matchAll(re)];
    expect(hits).toHaveLength(2);
    expect(hits[0][1]).toBe('2');
    expect(hits[1][1]).toBe('3');
    expect(hits[1][2]).toBe('逐字片段');
  });

  it('直引号形态同样匹配', () => {
    const re = citationMarkerRegExp();
    const hits = [...'[段落 1:"quoted"]'.matchAll(re)];
    expect(hits).toHaveLength(1);
    expect(hits[0][2]).toBe('quoted');
  });
});

describe('evidenceMarkerRegExp', () => {
  it('匹配 [E3] 与含内部空白的 [E 3] 变体并捕获编号', () => {
    const re = evidenceMarkerRegExp();
    const hits = [...'观点甲 [E3]，观点乙 [E 12]。'.matchAll(re)];
    expect(hits).toHaveLength(2);
    expect(hits[0][1]).toBe('3');
    expect(hits[1][1]).toBe('12');
  });

  it('不误匹配非 E 形态', () => {
    const re = evidenceMarkerRegExp();
    expect([...'[段落 3] [EX] [e3]'.matchAll(re)]).toHaveLength(0);
  });
});
