/**
 * researcherPrompt.test.ts — 研究阶段 system prompt 关键词断言（BEV-377 P1-4：前提陷阱开口）
 *
 * 只做文本关键词断言（与 reviewSystemPromptV2.test.ts 同款风格）：不跑模型，只锁定
 * "前提与工具结果不符时应指出差异而非顺着前提作答"这条规则确实进了 prompt。
 */
import { describe, expect, it } from 'vitest';
import { RESEARCHER_SYSTEM_PROMPT, buildContractSummary } from '../research/researcherPrompt';
import { AGENT_V2_SCHEMA_VERSION, type ResearchSessionV2, type TaskContract } from '../protocol';

describe('RESEARCHER_SYSTEM_PROMPT · 前提陷阱开口（BEV-377 P1-4）', () => {
  it('含"前提与工具结果不符"规则，指示先指出差异再回答，且允许 coverage=complete', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('前提与工具结果不符');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('不要顺着前提作答');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('coverage="complete"');
  });

  it('按职责分节，并把局部参数规则留给工具 description', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('### 目标与事实边界');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('### 工具使用原则');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('### 引用规则');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('### 结束研究');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('每轮 search_books/search_web/read_page');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('系统已提示本轮为强制收口');
  });

  it('无合法证据时不提交，由 guard blocked 收口', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('完全没有合法可引用证据时不得调用 submit_answer');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('blocked/no_usable_evidence');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('不要零引用提交，如实用 coverage="partial"');
  });
});

describe('RESEARCHER_SYSTEM_PROMPT · 并发检索默认要求（阅读 agent 延迟优化专项）', () => {
  it('把"每轮 2-3 个并发检索"表述为默认要求，而非仅"可以"', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('除非本轮只剩最后一个明确缺口，每轮应当并发提交 2-3 个互补检索');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('是浪费预算的反模式');
  });

  it('对多部分枚举类问题给出并发覆盖 + 至多两轮取齐的指引', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('多部分枚举类问题（按周/按章/分要素逐项列举）');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('至多两轮取齐后收口');
  });
});

const MIN_CONTRACT: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: '特斯拉昨天收盘价是多少？',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};

const MIN_SESSION: ResearchSessionV2 = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  researchSessionId: 'research:task-1',
  taskId: 'task-1',
  conversationId: 'conv-1',
  status: 'active',
  contract: MIN_CONTRACT,
  budgetLimits: { searchCalls: 10, pageReads: 5 },
  elapsedMs: 0,
};

describe('buildContractSummary · 当前日期注入（BEV-368）', () => {
  it('输出含"今天日期："行，给模型一个当前日期锚点', () => {
    const summary = buildContractSummary(MIN_SESSION);
    expect(summary).toMatch(/今天日期：\d{4}-\d{2}-\d{2}（周[一二三四五六日]）/);
  });
});
