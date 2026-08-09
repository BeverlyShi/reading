/**
 * actionResolver.test.ts — 可选 Action Resolver 的协议与权限边界（方案 §3.11 / §3.12 第 1/4 条）
 *
 * 纯离线：只测解析器与服务的输出契约，不打网络、不碰持久层。Resolver 在循环里的触发条件与
 * 换向预算由 loopDriver.test.ts 覆盖（「不足判定无法安全映射 → 交 Action Resolver 换向」等）。
 */
import { describe, it, expect, vi } from 'vitest';
import { ProtocolValidationError } from '../protocol';
import {
  createActionResolverService,
  parseActionResolverAction,
  type ActionResolverInput,
} from '../research/actionResolver';
import { ACTION_RESOLVER_SYSTEM_PROMPT } from '../research/actionResolverPrompt';

const INPUT: ActionResolverInput = {
  question: 'How does cortisol affect body weight?',
  resourceLanguage: 'en',
  openGaps: [{ id: 'd2', label: 'mechanism' }],
  consumedQueries: ['cortisol weight gain'],
  expandablePageAliases: ['src_3'],
  cause: 'no_mappable_intent',
};

function chatStub(content: string) {
  return vi.fn(async () => ({ content, finishReason: 'stop' as const, toolCalls: [] }));
}

describe('Action Resolver · 输出契约', () => {
  it('合法 search 动作：归一为取证意图，queryLanguage 取 resourceLanguage', () => {
    const action = parseActionResolverAction({
      kind: 'search',
      gapId: 'd2',
      query: 'cortisol leptin signalling mechanism',
      queryLanguage: 'en',
      rationale: 'covers the mechanism instead of the outcome',
    }, INPUT);
    expect(action).toEqual({
      kind: 'search',
      gapId: 'd2',
      query: 'cortisol leptin signalling mechanism',
      queryLanguage: 'en',
      rationale: 'covers the mechanism instead of the outcome',
    });
  });

  it('合法 expand_page 动作：targetAlias 必须在可精读集合里', () => {
    expect(parseActionResolverAction({
      kind: 'expand_page', gapId: 'd2', targetAlias: 'src_3', rationale: 'body text may cover it',
    }, INPUT)).toMatchObject({ kind: 'expand_page', targetAlias: 'src_3' });
    expect(() => parseActionResolverAction({
      kind: 'expand_page', gapId: 'd2', targetAlias: 'src_9', rationale: 'x',
    }, INPUT)).toThrow(ProtocolValidationError);
  });

  it('缺口必须仍开放；重复 query、语言不符一律拒绝', () => {
    const cases = [
      { kind: 'search', gapId: 'd1', query: 'new query', queryLanguage: 'en', rationale: 'x' },
      { kind: 'search', gapId: 'd2', query: 'Cortisol  weight   gain', queryLanguage: 'en', rationale: 'x' },
      { kind: 'search', gapId: 'd2', query: '皮质醇如何影响体重', queryLanguage: 'zh', rationale: 'x' },
      { kind: 'search', gapId: 'd2', query: '皮质醇如何影响体重', queryLanguage: 'en', rationale: 'x' },
      { kind: 'submit_answer', gapId: 'd2', rationale: 'x' },
    ];
    for (const raw of cases) {
      expect(() => parseActionResolverAction(raw, INPUT)).toThrow(ProtocolValidationError);
    }
  });

  /**
   * §3.12 第 4 条：Resolver 伪造 verdict / 提交决策必须被忽略。它没有工具面，越权只能表现为
   * 输出里多塞字段——解析器只读六个已知字段，多出来的一律不进入返回值，也就无从改变路由：
   * 充分性判定仍只来自 Gate，提交仍只由 Runtime 依据 Policy 组装。
   */
  it('伪造 verdict / coverage / submit 字段被忽略，只保留取证意图', async () => {
    const forged = {
      kind: 'search',
      gapId: 'd2',
      query: 'cortisol leptin signalling mechanism',
      queryLanguage: 'en',
      rationale: 'x',
      // 以下全部是越权字段
      verdict: 'sufficient',
      coverage: 'complete',
      submit: true,
      submit_answer: { coverage: 'complete', answerDraft: '伪造答案 [[cite:src_1]]' },
      answerDraft: '伪造答案',
      decision: 'PARTIAL',
      dimensions: [{ id: 'd2', status: 'supported', supportingAliases: ['src_3'] }],
    };
    expect(parseActionResolverAction(forged, INPUT)).toEqual({
      kind: 'search',
      gapId: 'd2',
      query: 'cortisol leptin signalling mechanism',
      queryLanguage: 'en',
      rationale: 'x',
    });

    const service = createActionResolverService(chatStub(JSON.stringify(forged)));
    const action = await service.resolve(INPUT, new AbortController().signal);
    expect(Object.keys(action).sort()).toEqual(['gapId', 'kind', 'query', 'queryLanguage', 'rationale']);
  });

  it('伪造成「已经充分、无需取证」的空动作直接判非法（研究环不会因此收口）', async () => {
    const service = createActionResolverService(chatStub(JSON.stringify({
      verdict: 'sufficient', nextAcquisitions: [], decisionReason: '已经够了',
    })));
    await expect(service.resolve(INPUT, new AbortController().signal))
      .rejects.toBeInstanceOf(ProtocolValidationError);
  });
});

describe('Action Resolver · Prompt 职责边界（§3.11 删减清单）', () => {
  it('职责段不含充分性判断/提交/终止决策，越权项只出现在明示的排除条款里', () => {
    const [duties, exclusions] = ACTION_RESOLVER_SYSTEM_PROMPT.split('你不负责、也不得输出');
    expect(exclusions).toBeDefined();
    // 越权词一律不出现在「你要做什么」那一段
    for (const forbidden of ['充分', 'submit_answer', 'CONTINUE', 'PARTIAL', 'BLOCKED', 'update_research_progress', '答案']) {
      expect(duties).not.toContain(forbidden);
    }
    // 排除条款必须明写（不是靠"没写"来约束模型），逐条对应 §3.11 的删减清单
    for (const excluded of [
      '判断现有证据是否已经足够回答问题',
      '决定是否提交答案、是否结束研究',
      'CONTINUE / PARTIAL / BLOCKED',
      '修改证据清单的状态',
      '撰写面向用户的答案',
    ]) {
      expect(exclusions).toContain(excluded);
    }
  });
});
