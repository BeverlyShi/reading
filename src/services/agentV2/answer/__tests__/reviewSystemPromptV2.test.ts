/**
 * reviewSystemPromptV2.test.ts — 审查 System Prompt 文本断言（BEV-368 R1）
 *
 * 不跑模型，只断言 prompt 文本包含六类实质性错误定义、coverage 连锁项、以及"合理转述/
 * 程度词差异不属于 violation"的豁免条款——这是本次重设计能防止"太快→极快"这类事故
 * 重演的唯一硬约束，值得直接锁定文本关键句。
 */
import { describe, expect, it } from 'vitest';
import { REVIEW_SYSTEM_PROMPT_V2 } from '../reviewSystemPromptV2';
import { buildReviewPayloadV2 } from '../reviewPayloadV2';

describe('REVIEW_SYSTEM_PROMPT_V2', () => {
  it('包含既有四类实质性错误定义', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('fabricated_fact');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('citation_mismatch');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('reversed_conclusion');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('number_unit_error');
  });

  it('coverage 连锁项（misleading_completeness）声明只在已有 material violation 时才允许判定', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('misleading_completeness');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('这一项只有在你已经命中上面 1-6 项中至少一条');
  });

  it('分别识别无支持的综合结论与缺席证据越界，且两者明确 blocking', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('unsupported_synthesis');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('各项事实分别都能在各自材料中找到');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('组合结论获得支持');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('absence_handling');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('局部未发现扩大成');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('此项一旦命中，severity 必须是 "material"');
  });

  it('明确豁免合理转述/程度词差异/文风取舍，附带"太快→极快"示例', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('明确豁免');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('程度词/修饰词的差异');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('太快');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('极快');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('文风、措辞详略取舍');
  });

  it('要求 severity 字段，且约定空数组=通过、analysis 不超过 30 字', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('severity');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('checks": []');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('30 字');
  });

  it('BEV-latency：blocking 只列最小必要集合，advisory 从简', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('blocking');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('advisory');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('不复述 material 原文内容');
  });

  it('BEV-377 P1-4：前提陷阱豁免——指出前提与证据不符是正确行为，不是编造', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('问题前提与证据原文不符');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('这是正确行为，不是编造');
  });

  it('BEV-377 P1-4：fabricated_fact 定义补充"问题前提与材料不符"时的判定与 fixability', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('问题前提与材料不符');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('fixability 标 "fixable"');
  });
});

describe('REVIEW_SYSTEM_PROMPT_V2 — quote 与 material 的分工（BEV-378 P0）', () => {
  it('说明 citations 同时给「自称依据的引文」与「整段材料」', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('quote：');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('material：');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('整段材料原文');
  });

  it('明确判断有无证据支持要看 material 全文，不得只看 quote 就判编造/错配', () => {
    // 验真上线后 Evidence.quote 收窄成 1~3 句，缺了这条约束，由同一材料其它句子支撑的
    // 论断会被大面积误判成 fabricated_fact。
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('不能只看 quote');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('不得据此判 fabricated_fact 或 citation_mismatch');
  });
});

describe('buildReviewPayloadV2 — 引用块携带 material（BEV-378 P0）', () => {
  it('material 与 quote 同时出现在 citations 块里', () => {
    const payload = buildReviewPayloadV2({
      contract: {
        resolvedQuestion: 'q',
        resolvedScope: { status: 'none' },
        sourceConstraint: { mode: 'none' },
      },
      answerDraft: '回答 [[cite:src_1]]',
      coverage: 'complete',
      citations: [{
        alias: 'src_1',
        sourceType: 'book',
        quote: '模型自称依据的那两句原文',
        material: '整段材料原文，包含引文之外的其它句子，审查要据此判断论断有无支持',
        sourceFacts: { bookTitle: '测试书籍' },
      }],
    });
    expect(payload).toContain('"quote"');
    expect(payload).toContain('"material"');
    expect(payload).toContain('包含引文之外的其它句子');
  });

  it('material 缺省时不产出该字段（兼容未提供整段材料的调用方）', () => {
    const payload = buildReviewPayloadV2({
      contract: {
        resolvedQuestion: 'q',
        resolvedScope: { status: 'none' },
        sourceConstraint: { mode: 'none' },
      },
      answerDraft: '回答 [[cite:src_1]]',
      coverage: 'complete',
      citations: [{
        alias: 'src_1',
        sourceType: 'book',
        quote: '模型自称依据的那两句原文',
        sourceFacts: { bookTitle: '测试书籍' },
      }],
    });
    expect(payload).not.toContain('"material"');
  });
});
