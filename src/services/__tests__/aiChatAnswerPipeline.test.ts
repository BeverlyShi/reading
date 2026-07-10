/**
 * aiChatAnswerPipeline.test.ts — 作答流水线单元测试
 *
 * 覆盖范围：
 *   1. planSegments - 多 Q 场景（无 intro、Q 段带 title、>=2 个子问题）
 *   2. planSegments - 单 Q 场景（无 title）
 *   3. planSegments - 单段场景（认怂出口、有部分证据）
 *   4. scrubInternalTerms - 三条规则及无命中情况
 */

import { describe, it, expect } from 'vitest';
import { planSegments, scrubInternalTerms } from '../aiChatAnswerPipeline';
import type { SubQuestion, Sufficiency } from '../aiChatLedger';

describe('planSegments', () => {
  it('多 Q 场景（2 个子问题）：无 intro、每个 Q 段带 title', () => {
    const questions: SubQuestion[] = [
      { id: 'Q1', text: '书的主要观点是什么？', status: 'supported' },
      { id: 'Q2', text: '作者如何论证这一观点？', status: 'supported' },
    ];
    const sufficiency: Sufficiency = { level: 'sufficient', gaps: [] };
    const userMsg = '请总结这本书的核心内容';

    const segments = planSegments(questions, sufficiency, userMsg);

    // 无 intro 段
    expect(segments).toHaveLength(2);
    expect(segments.map(s => s.key)).toEqual(['Q1', 'Q2']);

    // 每个 Q 段都应该有 title
    expect(segments[0].title).toBe('书的主要观点是什么？');
    expect(segments[1].title).toBe('作者如何论证这一观点？');

    // instruction 应该去掉 intro 的措辞，包含新的约束
    const instr0 = segments[0].instruction;
    expect(instr0).toContain('【Q1】');
    expect(instr0).toContain('下方已核实的原文证据');
    expect(instr0).toContain('不要在回答中提到"账本""证据清单""检索"等系统内部过程');
    expect(instr0).toContain('你在续写同一篇回答的下一节');
  });

  it('多 Q 场景（1 个子问题）：无 title', () => {
    const questions: SubQuestion[] = [
      { id: 'Q1', text: '书的主要观点是什么？', status: 'supported' },
    ];
    const sufficiency: Sufficiency = { level: 'sufficient', gaps: [] };
    const userMsg = '请总结这本书的核心内容';

    const segments = planSegments(questions, sufficiency, userMsg);

    // 只有 Q1，无 title（因为只有 1 个子问题）
    expect(segments).toHaveLength(1);
    expect(segments[0].key).toBe('Q1');
    expect(segments[0].title).toBeUndefined();
  });

  it('多 Q 场景（3 个子问题）：每个 Q 段都带 title', () => {
    const questions: SubQuestion[] = [
      { id: 'Q1', text: '问题1', status: 'supported' },
      { id: 'Q2', text: '问题2', status: 'supported' },
      { id: 'Q3', text: '问题3', status: 'partial' },
    ];
    const sufficiency: Sufficiency = { level: 'partial', gaps: [] };
    const userMsg = '用户问题';

    const segments = planSegments(questions, sufficiency, userMsg);

    // 3 个 Q 段，都有 title
    expect(segments).toHaveLength(3);
    segments.forEach((seg, idx) => {
      expect(seg.key).toBe(`Q${idx + 1}`);
      expect(seg.title).toBe(`问题${idx + 1}`);
    });
  });

  it('多 Q 场景（过滤 no_coverage）：只保留可答子问题', () => {
    const questions: SubQuestion[] = [
      { id: 'Q1', text: '可答', status: 'supported' },
      { id: 'Q2', text: '无覆盖', status: 'no_coverage' },
      { id: 'Q3', text: '可答', status: 'partial' },
    ];
    const sufficiency: Sufficiency = { level: 'partial', gaps: [] };
    const userMsg = '用户问题';

    const segments = planSegments(questions, sufficiency, userMsg);

    // 只有 Q1、Q3（过滤掉 no_coverage）
    expect(segments).toHaveLength(2);
    expect(segments.map(s => s.key)).toEqual(['Q1', 'Q3']);
    // 2 个可答子问题 >= 2，所以都有 title
    expect(segments[0].title).toBe('可答');
    expect(segments[1].title).toBe('可答');
  });

  it('单段场景（认怂出口 level=none）：key=single，无 title', () => {
    const questions: SubQuestion[] = [];
    const sufficiency: Sufficiency = { level: 'none', gaps: [] };
    const userMsg = '书中没有这内容';

    const segments = planSegments(questions, sufficiency, userMsg);

    expect(segments).toHaveLength(1);
    expect(segments[0].key).toBe('single');
    expect(segments[0].title).toBeUndefined();
    expect(segments[0].instruction).toContain('书中没有找到与');
  });

  it('单段场景（有部分证据）：key=single，无 title', () => {
    const questions: SubQuestion[] = [];
    const sufficiency: Sufficiency = { level: 'partial', gaps: [] };
    const userMsg = '用户问题';

    const segments = planSegments(questions, sufficiency, userMsg);

    expect(segments).toHaveLength(1);
    expect(segments[0].key).toBe('single');
    expect(segments[0].title).toBeUndefined();
    expect(segments[0].instruction).toContain('综合已核实的证据');
  });

  it('单段场景（全 no_coverage）：key=single', () => {
    const questions: SubQuestion[] = [
      { id: 'Q1', text: '问题1', status: 'no_coverage' },
      { id: 'Q2', text: '问题2', status: 'no_coverage' },
    ];
    const sufficiency: Sufficiency = { level: 'none', gaps: [] };
    const userMsg = '用户问题';

    const segments = planSegments(questions, sufficiency, userMsg);

    // 虽然有 questions，但全是 no_coverage，且 sufficiency=none
    expect(segments).toHaveLength(1);
    expect(segments[0].key).toBe('single');
  });

  it('多 Q 场景接收 gaps 参数（用于后续尾注处理）', () => {
    const questions: SubQuestion[] = [
      { id: 'Q1', text: '问题1', status: 'supported' },
      { id: 'Q2', text: '问题2', status: 'supported' },
    ];
    const sufficiency: Sufficiency = { level: 'partial', gaps: ['第三方观点', '具体案例'] };
    const userMsg = '用户问题';

    // planSegments 本身不处理 gaps，只接收；真正的 gaps 尾注处理在 answerPhase.ts
    // 这里验证 planSegments 能正确接收 gaps 参数（签名兼容）
    const segments = planSegments(questions, sufficiency, userMsg, sufficiency.gaps);

    // 应该正常返回多 Q 段（gaps 不影响 planSegments 的返回结构）
    expect(segments).toHaveLength(2);
    expect(segments[0].key).toBe('Q1');
    expect(segments[1].key).toBe('Q2');
  });
});

