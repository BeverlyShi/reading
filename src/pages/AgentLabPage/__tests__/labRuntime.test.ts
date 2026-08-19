/**
 * AgentLabPage/__tests__/labRuntime.test.ts — Skill Lab 提炼试跑的两处要害
 *
 * 1. **演练桩不写库**：Lab 里跑一次提炼，画布必须一个字节都不变，而这件事没有任何一处会
 *    报错——桩要是哪天悄悄落回生产执行器，页面上看到的还是同一份漂亮回执，只是用户的大纲
 *    被实验数据改了。所以这里把落库与执行两侧全部换成 spy，断言它们**一次都没被碰过**；
 *    同时演练走的是真校验（非法引用照样整批驳回），否则 Lab 里跑得最漂亮的那份 skill
 *    到了生产会被整批驳回。
 * 2. **提炼轮装配**：两个政策位由大纲上下文派生（Lab 不自己摆开关）、提炼载荷冻得进包、
 *    编辑区那份 skill 文本真的替换掉了生产纪律段。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// 落库两件：演练桩绝不该碰到它们（loadOutlineSnapshot 等读函数保持真身，
// 非 Tauri 环境下天然返回空快照，正好当「空大纲」用）
vi.mock('@/services/canvas/changeSetStore', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services/canvas/changeSetStore')>();
  return { ...actual, insertChangeSet: vi.fn(), insertChangeOp: vi.fn(), bumpOutlineVersion: vi.fn() };
});
// 生产执行器整块换 spy：演练桩走的必须是两步纯函数，不是它
vi.mock('@/services/canvas/changeSetExecutor', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services/canvas/changeSetExecutor')>();
  return { ...actual, submitChangePlan: vi.fn(), applyChangeSet: vi.fn() };
});

import { insertChangeOp, insertChangeSet } from '@/services/canvas/changeSetStore';
import { applyChangeSet, submitChangePlan } from '@/services/canvas/changeSetExecutor';
import type { CanvasChangePlan } from '@/services/canvas/changePlan';
import { buildAgentSystemPrompt } from '@/services/agentV2/agent/agentSystemPrompt';
import { OUTLINE_WORKFLOW_SECTION } from '@/services/prompts/skills/outlineExtraction';
import { createInMemoryRegistry } from '@/services/agentV2/testing/inMemoryRegistry';
import {
  LAB_SAMPLE_MESSAGE_ID,
  buildLabExtractionPlan,
  buildLabToolDeps,
  labExtractionText,
} from '../labRuntime';

const TOPIC_ID = 'prj_lab';
const SAMPLE = '福贵的每一次失去都比上一次更彻底，苦难在书里不是情节，是时间本身。';

/** 演练模式下的 submitChangePlan（页面注入的就是这一个） */
function dryRunSubmit() {
  const deps = buildLabToolDeps(createInMemoryRegistry(), {
    sessionMessageIds: [LAB_SAMPLE_MESSAGE_ID],
  });
  return deps.submitChangePlan!;
}

