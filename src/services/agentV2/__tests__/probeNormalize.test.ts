/**
 * probeNormalize.test.ts — 模型输出归一（BEV-361 §3.5）
 *
 * 重点守三件事：ref 真值、来源约束优先级、用户决定的前置钉死。
 */
import { describe, it, expect, vi } from 'vitest';
import { normalizeProbeDecision } from '../probe';
import { probeContext } from '../testing';
import { ProtocolValidationError, bookRef, type ProbeContext } from '../protocol';

const book = bookRef('b-1');
const other = bookRef('b-2');

function ctxWithTwoBooks(): ProbeContext {
  return probeContext({
    focus: {
      currentBook: { ref: book, label: '《活着》' },
      mentionedResources: [{ ref: other, label: '《反脆弱》' }],
    },
  });
}

function normalize(raw: unknown, context = probeContext()) {
  return normalizeProbeDecision({ raw, context });
}

describe('normalizeProbeDecision 基础', () => {
  it('由代码盖 schemaVersion（模型不输出）', () => {
    const decision = normalize({
      kind: 'direct', resolvedQuestion: '你好', basis: 'conversation',
      resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'none' },
    });
    expect(decision.schemaVersion).toBe(1);
  });

  it('sourceConstraint 字符串简写按 { mode } 等价处理（BEV-366：DeepSeek 实测输出形态）', () => {
    const decision = normalize({
      kind: 'direct', resolvedQuestion: '你好', basis: 'conversation',
      resolvedScope: { status: 'none' }, sourceConstraint: 'book_only',
    });
    expect(decision.sourceConstraint).toEqual({ mode: 'book_only' });
  });

  it('非法 basis 抛错（交一次修复重试，不静默改判）', () => {
    expect(() => normalize({
      kind: 'direct', resolvedQuestion: '你好', basis: 'i_just_know',
      resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'none' },
    })).toThrow(ProtocolValidationError);
  });
});

describe('scope 真值校验与分级降级', () => {
  it('无约束时全部 ref 失效 → 降为 none（交研究环全域）', () => {
    const decision = normalize({
      kind: 'investigate', resolvedQuestion: 'q',
      resolvedScope: {
        status: 'resolved', confidence: 'high',
        targets: [{ type: 'named_book', ref: bookRef('nope'), label: '编的' }],
      },
      sourceConstraint: { mode: 'none' },
    });
    expect(decision.resolvedScope).toEqual({ status: 'none' });
  });

  it('book_only 下全部 ref 失效 → 回落当前书，绝不降成全域检索', () => {
    const decision = normalize({
      kind: 'investigate', resolvedQuestion: 'q',
      resolvedScope: {
        status: 'resolved', confidence: 'high',
        targets: [{ type: 'named_book', ref: bookRef('nope'), label: '编的' }],
      },
      sourceConstraint: { mode: 'book_only' },
    });
    expect(decision.resolvedScope).toEqual({
      status: 'resolved',
      confidence: 'low',
      targets: [{ type: 'current_book', ref: book, label: '《活着》' }],
    });
  });

  it('有来源约束又无任何可回落范围 → 抛错走修复重试，不自造范围', () => {
    const context = probeContext({ focus: {} });
    expect(() => normalize({
      kind: 'investigate', resolvedQuestion: 'q',
      resolvedScope: {
        status: 'resolved', confidence: 'high',
        targets: [{ type: 'named_book', ref: bookRef('nope'), label: '编的' }],
      },
      sourceConstraint: { mode: 'book_only' },
    }, context)).toThrow(/没有一个合法 ref/);
  });

  it('候选只剩 1 个 → 无歧义可澄清，改判 investigate；缺 resolvedQuestion 则抛错交修复重试', () => {
    // clarify 分支的 resolvedQuestion 恒为 null，改判后不得自造问题文本——
    // 自造等于替用户决定他问的是什么
    expect(() => normalize({
      kind: 'clarify', resolvedQuestion: null, clarificationQuestion: '哪一本？',
      resolvedScope: {
        status: 'ambiguous',
        candidates: [
          { type: 'current_book', ref: book, label: '《活着》' },
          { type: 'named_book', ref: bookRef('nope'), label: '编的' },
        ],
      },
      sourceConstraint: { mode: 'none' },
    }, ctxWithTwoBooks())).toThrow(/resolvedQuestion/);
  });

  it('候选 2 个都合法时保持 clarify', () => {
    const decision = normalize({
      kind: 'clarify', resolvedQuestion: null, clarificationQuestion: '哪一本？',
      resolvedScope: {
        status: 'ambiguous',
        candidates: [
          { type: 'current_book', ref: book, label: '《活着》' },
          { type: 'named_book', ref: other, label: '《反脆弱》' },
        ],
      },
      sourceConstraint: { mode: 'none' },
    }, ctxWithTwoBooks());
    expect(decision.kind).toBe('clarify');
  });

  it('候选超过 4 个 → 截断为前 4', () => {
    const context = probeContext({
      focus: {
        currentBook: { ref: book, label: 'A' },
        mentionedResources: [2, 3, 4, 5].map(i => ({ ref: bookRef(`b-${i}`), label: `B${i}` })),
      },
    });
    const decision = normalize({
      kind: 'clarify', resolvedQuestion: null, clarificationQuestion: '哪一本？',
      resolvedScope: {
        status: 'ambiguous',
        candidates: [book, ...[2, 3, 4, 5].map(i => bookRef(`b-${i}`))]
          .map(ref => ({ type: 'named_book', ref, label: 'x' })),
      },
      sourceConstraint: { mode: 'none' },
    }, context);
    expect(decision.kind).toBe('clarify');
    if (decision.kind === 'clarify') expect(decision.resolvedScope.candidates).toHaveLength(4);
  });

  it('剔除事件外发给调用方（模型编 ID 必须可计量）', () => {
    const onRefRejected = vi.fn();
    normalizeProbeDecision({
      raw: {
        kind: 'investigate', resolvedQuestion: 'q',
        resolvedScope: {
          status: 'resolved', confidence: 'high',
          targets: [{ type: 'named_book', ref: bookRef('nope'), label: '编的' }],
        },
        sourceConstraint: { mode: 'none' },
      },
      context: probeContext(),
      onRefRejected,
    });
    expect(onRefRejected).toHaveBeenCalledWith({ ref: bookRef('nope'), reason: 'unknown_ref' });
  });
});

