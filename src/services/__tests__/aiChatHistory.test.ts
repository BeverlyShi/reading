/**
 * aiChatHistory.test.ts — 历史清洗（历史污染 · 第 0 步落地①）
 *
 * 覆盖范围：
 *   1. stripCitationMarkers  — 剥引用标记：标准两形态 + 跨书宽松兜底 + 计数
 *   2. truncateLongAnswer    — 超长旧回答截断
 *   3. sanitizeHistoryForLlm — user 原样 / assistant 先剥后截 / 统计聚合
 */

import { describe, it, expect } from 'vitest';
import {
  stripCitationMarkers,
  truncateLongAnswer,
  sanitizeHistoryForLlm,
  HISTORY_ASSISTANT_MAX_CHARS,
} from '@/services/aiChatHistory';
import type { AIChatMessage } from '@/services/aiChatService';

function msg(role: 'user' | 'assistant', content: string): AIChatMessage {
  return { id: `${role}-${content.length}`, role, content, createdAt: 0 };
}

// ── 1. stripCitationMarkers ─────────────────────────────────────────────────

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

// ── 2. truncateLongAnswer ───────────────────────────────────────────────────

describe('truncateLongAnswer', () => {
  it('不超上限的文本原样返回', () => {
    const r = truncateLongAnswer('短回答。');
    expect(r.text).toBe('短回答。');
    expect(r.truncated).toBe(false);
  });

  it('超上限截断到上限字数并附截断标记', () => {
    const long = '字'.repeat(HISTORY_ASSISTANT_MAX_CHARS + 500);
    const r = truncateLongAnswer(long);
    expect(r.truncated).toBe(true);
    expect(r.text.startsWith('字'.repeat(HISTORY_ASSISTANT_MAX_CHARS))).toBe(true);
    expect(r.text).toContain('已省略');
    expect(r.text.length).toBeLessThan(long.length);
  });
});

// ── 3. sanitizeHistoryForLlm ────────────────────────────────────────────────

describe('sanitizeHistoryForLlm', () => {
  it('user 消息原样保留（即便包含形似标记的文本）', () => {
    const { messages, stats } = sanitizeHistoryForLlm([msg('user', '帮我解释 [段落 2] 是什么意思？')]);
    expect(messages).toEqual([{ role: 'user', content: '帮我解释 [段落 2] 是什么意思？' }]);
    expect(stats).toEqual({ strippedMarkers: 0, truncatedMessages: 0 });
  });

  it('assistant 消息剥引用 + 截长，统计跨条聚合', () => {
    const longBody = '论'.repeat(HISTORY_ASSISTANT_MAX_CHARS + 100);
    const { messages, stats } = sanitizeHistoryForLlm([
      msg('user', '问题一'),
      msg('assistant', `答案甲。[段落 1：“片段”]`),
      msg('user', '问题二'),
      msg('assistant', `${longBody}[段落 2]`),
    ]);
    expect(messages[0].content).toBe('问题一');
    expect(messages[1].content).toBe('答案甲。');
    expect(messages[3].content).toContain('已省略');
    expect(stats.strippedMarkers).toBe(2);
    expect(stats.truncatedMessages).toBe(1);
  });

  it('先剥后截：剥完引用后不超上限则不截断', () => {
    // 正文 280 字 + 一个 60 字引用标记 → 原始超 300，但剥完只剩 280
    const body = '实'.repeat(280);
    const marker = `[段落 7：“${'摘'.repeat(50)}”]`;
    const { messages, stats } = sanitizeHistoryForLlm([msg('assistant', body + marker)]);
    expect(messages[0].content).toBe(body);
    expect(stats.strippedMarkers).toBe(1);
    expect(stats.truncatedMessages).toBe(0);
  });

  it('空历史返回空数组与零统计', () => {
    const { messages, stats } = sanitizeHistoryForLlm([]);
    expect(messages).toEqual([]);
    expect(stats).toEqual({ strippedMarkers: 0, truncatedMessages: 0 });
  });
});
