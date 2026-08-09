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
    submissionOrigin: 'researcher',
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
    expect(payload).not.toContain('系统代为提交');
  });

  it('证据边界收口修复：submissionOrigin=system_fallback 不再追加 partial 强制说明', () => {
    const payload = buildComposePayloadV2(input({ submissionOrigin: 'system_fallback' }));
    expect(payload).not.toContain('系统代为提交');
    expect(payload).not.toContain('必须取');
    // researcher/system_fallback 两种来源的 payload 应完全一致——submissionOrigin 不再
    // 参与 payload 拼装。
    expect(payload).toBe(buildComposePayloadV2(input({ submissionOrigin: 'researcher' })));
  });

  it('evidenceGoal=coverage 时附概览回答形态指引；缺省/relevance 不附加', () => {
    const coveragePayload = buildComposePayloadV2(input({
      contract: { ...input().contract, evidenceGoal: 'coverage' },
    }));
    expect(coveragePayload).toContain('大板块');
    expect(coveragePayload).toContain('综合概括');

    const relevancePayload = buildComposePayloadV2(input({
      contract: { ...input().contract, evidenceGoal: 'relevance' },
    }));
    expect(relevancePayload).not.toContain('大板块');

    const noGoalPayload = buildComposePayloadV2(input());
    expect(noGoalPayload).not.toContain('大板块');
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

  it('证据边界收口修复：submissionOrigin=system_fallback 时也允许输出 coverage=complete（不再被来源拒绝）', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        coverage: 'complete',
        citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
      })),
    });
    const result = await service.compose(input({ submissionOrigin: 'system_fallback' }), new AbortController().signal);
    expect(result.coverage).toBe('complete');
    expect(result.limitations).toBeUndefined();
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

  // ── BEV-378 P0：逐字引文依据 ────────────────────────────────────────────
  it('citationQuotes 被解析并透传', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        coverage: 'complete',
        citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
      })),
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(result.citationQuotes).toEqual([{ alias: 'src_1', quote: '引文原文一' }]);
  });

  it('citationQuotes 缺省不算格式错误，不触发重试（缺失由作答闸门判 quote_missing）', async () => {
    let calls = 0;
    const service = createComposeServiceV2({
      complete: async () => {
        calls += 1;
        return chatResult(JSON.stringify({ answerDraft: '终稿 [[cite:src_1]]', coverage: 'complete' }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toBe(1);
    expect(result.citationQuotes).toBeUndefined();
  });

  it('citationQuotes 形状非法（条目缺 quote）→ 走格式重试', async () => {
    let calls = 0;
    const service = createComposeServiceV2({
      complete: async () => {
        calls += 1;
        if (calls === 1) {
          return chatResult(JSON.stringify({
            answerDraft: '终稿 [[cite:src_1]]',
            coverage: 'complete',
            citationQuotes: [{ alias: 'src_1' }],
          }));
        }
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          coverage: 'complete',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toBe(2);
    expect(result.citationQuotes).toHaveLength(1);
  });

  it('系统提示词把「逐字复制」「保持原文语种」写成硬约束——这两条是验真能通过的前提', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async (messages) => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          coverage: 'complete',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('citationQuotes');
    expect(systemPrompt).toContain('逐字复制');
    expect(systemPrompt).toContain('原文语种');
    expect(systemPrompt).toContain('一字不差');
  });

  it('系统提示词禁止把分别真实的材料拼成无支持结论，也禁止用缺席证据生成缺失内容', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '限定范围内的回答 [[cite:src_1]]',
          coverage: 'partial',
          limitations: ['材料未覆盖目标内容'],
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('组合结论自动成立');
    expect(systemPrompt).toContain('不得自行补出它们之间的关系');
    expect(systemPrompt).toContain('未提供/未提及/未发现');
    expect(systemPrompt).toContain('不得据此生成、猜测或还原缺失的列表/内容');
    expect(systemPrompt).toContain('局部未发现扩大成全局不存在');
  });
});