describe('scrubInternalTerms', () => {
  it('规则 1：「根据账本证据，」→「根据已核实的证据，」', () => {
    const text = '根据账本证据，这是一个观点。';
    const result = scrubInternalTerms(text);
    expect(result).toBe('根据已核实的证据，这是一个观点。');
  });

  it('规则 1 变体：「根据账本证据、」→「根据已核实的证据，」', () => {
    const text = '根据账本证据、这是一个观点。';
    const result = scrubInternalTerms(text);
    expect(result).toBe('根据已核实的证据，这是一个观点。');
  });

  it('规则 2：「账本证据」→「已核实证据」', () => {
    const text = '这是账本证据中记录的内容。';
    const result = scrubInternalTerms(text);
    expect(result).toBe('这是已核实证据中记录的内容。');
  });

  it('规则 3：「账本」→「证据清单」', () => {
    const text = '账本显示以下信息。';
    const result = scrubInternalTerms(text);
    expect(result).toBe('证据清单显示以下信息。');
  });

  it('规则组合：多处替换', () => {
    const text = '根据账本证据，账本显示内容。账本证据如下。';
    const result = scrubInternalTerms(text);
    // 规则 1：根据账本证据，→ 根据已核实的证据，
    // 规则 3：账本 → 证据清单
    // 规则 2：账本证据 → 已核实证据
    expect(result).toBe('根据已核实的证据，证据清单显示内容。已核实证据如下。');
  });

  it('无命中情况：原样返回', () => {
    const text = '这是一段完全正常的文本，没有任何内部术语。';
    const result = scrubInternalTerms(text);
    expect(result).toBe(text);
  });

  it('混合内容：保留其他词汇', () => {
    const text = '根据账本证据，我们发现了有趣的内容。证据清单如下。';
    const result = scrubInternalTerms(text);
    expect(result).toContain('我们发现了有趣的内容');
    expect(result).toContain('根据已核实的证据');
  });
});
