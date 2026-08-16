/**
 * outlineTools.test.ts — submit_canvas_change_plan 的结构化透传（大纲 2.0 · 阶段 4）
 *
 * 回执文案是给模型看的，结果卡是给用户看的，两者同一次调用里各走各的通道（同 import 的
 * importedBooks 先例）。这里钉的就是那条旁路：什么时候带卡、带的是不是本次变更、
 * 以及骨架读挂了要照常给回执——写入已经发生，为了一张卡把工具报成失败是本末倒置。
 */
import { describe, it, expect, vi } from 'vitest';
import { runSubmitChangePlan } from '../outlineTools';
import type { OutlineToolDeps } from '../outlineTools';
import type { ChangePlanResult } from '../../../canvas/changeSetExecutor';
import type { OutlineSkeleton } from '../../../canvas/outlineRead';

const SKELETON: OutlineSkeleton = {
  topicId: 't1',
  outlineVersion: 3,
  chapters: [
    {
      id: 'i1',
      title: '02 · 睡眠不足造成的损伤',
      nodes: [{ id: 'c1', kind: 'claim', text: '补觉无法完全逆转损伤', materials: 0, relations: 0 }],
    },
    { id: 'i2', title: '03 · 面向学习的睡眠策略', nodes: [] },
  ],
  inbox: [],
};

const ARGS = {
  topicId: 't1',
  basedOnVersion: 3,
  sourceMessageIds: ['m1'],
  operations: [{ op: 'move_node', targetId: 'c1', parentRef: 'i2', reason: '这条属于策略章' }],
};

const CTX = { topicId: 't1', conversationId: 'conv1', taskId: 'task1' };

function depsWith(result: ChangePlanResult, over: Partial<OutlineToolDeps> = {}): OutlineToolDeps {
  return {
    submitChangePlan: async () => result,
    loadSessionMessageIds: async () => ['m1'],
    loadOutlineSkeleton: async () => SKELETON,
    ...over,
  };
}

const result = (over: Partial<ChangePlanResult>): ChangePlanResult => ({
  planId: 'plan_x',
  status: 'awaiting_confirm',
  executed: [],
  pending: [{ seq: 0, op: 'move_node', risk: 'high', reason: '这条属于策略章', riskNote: '跨章节移动', targetId: 'c1' }],
  rejected: [],
  summary: '以下变更影响既有内容，等待确认',
  outlineVersion: 3,
  duplicate: false,
  ...over,
});

describe('submit_canvas_change_plan 的结果卡透传', () => {
  it('待确认：回执照旧给模型，结果卡带上当前位置 → 建议位置', async () => {
    const outcome = await runSubmitChangePlan(ARGS, CTX, depsWith(result({})));

    expect(outcome.toolMessageContent).toContain('状态=awaiting_confirm');
    expect(outcome.outlineChange?.planId).toBe('plan_x');
    expect(outcome.outlineChange?.status).toBe('awaiting_confirm');
    expect(outcome.outlineChange?.items[0]).toMatchObject({
      label: '移动节点',
      fromPosition: '02 · 睡眠不足造成的损伤',
      toPosition: '03 · 面向学习的睡眠策略',
      riskNote: '跨章节移动',
    });
  });

  it('已写入：结果卡按已执行档给分组摘要', async () => {
    const outcome = await runSubmitChangePlan(ARGS, CTX, depsWith(result({
      status: 'applied',
      executed: [{ seq: 0, op: 'move_node', risk: 'low', reason: 'r', riskNote: '', targetId: 'c1' }],
      pending: [],
      summary: '已更新大纲',
    })));

    expect(outcome.outlineChange?.status).toBe('applied');
    expect(outcome.outlineChange?.groups).toEqual([{ label: '移动节点', count: 1 }]);
  });

  it('整批驳回不带卡——那一档没有可展示、可操作的变更', async () => {
    const outcome = await runSubmitChangePlan(ARGS, CTX, depsWith(result({
      status: 'rejected',
      pending: [],
      rejected: [{ seq: null, op: null, code: 'version_conflict', message: '版本过期' }],
      summary: '本次没有写入任何内容',
    })));

    expect(outcome.toolMessageContent).toContain('被驳回');
    expect(outcome.outlineChange).toBeUndefined();
  });

  it('骨架读失败：回执照常返回，卡片降级但不缺席', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const outcome = await runSubmitChangePlan(ARGS, CTX, depsWith(result({}), {
      loadOutlineSkeleton: async () => { throw new Error('db down'); },
    }));

    expect(outcome.toolMessageContent).toContain('planId=plan_x');
    expect(outcome.outlineChange?.items[0].label).toBe('移动节点');
    warn.mockRestore();
  });

  it('参数不合法时既不提交也不出卡', async () => {
    const submit = vi.fn();
    const outcome = await runSubmitChangePlan(
      { ...ARGS, operations: [] }, CTX, depsWith(result({}), { submitChangePlan: submit }),
    );

    expect(submit).not.toHaveBeenCalled();
    expect(outcome.outlineChange).toBeUndefined();
  });
});
