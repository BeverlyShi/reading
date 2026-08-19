/**
 * outlineTools.test.ts — 大纲工具执行体的出参纪律
 *
 * 上半场 submit_canvas_change_plan 的结构化透传（大纲 2.0 · 阶段 4）：回执文案是给模型看的，
 * 结果卡是给用户看的，两者同一次调用里各走各的通道（同 import 的 importedBooks 先例）。
 * 这里钉的就是那条旁路：什么时候带卡、带的是不是本次变更、以及骨架读挂了要照常给回执——
 * 写入已经发生，为了一张卡把工具报成失败是本末倒置。
 *
 * 下半场 write_article（生成文章 批次B）：执行器不抛错，四种结局各翻成一句给模型看的话，
 * 每句都要说清「下一步做什么」，且都不许把文章内容带进对话。
 */
import { describe, it, expect, vi } from 'vitest';
import { runSubmitChangePlan, runWriteArticle } from '../outlineTools';
import type { OutlineToolDeps } from '../outlineTools';
import type { WriteArticleReceipt } from '../../../articleDraftService';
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

describe('write_article 的回执文案', () => {
  const receipt = (over: Partial<WriteArticleReceipt> = {}): WriteArticleReceipt => ({
    status: 'done', scopeLabel: '整份大纲', chars: 1800, ...over,
  });
  const depsFor = (r: WriteArticleReceipt): OutlineToolDeps => ({ writeArticle: async () => r });

  it('没有目标研究主题：拒绝，且不惊动执行器', async () => {
    const writeArticle = vi.fn();
    const outcome = await runWriteArticle({}, {}, { writeArticle });

    expect(outcome.toolMessageContent).toContain('outline_unavailable');
    expect(outcome.toolMessageContent).toContain('不要重复尝试');
    expect(writeArticle).not.toHaveBeenCalled();
  });

  it('未接入写作执行器：如实说不可用，不抛错', async () => {
    const outcome = await runWriteArticle({}, CTX, {});

    expect(outcome.toolMessageContent).toContain('未接入写作执行器');
    expect(outcome.evidence).toEqual([]);
  });

  it('成功：报范围与字数，明说会覆盖、不要复述全文', async () => {
    const outcome = await runWriteArticle({}, CTX, depsFor(receipt()));

    expect(outcome.toolMessageContent).toContain('整份大纲');
    expect(outcome.toolMessageContent).toContain('约 1800 字');
    expect(outcome.toolMessageContent).toContain('覆盖更新');
    expect(outcome.toolMessageContent).toContain('不要复述文章内容');
  });

  it('islandId 与写作指示原样透传，主题恒取本轮冻结的那一个', async () => {
    const writeArticle = vi.fn(async () => receipt({ scopeLabel: '第二章：策略' }));
    await runWriteArticle({ islandId: 'i2', instruction: '口语化一点' }, CTX, { writeArticle });

    expect(writeArticle).toHaveBeenCalledWith({
      topicId: 't1', islandId: 'i2', instruction: '口语化一点',
    });
  });

  it('空的 islandId / instruction 不透传（不传即整纲、即没有额外要求）', async () => {
    const writeArticle = vi.fn(async () => receipt());
    await runWriteArticle({ islandId: '  ', instruction: '' }, CTX, { writeArticle });

    expect(writeArticle).toHaveBeenCalledWith({ topicId: 't1' });
  });

  it('空范围：告诉模型可能抄错 id，或这一章还没内容', async () => {
    const outcome = await runWriteArticle(
      { islandId: 'i9' }, CTX, depsFor(receipt({ status: 'empty_scope', scopeLabel: '所选章节', chars: 0 })),
    );

    expect(outcome.toolMessageContent).toContain('还没有观点');
    expect(outcome.toolMessageContent).toContain('核对');
    expect(outcome.toolMessageContent).toContain('如实说明');
  });

  it('用户中途停止：半篇保留在画布上，不自动重来', async () => {
    const outcome = await runWriteArticle(
      {}, CTX, depsFor(receipt({ status: 'aborted', chars: 320 })),
    );

    expect(outcome.toolMessageContent).toContain('用户中途停止');
    expect(outcome.toolMessageContent).toContain('保留在画布');
    expect(outcome.toolMessageContent).toContain('不要自动重来');
  });

  it('失败：带上原因，并劝阻立即原样重试', async () => {
    const outcome = await runWriteArticle(
      {}, CTX, depsFor(receipt({ status: 'error', chars: 0, errorMessage: '模型超时' })),
    );

    expect(outcome.toolMessageContent).toContain('模型超时');
    expect(outcome.toolMessageContent).toContain('不要立即原样重试');
  });
});