describe('来源约束优先级：本轮 > 会话级 > none', () => {
  const scope = { status: 'none' };
  const base = { kind: 'investigate', resolvedQuestion: 'q', resolvedScope: scope };
  const session = probeContext({ task: { userMessage: 'q', sessionSourceConstraint: { mode: 'book_only' } } });

  it('本轮明确要求胜出', () => {
    const decision = normalize({ ...base, sourceConstraint: { mode: 'web_required' } }, session);
    expect(decision.sourceConstraint).toEqual({ mode: 'web_required' });
  });

  it('本轮未提出 → 沿用有效会话级约束', () => {
    const decision = normalize({ ...base, sourceConstraint: { mode: 'none' } }, session);
    expect(decision.sourceConstraint).toEqual({ mode: 'book_only' });
  });

  it('两者都没有 → none', () => {
    const decision = normalize({ ...base, sourceConstraint: { mode: 'none' } });
    expect(decision.sourceConstraint).toEqual({ mode: 'none' });
  });
});

describe('挂起决定的前置钉死', () => {
  function afterDecision(optionId: string): ProbeContext {
    return probeContext({
      task: {
        userMessage: '作者为什么反对经验主义？',
        sourceConstraint: { mode: 'no_retrieval' },
        retrievalGrant: optionId === 'allow_once' ? 'allow_once' : undefined,
        pendingDecision: {
          originalQuestion: '现有内容不足以可靠回答，是否允许本次检索？',
          selectedOption: { id: optionId, label: optionId },
        },
      },
    });
  }

  it('allow_once：模型仍吐 restricted 也强制改判 investigate + none', () => {
    const decision = normalize({
      kind: 'restricted', resolvedQuestion: 'q', reason: 'evidence_required_but_retrieval_forbidden',
      resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'no_retrieval' },
    }, afterDecision('allow_once'));
    expect(decision.kind).toBe('investigate');
    expect(decision.sourceConstraint).toEqual({ mode: 'none' });
  });

  it('keep_restricted：钉死为 direct + evidence_boundary（否则回到 restricted 死循环）', () => {
    const decision = normalize({
      kind: 'restricted', resolvedQuestion: 'q', reason: 'evidence_required_but_retrieval_forbidden',
      resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'no_retrieval' },
    }, afterDecision('keep_restricted'));
    expect(decision.kind).toBe('direct');
    if (decision.kind === 'direct') expect(decision.basis).toBe('evidence_boundary');
    expect(decision.sourceConstraint).toEqual({ mode: 'no_retrieval' });
  });

  it('restricted 与来源约束自相矛盾时抛错，不替用户补一条禁检索约束', () => {
    expect(() => normalize({
      kind: 'restricted', resolvedQuestion: 'q', reason: 'evidence_required_but_retrieval_forbidden',
      resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'none' },
    })).toThrow(/no_retrieval/);
  });
});
