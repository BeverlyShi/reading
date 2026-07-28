/**
 * reviewServiceV2.test.ts — Reviewer v2 单测（BEV-368 重设计验收）
 *
 * 覆盖：R2 输出瘦身（maxTokens=4000、空数组=通过）、R3 封闭复审（priorViolations 携带
 * 原清单、不得新增检查项、resolved 全真放行）、R4 截断重试一次 + 二次仍失败降级
 * （不再 task_failed，返回结构合法的 `{ checks: [], degraded: true }`）。
 */
import { describe, expect, it, vi } from 'vitest';
import { chatComplete } from '../../../llm/llmClient';
import { createReviewServiceV2 } from '../reviewServiceV2';
import { AGENT_V2_SCHEMA_VERSION } from '../../protocol';
import type { ChatResult } from '../../../llm/types';
import type { ReviewV2Input } from '../reviewPayloadV2';

vi.mock('../../../llm/llmClient', () => ({ chatComplete: vi.fn() }));

function chatResult(content: string, finishReason = 'stop'): ChatResult {
  return { content, finishReason };
}

const CONTRACT: ReviewV2Input['contract'] = {
  resolvedQuestion: '作者为什么反对经验主义？',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
};

function baseInput(overrides: Partial<ReviewV2Input> = {}): ReviewV2Input {
  return {
    contract: CONTRACT,
    answerDraft: '这是回答 [[cite:src_1]]。',
    coverage: 'complete',
    citations: [{ alias: 'src_1', sourceType: 'book', quote: '证据原文', sourceFacts: { bookTitle: '活着' } }],
    ...overrides,
  };
}

describe('createReviewServiceV2 — 默认装配（R2）', () => {
  it('maxTokens=4000：2000 曾在正常审查场景下被输出顶爆导致截断，提到与研究环一致的余量', async () => {
    vi.mocked(chatComplete).mockResolvedValue(chatResult('{"checks":[]}'));
    await createReviewServiceV2().review(baseInput(), new AbortController().signal);
    expect(chatComplete).toHaveBeenCalledWith(
      'answerReviewer',
      expect.any(Array),
      expect.objectContaining({ maxTokens: 4000 }),
    );
  });
});

describe('createReviewServiceV2 — R2 输出瘦身', () => {
  it('空 checks 数组 → 无 violation，视为通过', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('{"checks":[]}'));
    const result = await createReviewServiceV2({ complete }).review(baseInput(), new AbortController().signal);
    expect(result.checks).toEqual([]);
    expect(result.degraded).toBeUndefined();
  });

  it('只采纳合法五类码中的 violation 条目', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      checks: [{ code: 'fabricated_fact', severity: 'material', analysis: '证据里查不到这个数字' }],
    })));
    const result = await createReviewServiceV2({ complete }).review(baseInput(), new AbortController().signal);
    expect(result.checks).toEqual([{ code: 'fabricated_fact', severity: 'material', analysis: '证据里查不到这个数字' }]);
  });
});

describe('createReviewServiceV2 — R4 截断重试与降级', () => {
  it('finishReason=length → 重试一次，重试成功即正常返回', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(chatResult('{"checks": [ { "code": "fabricated', 'length'))
      .mockResolvedValueOnce(chatResult('{"checks":[]}'));
    const result = await createReviewServiceV2({ complete }).review(baseInput(), new AbortController().signal);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(result.checks).toEqual([]);
    expect(result.degraded).toBeUndefined();
    const retryMessages = complete.mock.calls[1][0] as Array<{ content: string | null }>;
    expect(retryMessages.some(m => typeof m.content === 'string' && m.content.includes('截断'))).toBe(true);
  });

  it('二次仍截断（本次事故截断 JSON 片段 fixture）→ 降级为 degraded:true，不抛错', async () => {
    // 事故复现：finishReason='length'，正文在半句话中被截断，JSON 未闭合
    const truncated = '{"checks":[{"code":"citation_mismatch","severity":"material","analysis":"引用片段未提及答案中的这个数';
    const complete = vi.fn().mockResolvedValue(chatResult(truncated, 'length'));
    const result = await createReviewServiceV2({ complete }).review(baseInput(), new AbortController().signal);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [], degraded: true });
  });

  it('JSON 解析失败两次 → 降级为 degraded:true，不再向上抛错（不可再触发 task_failed）', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('这不是合法 JSON'));
    const result = await createReviewServiceV2({ complete }).review(baseInput(), new AbortController().signal);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(result.degraded).toBe(true);
    expect(result.checks).toEqual([]);
  });
});

describe('createReviewServiceV2 — R3 封闭复审', () => {
  it('复审 prompt 携带原清单，且声明不得新增检查项', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('{"checks":[]}'));
    const input = baseInput({
      priorViolations: [{ code: 'citation_mismatch', analysis: '原问题说明', claimExcerpt: '原句片段' }],
    });
    await createReviewServiceV2({ complete }).review(input, new AbortController().signal);
    const messages = complete.mock.calls[0][0] as Array<{ content: string | null }>;
    const userMessage = messages.find(m => typeof m.content === 'string' && m.content.includes('priorViolations'));
    expect(userMessage?.content).toContain('不得提出清单之外的新检查项');
    expect(userMessage?.content).toContain('原问题说明');
  });

  it('全部 resolved（模型输出空数组）→ 通过', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('{"checks":[]}'));
    const input = baseInput({ priorViolations: [{ code: 'citation_mismatch', analysis: '原问题' }] });
    const result = await createReviewServiceV2({ complete }).review(input, new AbortController().signal);
    expect(result.checks).toEqual([]);
  });

  it('存在未 resolved 项 → checks 非空（调用方据此走 fallback，而非放行）', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      checks: [{ code: 'citation_mismatch', severity: 'material', analysis: '仍未修复' }],
    })));
    const input = baseInput({ priorViolations: [{ code: 'citation_mismatch', analysis: '原问题' }] });
    const result = await createReviewServiceV2({ complete }).review(input, new AbortController().signal);
    expect(result.checks).toHaveLength(1);
  });

  it('模型吐出清单之外的新检查项 → 解析层丢弃，不得新增检查项落地生效', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      checks: [
        { code: 'citation_mismatch', severity: 'material', analysis: '仍未修复' },
        { code: 'number_unit_error', severity: 'material', analysis: '新挑的问题' },
      ],
    })));
    const input = baseInput({ priorViolations: [{ code: 'citation_mismatch', analysis: '原问题' }] });
    const result = await createReviewServiceV2({ complete }).review(input, new AbortController().signal);
    expect(result.checks.map(c => c.code)).toEqual(['citation_mismatch']);
  });
});
