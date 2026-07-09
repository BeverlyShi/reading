/**
 * structSpikeMetrics.parse.test.ts — BEV-319 spike 指标计算的解析单测
 */

import { describe, it, expect } from 'vitest';
import {
  parseStateText,
  parseStateToolArgs,
  checkSchema,
} from '../structSpikeMetrics';
import type { SpikeState } from '../structSpikeProtocol';

// ──────────────────────────────────────────────────────────────────
// 测试数据
// ──────────────────────────────────────────────────────────────────

const validState: SpikeState = {
  thought: {
    reconcile: '初始观点确立',
    gap: '仍需验证核心论据',
    action: '对主要论点进行深入检索',
  },
  questions: [
    {
      id: 'Q1',
      text: '作者的核心问题是什么？',
      status: '部分支撑',
      evidence: ['E1'],
    },
    {
      id: 'Q2',
      text: '提供了什么证据？',
      status: '待检索',
      evidence: [],
    },
  ],
  new_evidence: [
    {
      id: 'E1',
      source_para: 1,
      quote: '这是一个测试引用',
      supports: ['Q1'],
    },
  ],
  done: false,
};

// ──────────────────────────────────────────────────────────────────
// parseStateText 测试
// ──────────────────────────────────────────────────────────────────

describe('parseStateText', () => {
  it('应正确解析有效的 JSON 围栏块', () => {
    const text = `这是说明文字。

\`\`\`json
${JSON.stringify(validState)}
\`\`\`

继续说明。`;
    const result = parseStateText(text);
    expect(result).toBeTruthy();
    expect(result?.questions.length).toBe(2);
    expect(result?.new_evidence[0].id).toBe('E1');
  });

  it('应处理无围栏的 JSON', () => {
    const text = JSON.stringify(validState);
    const result = parseStateText(text);
    expect(result).toBeTruthy();
  });

  it('应处理坏 JSON', () => {
    const text = '{ broken json';
    const result = parseStateText(text);
    expect(result).toBeNull();
  });

  it('应处理空字符串', () => {
    const result = parseStateText('');
    expect(result).toBeNull();
  });

  it('应处理围栏内有说明文字的情况', () => {
    const text = `\`\`\`json
这是错误的JSON说明 { broken
${JSON.stringify(validState)}
\`\`\``;
    // 这会失败因为说明文字破坏了 JSON 结构
    const result = parseStateText(text);
    expect(result).toBeNull();
  });
});

// ──────────────────────────────────────────────────────────────────
// parseStateToolArgs 测试
// ──────────────────────────────────────────────────────────────────

describe('parseStateToolArgs', () => {
  it('应直接解析 JSON 字符串', () => {
    const json = JSON.stringify(validState);
    const result = parseStateToolArgs(json);
    expect(result).toBeTruthy();
    expect(result?.done).toBe(false);
  });

  it('应回退 parseJsonLoose 处理有围栏的 JSON', () => {
    const json = `\`\`\`json
${JSON.stringify(validState)}
\`\`\``;
    const result = parseStateToolArgs(json);
    expect(result).toBeTruthy();
  });

  it('应处理空字符串', () => {
    const result = parseStateToolArgs('');
    expect(result).toBeNull();
  });

  it('应处理坏 JSON', () => {
    const result = parseStateToolArgs('{ bad }');
    expect(result).toBeNull();
  });
});

// ──────────────────────────────────────────────────────────────────
// checkSchema 测试
// ──────────────────────────────────────────────────────────────────

describe('checkSchema', () => {
  it('应校验有效的状态', () => {
    expect(checkSchema(validState)).toBe(true);
  });

  it('应拒绝非对象', () => {
    expect(checkSchema(null)).toBe(false);
    expect(checkSchema('string')).toBe(false);
    expect(checkSchema(123)).toBe(false);
  });

  it('应校验 thought 字段', () => {
    const bad = { ...validState, thought: { reconcile: 'ok' } };
    expect(checkSchema(bad)).toBe(false);
  });

  it('应校验 questions 数组', () => {
    const bad = { ...validState, questions: 'not array' };
    expect(checkSchema(bad)).toBe(false);
  });

  it('应校验 status 枚举', () => {
    const bad = {
      ...validState,
      questions: [{ id: 'Q1', text: 'test', status: '无效状态', evidence: [] }],
    };
    expect(checkSchema(bad)).toBe(false);
  });

  it('应校验 done 是布尔值', () => {
    const bad = { ...validState, done: 'true' };
    expect(checkSchema(bad)).toBe(false);
  });

  it('应校验 evidence 是数组', () => {
    const bad = {
      ...validState,
      questions: [{ id: 'Q1', text: 'test', status: '待检索', evidence: 'E1' }],
    };
    expect(checkSchema(bad)).toBe(false);
  });

  it('应校验 new_evidence 数组项', () => {
    const bad = {
      ...validState,
      new_evidence: [{ id: 'E1', source_para: 'not number' }],
    };
    expect(checkSchema(bad)).toBe(false);
  });
});
