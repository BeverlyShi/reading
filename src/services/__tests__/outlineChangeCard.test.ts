/**
 * outlineChangeCard.test.ts — 变更回执 → 结果卡载荷（大纲 2.0 · 阶段 4）
 *
 * 这层是「把 id 翻成人话」的唯一一处，卡片还要随消息落库长期存着，所以钉的是**内容**：
 * 分组计数、操作对象、三种预览（位置 / 前后差异 / 被删内容），以及两条不出卡的边界
 * （整批驳回、零操作）。骨架读不到时必须降级而不是崩——写入已经发生了。
 */
import { describe, it, expect } from 'vitest';
import { buildOutlineChangeCard } from '../canvas/changeCard';
import type { CanvasChangePlan } from '../canvas/changePlan';
import type { ChangeOpOutcome, ChangePlanResult } from '../canvas/changeSetExecutor';
import type { OutlineSkeleton } from '../canvas/outlineRead';

const SKELETON: OutlineSkeleton = {
  topicId: 't1',
  outlineVersion: 3,
  chapters: [
    {
      id: 'i1',
      title: '02 · 睡眠不足造成的损伤',
      nodes: [
        { id: 'c1', kind: 'claim', text: '一次周末补觉无法完全逆转长期睡眠限制', materials: 2, relations: 1 },
        { id: 'c2', kind: 'question', text: '补觉对记忆巩固还有多少作用？', materials: 0, relations: 0 },
      ],
    },
    { id: 'i2', title: '03 · 面向学习的睡眠策略', nodes: [] },
  ],
  inbox: [{ id: 'c9', kind: 'claim', text: '还没安家的一条观点', materials: 0, relations: 0 }],
};

const outcome = (over: Partial<ChangeOpOutcome> & { seq: number; op: ChangeOpOutcome['op'] }): ChangeOpOutcome => ({
  risk: 'low',
  reason: '理由',
  riskNote: '',
  ...over,
});

const result = (over: Partial<ChangePlanResult>): ChangePlanResult => ({
  planId: 'plan_x',
  status: 'applied',
  executed: [],
  pending: [],
  rejected: [],
  summary: '已更新大纲',
  outlineVersion: 4,
  duplicate: false,
  ...over,
});

describe('结果卡载荷 · 已直接执行档', () => {
  const plan: CanvasChangePlan = {
    topicId: 't1',
    basedOnVersion: 3,
    sourceMessageIds: ['m1'],
    operations: [
      { op: 'create_claim', ref: 'n1', parentRef: 'i2', content: { text: '午睡不能替代夜间深睡' }, reason: '本轮结论' },
      { op: 'create_claim', ref: 'n2', parentRef: 'i2', content: { text: '固定起床时间比固定入睡更有效' }, reason: '本轮结论' },
      { op: 'append_material', ref: 'm1', parentRef: 'n1', content: { text: '实验组连续两周…' }, reason: '补证据' },
    ],
  };

  it('按操作类型分组计数，对象直接落成中文陈述', () => {
    const card = buildOutlineChangeCard(plan, result({
      executed: [
        outcome({ seq: 0, op: 'create_claim', createdId: 'new1' }),
        outcome({ seq: 1, op: 'create_claim', createdId: 'new2' }),
        outcome({ seq: 2, op: 'append_material', createdId: 'mat1' }),
      ],
    }), SKELETON)!;

    expect(card.status).toBe('applied');
    expect(card.planId).toBe('plan_x');
    expect(card.topicId).toBe('t1');
    expect(card.groups).toEqual([{ label: '新增观点', count: 2 }, { label: '补充材料', count: 1 }]);
    expect(card.items.map(i => i.target)).toEqual([
      '午睡不能替代夜间深睡', '固定起床时间比固定入睡更有效', '实验组连续两周…',
    ]);
  });

  it('材料只装在积木里（无纯文本）时，对象与预览取积木主题标题', () => {
    const blockPlan: CanvasChangePlan = {
      ...plan,
      operations: [
        {
          op: 'append_material', ref: 'm1', parentRef: 'n1', reason: '补证据',
          content: { block: { type: 'list', title: '兴奋剂—镇静剂循环', items: ['白天咖啡因提神', '夜间酒精助眠'] } },
        },
        {
          op: 'rewrite_material', targetId: 'mat9', reason: '改写',
          content: { block: { type: 'text', title: '读者立场', content: '不要求放慢脚步' } },
        },
      ],
    };
    const card = buildOutlineChangeCard(blockPlan, result({
      executed: [
        outcome({ seq: 0, op: 'append_material', createdId: 'mat1' }),
        outcome({ seq: 1, op: 'rewrite_material', targetId: 'mat9' }),
      ],
    }), SKELETON)!;
    expect(card.items[0].target).toBe('兴奋剂—镇静剂循环');
    expect(card.items[1].after).toBe('读者立场');
  });

  it('骨架读不到也要出卡（写入已经发生），只是对象退化成兜底文案', () => {
    const card = buildOutlineChangeCard(
      { ...plan, operations: [{ op: 'rewrite_node', targetId: 'c1', content: { text: '新陈述' }, reason: 'r' }] },
      result({ executed: [outcome({ seq: 0, op: 'rewrite_node', targetId: 'c1' })] }),
      null,
    )!;
    expect(card.items[0].label).toBe('改写陈述');
    expect(card.items[0].before).toBe('（已不在大纲里）');
  });
});

