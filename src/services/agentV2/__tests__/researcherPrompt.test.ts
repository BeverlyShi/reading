/**
 * researcherPrompt.test.ts — 研究阶段 system prompt 关键词断言（BEV-377 P1-4：前提陷阱开口）
 *
 * 只做文本关键词断言（与 reviewSystemPromptV2.test.ts 同款风格）：不跑模型，只锁定
 * "前提与工具结果不符时应指出差异而非顺着前提作答"这条规则确实进了 prompt。
 */
import { describe, expect, it } from 'vitest';
import { RESEARCHER_SYSTEM_PROMPT } from '../research/researcherPrompt';

describe('RESEARCHER_SYSTEM_PROMPT · 前提陷阱开口（BEV-377 P1-4）', () => {
  it('含"前提与工具结果不符"规则，指示先指出差异再回答，且允许 coverage=complete', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('前提与工具结果不符');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('不要顺着前提作答');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('coverage="complete"');
  });

  it('与强制收口规则不矛盾：紧跟其后声明强制收口时 coverage 仍必须取 partial（code review 修复 1）', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('系统已提示本轮为强制收口');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('coverage 仍必须取 "partial"');
  });
});
