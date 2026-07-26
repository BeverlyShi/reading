/**
 * researchPlanner.test.ts — 研究规划服务调用回路（BEV-363 P2）
 *
 * 模型调用全部走注入桩，不打网络。
 */
import { describe, it, expect, vi } from 'vitest';
import { createPlannerService } from '../research/plannerService';
import { buildPlannerPayload } from '../research/plannerPayload';
import { PAYLOAD_RESOURCES_MAX } from '../research/limits';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, bookRef } from '../protocol';
import type { PlannerContext, ResourceDescriptor } from '../protocol';
import type { PlannerInput } from '../services';
import type { ChatResult } from '../../llm/types';

const BOOK = bookRef('b1');

const PLAN = {
  planType: 'single',
  reasonCodes: ['single_factual_lookup'],
  questions: [{
    questionId: 'q1',
    question: '作者反对经验主义的理由',
    dependsOn: [],
    targetRefs: [BOOK],
    requiredSources: ['book'],
  }],
  initialActions: [{ actionId: 'a1', questionId: 'q1', source: 'book', query: '经验主义 批判' }],
};

const context: PlannerContext = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  task: {
    resolvedQuestion: '《规模》的作者为什么反对经验主义？',
    resolvedScope: [{ type: 'named_book', ref: BOOK, label: '规模' }],
    scopeStatus: 'resolved',
    scopeConfidence: 'high',
    sourceConstraint: { mode: 'book_only' },
    answerRequirements: [],
  },
  resources: [{ ref: BOOK, label: '规模', kind: 'book', availability: 'available' }],
  tools: ['book'],
  budget: { searchCalls: 12, readCalls: 6, timeMs: 120_000 },
};

function reply(content: string): ChatResult {
  return { content, finishReason: 'stop' };
}

function call(): PlannerInput {
  return {
    operationId: 'op-1',
    idempotencyKey: 'op-1',
    signal: new AbortController().signal,
    context,
    researchSessionId: 'task-1:research:0',
    allowedSources: ['book'],
  };
}

describe('createPlannerService', () => {
  it('解析被 markdown 围栏包住的 JSON，并补上代码持有的 schemaVersion 与会话 id', async () => {
    const complete = vi.fn().mockResolvedValue(
      reply('```json\n' + JSON.stringify({ ...PLAN, researchSessionId: '模型瞎写的' }) + '\n```'),
    );
    const plan = await createPlannerService({ complete }).plan(call());
    expect(plan.schemaVersion).toBe(AGENT_V2_SCHEMA_VERSION);
    expect(plan.researchSessionId).toBe('task-1:research:0');
    expect(plan.questions).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('系统提示与数据块各一条消息，且显式给出可引用资源与可用来源', async () => {
    const complete = vi.fn().mockResolvedValue(reply(JSON.stringify(PLAN)));
    await createPlannerService({ complete }).plan(call());
    const messages = complete.mock.calls[0][0];
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('研究规划模型');
    expect(messages[1].content).toContain('<resources>');
    expect(messages[1].content).toContain('<capabilities>');
    expect(messages[1].content).toContain(BOOK);
  });

  it('引用范围外资源的计划触发一次修复重试，重试成功即返回', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(reply(JSON.stringify({
        ...PLAN,
        questions: [{ ...PLAN.questions[0], targetRefs: [bookRef('不存在的书')] }],
      })))
      .mockResolvedValueOnce(reply(JSON.stringify(PLAN)));
    const plan = await createPlannerService({ complete }).plan(call());
    expect(plan.questions[0].targetRefs).toEqual([BOOK]);
    expect(complete).toHaveBeenCalledTimes(2);
    // 修复消息必须带上具体原因，否则模型只会再猜一次
    expect(complete.mock.calls[1][0].at(-1).content).toContain('outside the resolved scope');
  });

  it('要求不可用来源的计划同样走修复重试', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(reply(JSON.stringify({
        ...PLAN,
        questions: [{ ...PLAN.questions[0], requiredSources: ['web'] }],
      })))
      .mockResolvedValueOnce(reply(JSON.stringify(PLAN)));
    await createPlannerService({ complete }).plan(call());
    expect(complete.mock.calls[1][0].at(-1).content).toContain('unavailable sources');
  });

  it('二次仍非法则上抛 ProtocolValidationError，绝不静默裁剪成能跑的计划', async () => {
    const complete = vi.fn().mockResolvedValue(reply(JSON.stringify({ ...PLAN, initialActions: [] })));
    await expect(createPlannerService({ complete }).plan(call()))
      .rejects.toBeInstanceOf(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('模型输出不是 JSON 时也只重试一次', async () => {
    const complete = vi.fn().mockResolvedValue(reply('我先说说我的思路：'));
    await expect(createPlannerService({ complete }).plan(call()))
      .rejects.toBeInstanceOf(ProtocolValidationError);
    expect(complete).toHaveBeenCalledTimes(2);
  });
});

describe('buildPlannerPayload', () => {
  function resources(count: number, availability: ResourceDescriptor['availability'] = 'available') {
    return Array.from({ length: count }, (_, i): ResourceDescriptor => ({
      ref: bookRef(`b${i}`), label: `书 ${i}`, kind: 'book', availability,
    }));
  }

  it('资源不超限时原样按序列出', () => {
    const payload = buildPlannerPayload(
      { ...context, resources: resources(PAYLOAD_RESOURCES_MAX) }, ['book'],
    );
    expect(payload).toContain(bookRef('b0'));
    expect(payload).toContain(bookRef(`b${PAYLOAD_RESOURCES_MAX - 1}`));
    expect(payload).not.toContain('只列出其中');
  });

  it('资源超限时截断并说明——不说，模型会把「没列出来」当成「书库里没有」', () => {
    const payload = buildPlannerPayload(
      { ...context, resources: resources(PAYLOAD_RESOURCES_MAX + 5) }, ['book'],
    );
    expect(payload).toContain(`范围内共 ${PAYLOAD_RESOURCES_MAX + 5} 个资源`);
    expect(payload).toContain(`只列出其中 ${PAYLOAD_RESOURCES_MAX} 个`);
  });

  it('截断时可检索的留下：选中一本搜不了的书等于白烧一次动作', () => {
    const payload = buildPlannerPayload({
      ...context,
      resources: [
        ...resources(PAYLOAD_RESOURCES_MAX, 'unindexed'),
        { ref: bookRef('hit'), label: '唯一建好索引的书', kind: 'book', availability: 'available' },
      ],
    }, ['book']);
    expect(payload).toContain(bookRef('hit'));
  });

  it('label 过长时按 token 口径裁剪，不让一个书名吃掉整个清单', () => {
    const payload = buildPlannerPayload({
      ...context,
      resources: [{ ref: BOOK, label: '长'.repeat(400), kind: 'book', availability: 'available' }],
    }, ['book']);
    expect(payload).toContain('…');
    expect(payload).not.toContain('长'.repeat(400));
  });
});
