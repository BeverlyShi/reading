/**
 * structSpikeMetrics.checkround.test.ts — BEV-319 spike checkRound 函数的单测
 */

import { describe, it, expect } from 'vitest';
import { checkRound } from '../structSpikeMetrics';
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

const validParaTexts = [
  '这是一个测试引用。它出现在段落中。',
  '第二段的内容。',
];

// ──────────────────────────────────────────────────────────────────
// checkRound 测试
// ──────────────────────────────────────────────────────────────────

describe('checkRound', () => {
  it('应通过逐字验证', () => {
    const metrics = checkRound(validState, validParaTexts, new Set(), 0);
    expect(metrics.verbatimTotal).toBe(1);
    expect(metrics.verbatimPass).toBe(1);
  });

  it('应检测逐字校验失败', () => {
    const badState: SpikeState = {
      ...validState,
      new_evidence: [
        {
          id: 'E1',
          source_para: 1,
          quote: '这是完全不同的文本',
          supports: ['Q1'],
        },
      ],
    };
    const metrics = checkRound(badState, validParaTexts, new Set(), 0);
    expect(metrics.verbatimPass).toBe(0);
  });

  it('应检测越界 source_para', () => {
    const badState: SpikeState = {
      ...validState,
      new_evidence: [
        {
          id: 'E1',
          source_para: 999,
          quote: '某引用',
          supports: ['Q1'],
        },
      ],
    };
    const metrics = checkRound(badState, validParaTexts, new Set(), 0);
    // 越界时不计 pass
    expect(metrics.verbatimPass).toBe(0);
  });

  it('应检测重复编号', () => {
    const badState: SpikeState = {
      ...validState,
      new_evidence: [
        { id: 'E1', source_para: 1, quote: '引用1', supports: ['Q1'] },
        { id: 'E1', source_para: 2, quote: '引用2', supports: ['Q2'] },
      ],
    };
    const metrics = checkRound(badState, validParaTexts, new Set(), 0);
    expect(metrics.dupIds).toContain('E1');
  });

  it('应检测非单调编号', () => {
    const badState: SpikeState = {
      ...validState,
      new_evidence: [
        { id: 'E2', source_para: 1, quote: '引用', supports: ['Q1'] },
      ],
    };
    const seenIds = new Set(['E1']);
    const metrics = checkRound(badState, validParaTexts, seenIds, 3);
    // E2 <= 3 而 maxSeenIdNum=3，不是递增
    expect(metrics.nonMonotonic).toBe(true);
  });

  it('应检测前轮重复编号', () => {
    const seenIds = new Set(['E1']);
    const metrics = checkRound(validState, validParaTexts, seenIds, 1);
    expect(metrics.dupIds).toContain('E1');
  });

  it('应检测非法 status 值', () => {
    const badState: SpikeState = {
      ...validState,
      questions: [
        {
          id: 'Q1',
          text: 'test',
          status: '非法状态' as any,
          evidence: [],
        },
      ],
    };
    const metrics = checkRound(badState, validParaTexts, new Set(), 0);
    expect(metrics.statusIllegal.length).toBeGreaterThan(0);
  });

  it('应检测已支撑但无证据', () => {
    const badState: SpikeState = {
      ...validState,
      questions: [
        {
          id: 'Q1',
          text: 'test',
          status: '已支撑',
          evidence: [],
        },
      ],
    };
    const metrics = checkRound(badState, validParaTexts, new Set(), 0);
    expect(metrics.supportedWithoutEvidence).toContain('Q1');
  });

  it('应检测悬空引用', () => {
    const badState: SpikeState = {
      ...validState,
      questions: [
        {
          id: 'Q1',
          text: 'test',
          status: '已支撑',
          evidence: ['E99'],
        },
      ],
      new_evidence: [
        { id: 'E1', source_para: 1, quote: '引用', supports: ['Q2'] },
      ],
    };
    const metrics = checkRound(badState, validParaTexts, new Set(), 0);
    expect(metrics.danglingRefs).toContain('E99');
  });

  it('应累计前轮 seenIds', () => {
    const seenIds = new Set(['E1']);
    const newState: SpikeState = {
      ...validState,
      new_evidence: [],
      questions: [
        {
          id: 'Q1',
          text: 'test',
          status: '已支撑',
          evidence: ['E1'],
        },
      ],
    };
    const metrics = checkRound(newState, validParaTexts, seenIds, 1);
    // E1 在 seenIds 中，不应报错
    expect(metrics.danglingRefs).not.toContain('E1');
  });

  it('应规范化并验证引用（空白折叠）', () => {
    const state: SpikeState = {
      ...validState,
      new_evidence: [
        {
          id: 'E1',
          source_para: 1,
          // 引用带有多余空白
          quote: '这是一个  \n  测试\t引用',
          supports: ['Q1'],
        },
      ],
    };
    const metrics = checkRound(state, validParaTexts, new Set(), 0);
    expect(metrics.verbatimPass).toBe(1);
  });

  it('应规范化标点（中文引号与冒号）', () => {
    const state: SpikeState = {
      ...validState,
      new_evidence: [
        {
          id: 'E1',
          source_para: 1,
          // 用中文引号和冒号
          quote: '这是一个"测试"引用：内容',
          supports: ['Q1'],
        },
      ],
    };
    // 段落文本用直引号和中文冒号
    const para = '这是一个"测试"引用：内容。';
    const metrics = checkRound(state, [para], new Set(), 0);
    expect(metrics.verbatimPass).toBe(1);
  });
});