/** 空大纲上能整批通过的一份计划：建一章 + 在章下建一个观点，两条都是恒低风险 */
function validPlan(): CanvasChangePlan {
  return {
    topicId: TOPIC_ID,
    basedOnVersion: 0,
    sourceMessageIds: [LAB_SAMPLE_MESSAGE_ID],
    operations: [
      { op: 'create_chapter', ref: 'ch1', content: { text: '苦难的形状' }, reason: '本次讨论需要一个新章节' },
      {
        op: 'create_claim',
        ref: 'cl1',
        parentRef: 'ch1',
        content: { text: '苦难在书里不是情节，是时间本身' },
        reason: '这是本轮讨论最核心的判断',
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('写大纲的演练桩', () => {
  it('非法引用照样整批驳回，原因原样透传给模型', async () => {
    const result = await dryRunSubmit()({
      plan: {
        ...validPlan(),
        operations: [
          {
            op: 'create_claim',
            ref: 'cl1',
            // 这个 parentRef 既不是大纲里的对象，也没在本计划前面声明过
            parentRef: 'ch_不存在',
            content: { text: '一个挂不上去的观点' },
            reason: '测试驳回',
          },
        ],
      },
      sessionMessageIds: [LAB_SAMPLE_MESSAGE_ID],
    });

    expect(result.status).toBe('rejected');
    expect(result.executed).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(result.rejected.map(item => item.code)).toContain('ref_unresolved');
    expect(result.summary).toContain('没有写入任何内容');
  });

  it('合法计划：回执形状与真提交一致，但落库与执行一次都没被碰过', async () => {
    const plan = validPlan();
    const result = await dryRunSubmit()({ plan, sessionMessageIds: [LAB_SAMPLE_MESSAGE_ID] });

    expect(result.status).toBe('applied');
    expect(result.rejected).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(result.executed).toHaveLength(2);
    expect(result.planId).toMatch(/^plan_/);
    expect(result.duplicate).toBe(false);
    expect(result.outlineVersion).toBe(0);
    // 每条结局都齐全：模型照 ref → createdId 的对应关系往下写，缺一位它就接不上
    const [chapter, claim] = result.executed;
    expect(chapter).toMatchObject({ seq: 0, op: 'create_chapter', risk: 'low', ref: 'ch1' });
    expect(chapter.createdId).toBeTruthy();
    expect(chapter.reason).toBe('本次讨论需要一个新章节');
    expect(chapter.riskNote).toBeTruthy();
    expect(claim).toMatchObject({ seq: 1, op: 'create_claim', risk: 'low', ref: 'cl1' });
    expect(result.summary).toContain('新建章节 1 项');

    // 要害：一个字节都没落库、没执行、也没经手生产执行器
    expect(insertChangeSet).not.toHaveBeenCalled();
    expect(insertChangeOp).not.toHaveBeenCalled();
    expect(applyChangeSet).not.toHaveBeenCalled();
    expect(submitChangePlan).not.toHaveBeenCalled();
  });

  it('消息归属按必过处理：计划圈的合成消息 id 不当驳回理由', async () => {
    const result = await dryRunSubmit()({
      plan: { ...validPlan(), sourceMessageIds: ['agent-lab:另一条合成消息'] },
      sessionMessageIds: [LAB_SAMPLE_MESSAGE_ID],
    });
    expect(result.rejected).toEqual([]);
    expect(result.status).toBe('applied');
  });
});

describe('提炼轮装配', () => {
  const skeleton = {
    topicId: TOPIC_ID,
    outlineVersion: 3,
    chapters: [{ id: 'isl1', title: '苦难的形状', nodes: [] }],
    inbox: [],
  };

  function plan() {
    return buildLabExtractionPlan({
      topicId: TOPIC_ID,
      topicName: '余华的苦难叙事',
      sample: SAMPLE,
      books: [{ bookId: 'b1', title: '活着', author: '余华' }],
      skeleton,
      researchSessionId: 'agent-lab:test',
      conversationId: 'agent-lab',
    });
  }

  it('两个政策位由大纲上下文派生（Lab 不自己摆开关）', () => {
    expect(plan().packet.policy.outlineAllowed).toBe(true);
    expect(plan().packet.policy.extractionTurn).toBe(true);
  });

  it('提炼载荷与骨架原样冻进包里，candidates 不编空数组', () => {
    const { outline } = plan().packet;
    expect(outline?.topicId).toBe(TOPIC_ID);
    expect(outline?.extraction).toEqual({
      topicId: TOPIC_ID,
      sourceMessageIds: [LAB_SAMPLE_MESSAGE_ID],
    });
    expect(outline?.skeleton).toBe(skeleton);
    expect(outline?.candidates).toBeUndefined();
    expect(outline?.digest).toBeUndefined();
  });

  it('用户消息照生产提炼入口的措辞，样本原文嵌在里面', () => {
    expect(plan().packet.question).toBe(labExtractionText(SAMPLE));
    expect(plan().packet.question).toContain(SAMPLE);
    expect(plan().packet.question).toContain('请把这条回答提炼到画布');
  });

  it('环境线索走主题工作台那一档（生产的提炼入口都在主题里点）', () => {
    expect(plan().packet.environment).toMatchObject({
      kind: 'workspace',
      topicName: '余华的苦难叙事',
    });
  });

  it('编辑区那份 skill 文本真的替换掉了生产纪律段', () => {
    const edited = '提炼到大纲（实验版）：先只建一个章节，别的都不做。';
    const prompt = buildAgentSystemPrompt(plan().packet, {
      currentDateLine: '2026-08-19（周三）',
      softBookPreference: false,
      outlineSection: edited,
    });
    expect(prompt).toContain(edited);
    expect(prompt).not.toContain('第二步——提炼内容');
    // 不传即生产那一段（同一条管道，改的只是文本）
    const production = buildAgentSystemPrompt(plan().packet, {
      currentDateLine: '2026-08-19（周三）',
      softBookPreference: false,
    });
    expect(production).toContain(OUTLINE_WORKFLOW_SECTION.trim().split('\n')[0]);
  });
});
