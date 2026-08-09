/** researcherPrompt.test.ts — 研究阶段 system prompt 契约断言 */
import { describe, expect, it } from 'vitest';
import { RESEARCHER_SYSTEM_PROMPT, buildContractSummary } from '../research/researcherPrompt';
import { AGENT_V2_SCHEMA_VERSION, type ResearchSessionV2, type TaskContract } from '../protocol';

describe('RESEARCHER_SYSTEM_PROMPT · 候选版 V2', () => {
  it('使用四段职责格式', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('<background_information>');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('<instructions>');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('<tool_guidance>');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('<output_description>');
  });

  it('明确清单由 Probe 建立，Researcher 只更新状态和证据别名', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('研究清单已经由 Probe 确定');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('不要建立或重建清单');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('不要新增、删除、重命名其中的项目，或改变必要性');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('标记为 supported，并记录对应 supportingAliases');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('建立 answerDimensions');
  });

  it('先判断用户问题是否已回答，并清楚区分提交、继续研究和无证据收口', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('判断用户问题是否已被充分回答');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('所有 required 项均为 supported 时，立即调用 submit_answer');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('PARTIAL：至少一个 required 项已有支持');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('CONTINUE：仍有 required+missing');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('BLOCKED：没有任何合法可引用证据');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('一次空结果不足以结束研究');
  });

  it('终态直接提交；继续研究时 update 与查询同轮且不得独立出现', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('不要先单独调用 update_research_progress');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('只用于继续研究时记录新增支持，不是独立动作');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('必须与针对剩余缺口的查询出现在同一响应中');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('最终提交由 submit_answer 的 assessment 原子记录完整进度');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('gapId 必须指向更新后仍开放');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('每轮最多调用 3 个实际工具');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('必须携带当前完整 assessment');
  });

  it('优化查询时保持用户问题边界，不扩大到相邻主题', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('根据最新结果调整 query 的关键词、具体程度');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('不得新增用户未询问的主题、背景问题或相邻问题');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('已经得到直接支持的 required 项不得继续搜索');
  });

  it('保留可引用内容与逐字引文边界', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('事实只能来自工具返回的可引用内容');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('context_note [non-citable] 只用于理解，不是证据');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('citationQuotes 必须逐字取自对应 alias 的原文');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('没有合法可引用证据时不得调用 submit_answer');
  });

  it('提交规则与前提纠正保持明确', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('coverage=complete 和 verdict=sufficient_complete');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('coverage=partial 和 verdict=sufficient_partial');
    expect(RESEARCHER_SYSTEM_PROMPT).toContain('问题前提与证据不符时，应依据证据纠正前提');
  });

  it('不再包含具体题型、轮数或清单创建示例', () => {
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('定义、单一事实类问题');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('多部分枚举类问题');
    expect(RESEARCHER_SYSTEM_PROMPT).not.toContain('至多两轮');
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

describe('buildContractSummary · 目标资源语言（P0-2）', () => {
  it('resourceLanguages 有值时显式列出每本书的语言标注', () => {
    const contract: TaskContract = {
      ...MIN_CONTRACT,
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:b1', label: '《Busy》' }],
      },
      resourceLanguages: { b1: 'en' },
    };
    const session: ResearchSessionV2 = { ...MIN_SESSION, contract };
    const summary = buildContractSummary(session);
    expect(summary).toContain('目标资源语言');
    expect(summary).toContain('《Busy》：English (en)');
  });

  it('resourceLanguages 缺省（未回填/判不准）时不出现该段落，不猜', () => {
    const contract: TaskContract = {
      ...MIN_CONTRACT,
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:b1', label: '《未知语言》' }],
      },
    };
    const session: ResearchSessionV2 = { ...MIN_SESSION, contract };
    const summary = buildContractSummary(session);
    expect(summary).not.toContain('目标资源语言');
  });

  it('多本书语言不同时逐书标注', () => {
    const contract: TaskContract = {
      ...MIN_CONTRACT,
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [
          { type: 'named_book', ref: 'book:b1', label: '《英文书》' },
          { type: 'named_book', ref: 'book:b2', label: '《中文书》' },
        ],
      },
      resourceLanguages: { b1: 'en', b2: 'zh' },
    };
    const session: ResearchSessionV2 = { ...MIN_SESSION, contract };
    const summary = buildContractSummary(session);
    expect(summary).toContain('《英文书》：English (en)');
    expect(summary).toContain('《中文书》：中文 (zh)');
  });
});