describe('结果卡载荷 · 待确认档的内联预览', () => {
  const plan: CanvasChangePlan = {
    topicId: 't1',
    basedOnVersion: 3,
    sourceMessageIds: ['m1'],
    operations: [
      { op: 'move_node', targetId: 'c1', parentRef: 'i2', reason: '这条属于策略章', },
      { op: 'rewrite_node', targetId: 'c1', content: { text: '补觉只能追回部分损伤' }, reason: '陈述更准确' },
      { op: 'delete_node', targetId: 'c2', reason: '这个问题已被回答' },
      { op: 'convert_node_kind', targetId: 'c2', content: { nodeKind: 'claim' }, reason: '已有结论' },
      { op: 'move_to_inbox', targetId: 'c1', reason: '暂时放一放' },
    ],
  };
  const card = buildOutlineChangeCard(plan, result({
    status: 'awaiting_confirm',
    summary: '以下变更影响既有内容，等待确认',
    pending: [
      outcome({ seq: 0, op: 'move_node', targetId: 'c1', risk: 'high', reason: '这条属于策略章', riskNote: '跨章节移动' }),
      outcome({ seq: 1, op: 'rewrite_node', targetId: 'c1', risk: 'high' }),
      outcome({ seq: 2, op: 'delete_node', targetId: 'c2', risk: 'high' }),
      outcome({ seq: 3, op: 'convert_node_kind', targetId: 'c2', risk: 'high' }),
      outcome({ seq: 4, op: 'move_to_inbox', targetId: 'c1', risk: 'high' }),
    ],
  }), SKELETON)!;

  it('移动类：当前位置 → 建议位置，都用章节名说话', () => {
    expect(card.items[0].fromPosition).toBe('02 · 睡眠不足造成的损伤');
    expect(card.items[0].toPosition).toBe('03 · 面向学习的睡眠策略');
    expect(card.items[0].riskNote).toBe('跨章节移动');
    expect(card.items[0].reason).toBe('这条属于策略章');
  });

  it('改写类：改动前取当前陈述，改动后取计划里的新句子', () => {
    expect(card.items[1].before).toBe('一次周末补觉无法完全逆转长期睡眠限制');
    expect(card.items[1].after).toBe('补觉只能追回部分损伤');
  });

  it('删除类：把将被删掉的完整内容与材料条数写清', () => {
    expect(card.items[2].removed).toBe('补觉对记忆巩固还有多少作用？');
    expect(card.items[2].target).toBe('补觉对记忆巩固还有多少作用？');
  });

  it('形态转换：问题 → 观点', () => {
    expect(card.items[3].before).toBe('问题');
    expect(card.items[3].after).toBe('观点');
  });

  it('移入待整理区：建议位置就是待整理区', () => {
    expect(card.items[4].toPosition).toBe('待整理区');
  });

  it('删除带材料的观点时报出材料条数（撤销回来的是整份）', () => {
    const one = buildOutlineChangeCard(
      { ...plan, operations: [{ op: 'delete_node', targetId: 'c1', reason: 'r' }] },
      result({ status: 'awaiting_confirm', pending: [outcome({ seq: 0, op: 'delete_node', targetId: 'c1', risk: 'high' })] }),
      SKELETON,
    )!;
    expect(one.items[0].removed).toBe('一次周末补觉无法完全逆转长期睡眠限制（连同 2 条材料）');
  });

  it('挂到计划内新建的章节下时，建议位置说那个新章节', () => {
    const withNewChapter = buildOutlineChangeCard({
      ...plan,
      operations: [
        { op: 'create_chapter', ref: 'ch1', content: { text: '04 · 恢复策略' }, reason: '新开一章' },
        { op: 'move_node', targetId: 'c1', parentRef: 'ch1', reason: '归到新章' },
      ],
    }, result({
      status: 'awaiting_confirm',
      pending: [
        outcome({ seq: 0, op: 'create_chapter' }),
        outcome({ seq: 1, op: 'move_node', targetId: 'c1', risk: 'high' }),
      ],
    }), SKELETON)!;
    expect(withNewChapter.items[1].toPosition).toBe('新建章节「04 · 恢复策略」');
  });
});

describe('结果卡载荷 · 不出卡的两条边界', () => {
  const plan: CanvasChangePlan = {
    topicId: 't1', basedOnVersion: 3, sourceMessageIds: [],
    operations: [{ op: 'create_claim', ref: 'n1', parentRef: 'i1', content: { text: 'x' }, reason: 'r' }],
  };

  it('整批驳回不出卡——那是模型在对话里自己解释的事', () => {
    expect(buildOutlineChangeCard(plan, result({
      status: 'rejected',
      rejected: [{ seq: null, op: null, code: 'version_conflict', message: '版本过期' }],
      summary: '本次没有写入任何内容',
    }), SKELETON)).toBeNull();
  });

  it('一条操作都没有的回执不出卡', () => {
    expect(buildOutlineChangeCard(plan, result({}), SKELETON)).toBeNull();
  });

  it('已撤销的重复提交不出卡（没有任何可操作的东西）', () => {
    expect(buildOutlineChangeCard(plan, result({
      status: 'rolled_back',
      executed: [outcome({ seq: 0, op: 'create_claim' })],
      duplicate: true,
    }), SKELETON)).toBeNull();
  });
});
