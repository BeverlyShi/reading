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
import { blockingChecksV2 } from '../issueSeverity';
import { AGENT_V2_SCHEMA_VERSION, assertSemanticReviewResult } from '../../protocol';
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

  it('只采纳合法七类码中的 violation 条目', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
      checks: [{ code: 'fabricated_fact', severity: 'material', analysis: '证据里查不到这个数字' }],
    })));
    const result = await createReviewServiceV2({ complete }).review(baseInput(), new AbortController().signal);
    expect(result.checks).toEqual([{ code: 'fabricated_fact', severity: 'material', analysis: '证据里查不到这个数字' }]);
  });

  it.each(['unsupported_synthesis', 'absence_handling'] as const)(
    '%s 即使模型误标 minor，也确定性归一为 material blocking',
    async code => {
      const complete = vi.fn().mockResolvedValue(chatResult(JSON.stringify({
        checks: [{ code, severity: 'minor', analysis: '命中语义边界' }],
      })));
      const result = await createReviewServiceV2({ complete })
        .review(baseInput(), new AbortController().signal);
      expect(result.checks).toEqual([{ code, severity: 'material', analysis: '命中语义边界' }]);
      expect(blockingChecksV2(result.checks)).toHaveLength(1);
      expect(() => assertSemanticReviewResult(result)).not.toThrow();
    },
  );

  it.each(['unsupported_synthesis', 'absence_handling'] as const)(
    '协议校验拒绝被标为 minor 的 %s，避免持久化结果绕过 blocking',
    code => {
      expect(() => assertSemanticReviewResult({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        checks: [{ code, severity: 'minor', analysis: '错误严重度' }],
      })).toThrow(`${code} must be material`);
    },
  );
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

  it('JSON 解析失败 → 不重跑完整审查，改一次轻量修正调用；修正仍失败 → 降级为 degraded:true', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('这不是合法 JSON'));
    const fix = vi.fn().mockResolvedValue(chatResult('还是不合法'));
    const result = await createReviewServiceV2({ complete, fix }).review(baseInput(), new AbortController().signal);
    // 完整审查（complete）只调用一次——第二次是轻量修正（fix），不是重跑完整审查
    expect(complete).toHaveBeenCalledTimes(1);
    expect(fix).toHaveBeenCalledTimes(1);
    expect(result.degraded).toBe(true);
    expect(result.checks).toEqual([]);
  });

  it('JSON 解析失败 → 轻量修正调用带上原始输出与错误信息，修正成功即正常返回', async () => {
    const complete = vi.fn().mockResolvedValue(chatResult('这不是合法 JSON'));
    const fix = vi.fn().mockResolvedValue(chatResult('{"checks":[]}'));
    const result = await createReviewServiceV2({ complete, fix }).review(baseInput(), new AbortController().signal);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(fix).toHaveBeenCalledTimes(1);
    expect(result.checks).toEqual([]);
    expect(result.degraded).toBeUndefined();
    const fixMessages = fix.mock.calls[0][0] as Array<{ content: string | null }>;
    expect(fixMessages.some(m => typeof m.content === 'string' && m.content.includes('这不是合法 JSON'))).toBe(true);
  });

  it('未注入 fix 时默认走 chatComplete("answerReviewFix")（flash 档，maxTokens=4000）', async () => {
    // mock 在整个文件内不重置（无 beforeEach 清理），用相对起点定位本用例新增的两次调用
    const callsBefore = vi.mocked(chatComplete).mock.calls.length;
    vi.mocked(chatComplete)
      .mockResolvedValueOnce(chatResult('这不是合法 JSON'))
      .mockResolvedValueOnce(chatResult('{"checks":[]}'));
    const result = await createReviewServiceV2().review(baseInput(), new AbortController().signal);
    expect(result.degraded).toBeUndefined();
    const newCalls = vi.mocked(chatComplete).mock.calls.slice(callsBefore);
    expect(newCalls).toHaveLength(2);
    expect(newCalls[0][0]).toBe('answerReviewer');
    expect(newCalls[1][0]).toBe('answerReviewFix');
    // fix 要求模型完整重新吐出整份 checks 数组（只修 JSON 语法），与主审查是同一份内容
    // 形状——2000 在 defaultCompletionV2 里已被证明会顶爆截断，fix 不能用回那个预算。
    expect(newCalls[1][2]).toEqual(expect.objectContaining({ maxTokens: 4000 }));
  });

  it('fix 修正真实体量的 checks 数组（多条 + 较长 analysis）→ 完整解析，不因内容量而丢条目', async () => {
    // 构造接近真实审查产出体量的 checks 数组（多条、每条 analysis 较长），验证轻量修正
    // 调用消费这种体量的合法 JSON 时不会在解析层丢数据——回归 2000 tokens 曾把这类
    // 输出顶爆截断的场景。
    const realistic = {
      checks: Array.from({ length: 6 }, (_, i) => ({
        code: 'citation_mismatch',
        severity: i % 2 === 0 ? 'material' : 'minor',
        analysis: `第 ${i + 1} 条检查意见：引用材料未能支持答案正文中的相应论断，需要核对原文逐字片段与别名标注是否一致，避免误配到不相关的证据来源。`,
        claimExcerpt: `答案正文中第 ${i + 1} 处待核实的论断片段`,
      })),
    };
    const complete = vi.fn().mockResolvedValue(chatResult('这不是合法 JSON'));
    const fix = vi.fn().mockResolvedValue(chatResult(JSON.stringify(realistic)));
    const result = await createReviewServiceV2({ complete, fix }).review(baseInput(), new AbortController().signal);
    expect(result.degraded).toBeUndefined();
    expect(result.checks).toHaveLength(6);
    expect(result.checks[5]).toEqual(realistic.checks[5]);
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
