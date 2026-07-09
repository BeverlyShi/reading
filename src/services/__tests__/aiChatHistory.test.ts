/**
 * aiChatHistory.test.ts — 引用标记处理（BEV-324 S6-② 历史清洗退役后仅保留渲染/解析用函数）
 *
 * 覆盖范围：
 *   1. stripCitationMarkers  — 剥引用标记：标准两形态 + 跨书宽松兜底 + 计数
 *      （保留原因：renderAnswer 等渲染流程仍需剥标记）
 */

import { describe, it, expect } from 'vitest';
import { stripCitationMarkers } from '@/services/aiChatHistory';

// ── stripCitationMarkers ────────────────────────────────────────────────────

describe('stripCitationMarkers', () => {
  it('无标记文本原样返回，计数 0', () => {
    const r = stripCitationMarkers('一段没有引用的普通回答。');
    expect(r.text).toBe('一段没有引用的普通回答。');
    expect(r.count).toBe(0);
  });

  it('剥掉裸编号 [段落 N]', () => {
    const r = stripCitationMarkers('IPO 首日上涨 19%。[段落 2]之后继续讲。');
    expect(r.text).toBe('IPO 首日上涨 19%。之后继续讲。');
    expect(r.count).toBe(1);
  });

  it('剥掉带逐字片段形态（中文冒号引号）', () => {
    const r = stripCitationMarkers('结论如此。[段落 1：“逐字原文片段”]');
    expect(r.text).toBe('结论如此。');
    expect(r.count).toBe(1);
  });

  it('剥掉带逐字片段形态（英文冒号引号）', () => {
    const r = stripCitationMarkers('So it is.[段落  3: "verbatim quote"]');
    expect(r.text).toBe('So it is.');
    expect(r.count).toBe(1);
  });

  it('宽松兜底剥掉跨书形态 [段落 N · 《书名》]', () => {
    const r = stripCitationMarkers('能力圈的定义。[段落 4 · 《巴菲特之道》]');
    expect(r.text).toBe('能力圈的定义。');
    expect(r.count).toBe(1);
  });

  it('连续多个标记全部剥掉并逐个计数', () => {
    const r = stripCitationMarkers('要点。[段落 1：“甲”][段落 3：“乙”][段落 5]');
    expect(r.text).toBe('要点。');
    expect(r.count).toBe(3);
  });

  it('剥除后残留的连续空格被归并（不动换行）', () => {
    const r = stripCitationMarkers('前半 [段落 1] 后半\n下一行');
    expect(r.text).toBe('前半 后半\n下一行');
  });
});
