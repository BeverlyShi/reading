import { describe, expect, it } from 'vitest';
import {
  buildComposePayloadV2,
  COMPOSE_EVIDENCE_QUOTE_MAX_CHARS,
  createComposeServiceV2,
  type ComposeV2Input,
} from '../composeServiceV2';
import type { ChatResult } from '../../../llm/types';

function chatResult(content: string): ChatResult {
  return { content, finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
}

function input(overrides: Partial<ComposeV2Input> = {}): ComposeV2Input {
  return {
    contract: {
      resolvedQuestion: '比较两本书的观点',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [{ type: 'structure', value: '至少比较需求触发、锁定机制两个维度' }],
    },
    notes: { answerDraft: '笔记正文 [[cite:src_1]]', coverage: 'partial', limitations: ['缺 X'] },
    evidence: [
      { alias: 'src_1', sourceType: 'book', summary: '书A · 章1', quote: '引文原文一' },
      { alias: 'src_2', sourceType: 'web', summary: 'example.com', quote: 'quote two' },
    ],
    forcedClosure: false,
    ...overrides,
  };
}

describe('buildComposePayloadV2', () => {
  it('payload 含任务边界(带 answerRequirements)、笔记、证据引文', () => {
    const payload = buildComposePayloadV2(input());
    expect(payload).toContain('至少比较需求触发、锁定机制两个维度');
    expect(payload).toContain('笔记正文');
    expect(payload).toContain('引文原文一');
    expect(payload).toContain('src_2');
    expect(payload).not.toContain('强制收口');
  });

  it('forcedClosure 时追加 partial 强制说明', () => {
    const payload = buildComposePayloadV2(input({ forcedClosure: true }));
    expect(payload).toContain('强制收口');
    expect(payload).toContain('"partial"');
  });

  it('超长引文按上限截断', () => {
    const long = 'x'.repeat(COMPOSE_EVIDENCE_QUOTE_MAX_CHARS + 500);
    const payload = buildComposePayloadV2(input({
      evidence: [{ alias: 'src_1', sourceType: 'book', summary: 's', quote: long }],
    }));
    expect(payload).not.toContain('x'.repeat(COMPOSE_EVIDENCE_QUOTE_MAX_CHARS + 1));
    expect(payload).toContain('x'.repeat(COMPOSE_EVIDENCE_QUOTE_MAX_CHARS));
  });
});

describe('createComposeServiceV2', () => {
  it('合法输出解析为 AnswerRepairOutput 形状', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        coverage: 'partial',
        limitations: ['缺 X'],
      })),
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
    expect(result.coverage).toBe('partial');
    expect(result.limitations).toEqual(['缺 X']);
  });

  it('partial 无 limitations → 首次失败后带错误信息重试一次', async () => {
    const calls: number[] = [];
    const service = createComposeServiceV2({
      complete: async (messages) => {
        calls.push(messages.length);
        if (calls.length === 1) {
          return chatResult(JSON.stringify({ answerDraft: 'a [[cite:src_1]]', coverage: 'partial' }));
        }
        return chatResult(JSON.stringify({ answerDraft: 'a [[cite:src_1]]', coverage: 'partial', limitations: ['y'] }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBeGreaterThan(calls[0]); // 重试带上了错误反馈消息
    expect(result.limitations).toEqual(['y']);
  });

  it('两次都非法 → 抛 ProtocolValidationError', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult('不是 JSON'),
    });
    await expect(service.compose(input(), new AbortController().signal)).rejects.toThrow();
  });
});
