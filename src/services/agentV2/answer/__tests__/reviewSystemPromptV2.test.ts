/**
 * reviewSystemPromptV2.test.ts — 审查 System Prompt 文本断言（BEV-368 R1）
 *
 * 不跑模型，只断言 prompt 文本包含四类实质性错误定义、coverage 连锁项、以及"合理转述/
 * 程度词差异不属于 violation"的豁免条款——这是本次重设计能防止"太快→极快"这类事故
 * 重演的唯一硬约束，值得直接锁定文本关键句。
 */
import { describe, expect, it } from 'vitest';
import { REVIEW_SYSTEM_PROMPT_V2 } from '../reviewSystemPromptV2';

describe('REVIEW_SYSTEM_PROMPT_V2', () => {
  it('包含四类实质性错误定义', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('fabricated_fact');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('citation_mismatch');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('reversed_conclusion');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('number_unit_error');
  });

  it('coverage 连锁项（misleading_completeness）声明只在已有 material violation 时才允许判定', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('misleading_completeness');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('这一项只有在你已经命中上面 1-4 项中至少一条');
  });

  it('明确豁免合理转述/程度词差异/文风取舍，附带"太快→极快"示例', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('明确豁免');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('程度词/修饰词的差异');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('太快');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('极快');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('文风、措辞详略取舍');
  });

  it('要求 severity 字段，且约定空数组=通过、analysis 不超过 80 字', () => {
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('severity');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('checks": []');
    expect(REVIEW_SYSTEM_PROMPT_V2).toContain('80 字');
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
