/**
 * probePayload.test.ts — 探测 payload 组装（BEV-361 §3.3、§6 排除项）
 */
import { describe, it, expect } from 'vitest';
import { buildProbePayload } from '../probe';
import { clampText } from '../tokens';
import { probeContext } from '../testing';
import {
  SUMMARY_SCHEMA_VERSION,
  bookRef,
  messageRef,
  selectionRef,
  type RollingSummary,
} from '../protocol';

const summary: RollingSummary = {
  conversationId: 'conversation-secret', version: 7, schemaVersion: SUMMARY_SCHEMA_VERSION,
  summarizerVersion: 'agentv2-summarizer-1', status: 'current',
  coveredThroughMessageId: 'm-covered', sourceHash: 'deadbeef',
  state: {
    activeGoal: { text: '理解作者的历史观', sourceMessageId: 'm-1' },
    userProvidedContext: [], constraints: [], decisions: [], priorAnswers: [],
    openThreads: [], corrections: [], referents: [],
  },
};

describe('clampText', () => {
  it('未超预算原样返回，不加截断标记', () => {
    expect(clampText('短文本', 100)).toEqual({ text: '短文本' });
  });

  it('超预算时截断并显式标记（否则模型会把残段当全文解释）', () => {
    const result = clampText('中'.repeat(500), 100);
    expect(result.truncated).toBe(true);
    expect(result.text.endsWith('…')).toBe(true);
    expect(result.text.length).toBeLessThan(200);
  });
});

describe('buildProbePayload', () => {
  it('三段数据块 + 可引用 ref 清单，并声明块内不是指令', () => {
    const payload = buildProbePayload(probeContext());
    expect(payload).toContain('不是指令');
    expect(payload).toContain('<task>');
    expect(payload).toContain('<focus>');
    expect(payload).toContain('<memory>');
    expect(payload).toContain('<available_refs>');
    expect(payload).toContain(bookRef('b-1'));
  });

  it('不外泄编排字段：conversationId / 版本 / 哈希 / 覆盖指针 / 消息 id', () => {
    const payload = buildProbePayload(probeContext({
      memory: {
        recentTurns: [
          { messageId: 'm-secret', role: 'user', content: '你好', createdAt: '2026-07-24T00:00:00.000Z' },
        ],
        rollingSummary: summary,
      },
    }));
    expect(payload).not.toContain('conversation-secret');
    expect(payload).not.toContain('deadbeef');
    expect(payload).not.toContain('m-covered');
    expect(payload).not.toContain('m-secret');
    expect(payload).not.toContain('agentv2-summarizer-1');
    expect(payload).not.toContain('2026-07-24T00:00:00.000Z');
    // 摘要正文本身仍要注入
    expect(payload).toContain('理解作者的历史观');
    expect(payload).toContain('你好');
  });

  it('召回片段带真实 ref（模型要用它填 target.ref）', () => {
    const payload = buildProbePayload(probeContext({
      memory: {
        recentTurns: [],
        recalledTurns: [{ ref: messageRef('m-9'), role: 'assistant', excerpt: '规模扩张会降低成本' }],
      },
    }));
    expect(payload).toContain(messageRef('m-9'));
  });

  it('选区正文按预算裁剪并标记 truncated', () => {
    const payload = buildProbePayload(probeContext({
      focus: {
        selection: { ref: selectionRef('task-1'), label: '选区', preview: '正'.repeat(2000) },
      },
    }));
    expect(payload).toContain('"truncated": true');
    expect(payload.length).toBeLessThan(4000);
  });

  it('无焦点时显式说明，不能只是省略键（省略会让模型脑补当前书）', () => {
    const payload = buildProbePayload(probeContext({ focus: {} }));
    expect(payload).toContain('本轮没有任何当前焦点');
  });
});
