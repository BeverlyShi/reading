/**
 * canvasChangePlan.test.ts — 大纲 2.0 阶段 2b：计划指纹、校验器、风险重算（纯函数，零 IO）
 *
 * 验证：
 *   AC-指纹：同一份计划恒等、键序与空白无关；内容或版本一变指纹就变
 *   AC-风险：4.4 的每条规则各钉一个用例（新增低、删改高、跨章高、影响面 ≥3 高、
 *            用户手改过的章名高、后代计入影响面）
 *   AC-校验：删带子节点、挂到自己后代下、关系类型缺失等结构问题被驳回
 */

import { describe, it, expect } from 'vitest';

import { normalizeChangePlan, planIdOf, type CanvasChangePlan } from '../canvas/changePlan';
import { recomputePlanRisk } from '../canvas/changePlanRisk';
import { validateChangePlan } from '../canvas/changePlanValidate';
import type { OutlineSnapshot } from '../canvas/changeSetStore';
import type { CanvasCluster, CanvasIsland, CanvasMaterial } from '../canvas/types';

const TOPIC = 'prj-1';

const island = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: null, projectId: TOPIC, title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, orderIndex: 1000, kind: 'chapter', createdAt: 1, ...over,
});

const cluster = (id: string, islandId: string | null, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: null, projectId: TOPIC, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId, nodeKind: 'claim',
  positionX: 0, positionY: 0, positionLocked: false, sortKey: 1000, createdAt: 1, ...over,
});

/** 两章：ch1 有 a（下挂 a1、a2）与 b；ch2 有 c。 */
const snapshot = (over: Partial<OutlineSnapshot> = {}): OutlineSnapshot => ({
  topicId: TOPIC,
  outlineVersion: 3,
  islands: [island('ch1'), island('ch2')],
  clusters: [
    cluster('a', 'ch1'),
    cluster('a1', null, { parentClusterId: 'a' }),
    cluster('a2', null, { parentClusterId: 'a' }),
    cluster('b', 'ch1'),
    cluster('c', 'ch2'),
  ],
  nodes: [],
  materials: [],
  ...over,
});

const mat = (id: string, clusterId: string, over: Partial<CanvasMaterial> = {}): CanvasMaterial => ({
  id, clusterId, content: `材料 ${id}`, role: null, sourceMessageId: null,
  origin: 'ai', orderIndex: 1000, createdAt: 1, ...over,
});

const plan = (operations: CanvasChangePlan['operations'], over: Partial<CanvasChangePlan> = {}): CanvasChangePlan => ({
  topicId: TOPIC, basedOnVersion: 3, sourceMessageIds: ['m1'], operations, ...over,
});

const validate = (p: CanvasChangePlan, snap = snapshot()) =>
  validateChangePlan(normalizeChangePlan(p), snap, { sessionMessageIds: ['m1', 'm2'] });

const risk = (p: CanvasChangePlan, snap = snapshot()) => {
  const normalized = normalizeChangePlan(p);
  const validation = validateChangePlan(normalized, snap, { sessionMessageIds: ['m1', 'm2'] });
  return recomputePlanRisk(normalized, snap, validation.refKinds);
};

describe('planId 指纹', () => {
  const base = plan([{ op: 'create_claim', ref: 'c1', parentRef: 'ch1', content: { text: '一句判断' }, reason: '新增' }]);

  it('AC-同一份计划恒等；键序与空白不影响指纹', () => {
    const reordered: CanvasChangePlan = {
      basedOnVersion: 3,
      sourceMessageIds: ['m1'],
      topicId: TOPIC,
      operations: [{ reason: '新增', content: { text: '  一句判断  ' }, parentRef: 'ch1', ref: 'c1', op: 'create_claim' }],
    };
    expect(planIdOf(base)).toBe(planIdOf(reordered));
    expect(planIdOf(base)).toMatch(/^plan_[0-9a-f]+$/);
  });

  it('AC-内容或依据版本一变，指纹就变', () => {
    expect(planIdOf({ ...base, basedOnVersion: 4 })).not.toBe(planIdOf(base));
    expect(planIdOf(plan([{ ...base.operations[0], content: { text: '另一句' } }]))).not.toBe(planIdOf(base));
  });
});

describe('风险重算（PRD 4.4）', () => {
  it('AC-新增章节 / 观点 / 材料 / 关系恒低风险', () => {
    const verdict = risk(plan([
      { op: 'create_chapter', ref: 'ch3', content: { text: '新章' }, reason: '新分题' },
      { op: 'create_claim', ref: 'c1', parentRef: 'ch3', content: { text: '一句判断' }, reason: '新增' },
      { op: 'append_material', ref: 'm1', parentRef: 'a', content: { text: '一条材料' }, reason: '补材料' },
      { op: 'create_relationship', ref: 'e1', parentRef: 'a', content: { toRef: 'b', relationType: 'supports' }, reason: '两者相互支撑' },
    ]));
    expect(verdict.overall).toBe('low');
    expect(verdict.ops.every(o => o.risk === 'low')).toBe(true);
  });

  it('AC-删除 / 改写 / 观点问题转换 / 融合材料恒高风险', () => {
    const highs = [
      { op: 'delete_node' as const, targetId: 'b', reason: '无关' },
      { op: 'rewrite_node' as const, targetId: 'b', content: { text: '改后' }, reason: '不是判断句' },
      { op: 'convert_node_kind' as const, targetId: 'b', content: { nodeKind: 'question' as const }, reason: '其实没结论' },
    ];
    for (const operation of highs) {
      const verdict = risk(plan([operation]));
      expect(verdict.overall).toBe('high');
      expect(verdict.ops[0].note).toContain('确认');
    }
  });

  it('AC-跨章节移动既有节点 → 高；同章内两个以内 → 低', () => {
    expect(risk(plan([{ op: 'move_node', targetId: 'c', parentRef: 'ch1', reason: '归到第一章' }])).overall).toBe('high');
    expect(risk(plan([{ op: 'move_node', targetId: 'b', parentRef: 'ch1', reason: '章内挪一下' }])).overall).toBe('low');
    // 移入待整理区：本主题还没有 inbox 岛时由校验器拦；有 inbox 岛则是跨章移动 → 高
    const withInbox = snapshot({ islands: [island('ch1'), island('ch2'), island('inbox', { kind: 'inbox' })] });
    expect(risk(plan([{ op: 'move_to_inbox', targetId: 'b', reason: '暂时放不安全的位置' }]), withInbox).overall).toBe('high');
  });

  it('AC-一次动到三个及以上既有节点的结构 → 全部升高风险', () => {
    const verdict = risk(plan([
      { op: 'reorder_node', targetId: 'b', reason: '调序' },
      { op: 'reorder_node', targetId: 'c', reason: '调序' },
      { op: 'reorder_node', targetId: 'a1', reason: '调序' },
    ]));
    expect(verdict.impactedNodeIds).toHaveLength(3);
    expect(verdict.overall).toBe('high');
    expect(verdict.ops[0].note).toContain('3 个既有节点');
  });

  it('AC-移动父节点时后代全部计入影响面', () => {
    // a 只有一条 move，但它带着 a1 / a2 两个后代 → 影响面 3 个，超过门槛
    const verdict = risk(plan([{ op: 'move_node', targetId: 'a', parentRef: 'b', reason: '挂到 b 下' }]));
    expect(verdict.impactedNodeIds.sort()).toEqual(['a', 'a1', 'a2']);
    expect(verdict.overall).toBe('high');
  });

  it('AC-动材料看这条材料是不是用户的：用户材料高风险，AI 材料低风险', () => {
    const snap = snapshot({
      materials: [mat('m-user', 'b', { origin: 'user-edited' }), mat('m-ai', 'b')],
    });
    const user = risk(plan([{ op: 'rewrite_material', targetId: 'm-user', content: { text: '重写' }, reason: '重新综合' }]), snap);
    expect(user.overall).toBe('high');
    expect(user.ops[0].note).toContain('用户');
    const ai = risk(plan([{ op: 'move_material', targetId: 'm-ai', parentRef: 'a1', reason: '叶子展开，材料下沉' }]), snap);
    expect(ai.overall).toBe('low');
  });

  it('AC-跨节点融合看被融的每一条：全是 AI 材料 → 低；带一条用户材料 → 高', () => {
    const block = { type: 'text', title: '融合后的主题', content: '重新综合后的叙事' };
    const snap = snapshot({
      materials: [mat('m-ai1', 'a1'), mat('m-ai2', 'b'), mat('m-user', 'c', { origin: 'user' })],
    });
    const fuse = (materialIds: string[]) => risk(plan([{
      op: 'fuse_materials', parentRef: 'b', content: { materialIds, block }, reason: '融合',
    }]), snap);

    expect(fuse(['m-ai1', 'm-ai2']).overall).toBe('low');
    const withUser = fuse(['m-ai1', 'm-user']);
    expect(withUser.overall).toBe('high');
    expect(withUser.ops[0].note).toContain('用户');
  });

  it('AC-用户手改过的章节标题不得静默覆盖', () => {
    const locked = snapshot({ islands: [island('ch1', { titleLocked: true }), island('ch2')] });
    expect(risk(plan([{ op: 'rename_chapter', targetId: 'ch1', content: { text: '新章名' }, reason: '更贴切' }]), locked).overall).toBe('high');
    expect(risk(plan([{ op: 'rename_chapter', targetId: 'ch2', content: { text: '新章名' }, reason: '更贴切' }])).overall).toBe('low');
  });
});

describe('校验器', () => {
  it('AC-版本一致、引用闭合的计划整批通过', () => {
    const result = validate(plan([
      { op: 'create_chapter', ref: 'ch3', content: { text: '新章' }, reason: '新分题' },
      { op: 'create_claim', ref: 'c1', parentRef: 'ch3', content: { text: '一句判断' }, reason: '新增' },
      { op: 'append_material', ref: 'm1', parentRef: 'c1', content: { text: '材料' }, reason: '补材料' },
    ]));
    expect(result.ok).toBe(true);
    expect([...result.refKinds.entries()]).toEqual([['ch3', 'island'], ['c1', 'cluster'], ['m1', 'material']]);
  });

  it('AC-删带子节点的节点被驳回', () => {
    const result = validate(plan([{ op: 'delete_node', targetId: 'a', reason: '整支不要了' }]));
    expect(result.ok).toBe(false);
    expect(result.rejections[0].message).toContain('子节点');
  });

  it('AC-挂到自己的后代下会成环，驳回', () => {
    const result = validate(plan([{ op: 'move_node', targetId: 'a', parentRef: 'a1', reason: '挂到自己孩子下' }]));
    expect(result.rejections.map(r => r.code)).toContain('cycle');
  });

  it('AC-缺理由、缺必填内容、关系类型非法一次全列出来', () => {
    const result = validate(plan([
      { op: 'create_claim', ref: 'c1', parentRef: 'ch1', content: { text: '' }, reason: '' },
      { op: 'create_relationship', ref: 'e1', parentRef: 'a', content: { toRef: 'b' }, reason: '缺类型' },
    ]));
    const codes = result.rejections.map(r => r.code);
    expect(codes).toContain('missing_reason');
    expect(codes).toContain('missing_field');
    expect(result.rejections.length).toBeGreaterThanOrEqual(3);
  });

  it('AC-移动 / 改写材料：材料不存在、目的地不是节点、正文为空都驳回', () => {
    const snap = snapshot({ materials: [mat('m1', 'b')] });
    const result = validate(plan([
      { op: 'move_material', targetId: 'm-不存在', parentRef: 'a1', reason: '搬走' },
      { op: 'move_material', targetId: 'm1', parentRef: 'ch1', reason: '搬到章上' },
      { op: 'rewrite_material', targetId: 'm1', content: { text: '' }, reason: '重新综合' },
    ]), snap);
    const codes = result.rejections.map(r => r.code);
    expect(codes).toContain('target_not_found');
    expect(codes).toContain('ref_kind_mismatch');
    expect(codes).toContain('missing_field');
  });

  it('AC-材料内容：只给积木也算给了内容；结构填坏不驳回；两处都空才驳回', () => {
    const snap = snapshot({ materials: [mat('m1', 'b')] });
    // 只给积木、不给 text：放行（正文由积木压平生成）
    expect(validate(plan([{
      op: 'append_material', ref: 'x1', parentRef: 'b',
      content: { block: { type: 'list', title: '三连症的表现', items: ['注意力涣散', '情绪易激惹'] } },
      reason: '补材料',
    }]), snap).ok).toBe(true);

    // 积木结构填坏（对比表缺表头）但仍有文字可用：降级为文本积木，不驳回
    expect(validate(plan([{
      op: 'rewrite_material', targetId: 'm1',
      content: { block: { type: 'table', title: '缺表头', rows: [['a', 'b']] } },
      reason: '重新综合',
    }]), snap).ok).toBe(true);

    // 正文与积木都拿不出一个字：这条操作没内容可写，按缺字段驳回
    const empty = validate(plan([{
      op: 'append_material', ref: 'x2', parentRef: 'b',
      content: { block: { type: 'list', title: '空清单', items: [] } },
      reason: '补材料',
    }]), snap);
    expect(empty.rejections.map(r => r.code)).toContain('missing_field');
  });

  it('AC-融合材料：跨观点的材料不许融合', () => {
    const snap = snapshot({
      materials: [
        { id: 'm1', clusterId: 'a', content: '甲', role: null, sourceMessageId: null, orderIndex: 1000, createdAt: 1 },
        { id: 'm2', clusterId: 'b', content: '乙', role: null, sourceMessageId: null, orderIndex: 1000, createdAt: 2 },
      ],
    });
    const result = validate(plan([
      { op: 'merge_materials', content: { materialIds: ['m1', 'm2'] }, reason: '看起来重复' },
    ]), snap);
    expect(result.ok).toBe(false);
    expect(result.rejections[0].message).toContain('分属不同观点');
  });

  it('AC-跨节点融合材料：fuse_materials 允许材料分属不同观点', () => {
    const snap = snapshot({ materials: [mat('m-a1', 'a1'), mat('m-b', 'b')] });
    const result = validate(plan([{
      op: 'fuse_materials',
      targetId: 'm-b',
      parentRef: 'b',
      content: {
        materialIds: ['m-a1', 'm-b'],
        block: { type: 'text', title: '融合后的主题', content: '两条材料重新综合后的一段叙事' },
      },
      reason: '两边讲的是同一个主题，融合成一条',
    }]), snap);
    expect(result.rejections).toEqual([]);
  });

  it('AC-跨节点融合材料：少于两条 / 材料不存在 / 承接者不在名单里 / 缺落点 / 没给融合内容都驳回', () => {
    const snap = snapshot({ materials: [mat('m-a1', 'a1'), mat('m-b', 'b')] });
    const block = { type: 'text', title: '融合后的主题', content: '重新综合后的叙事' };
    const fuse = (over: Partial<CanvasChangePlan['operations'][number]>) => validate(plan([{
      op: 'fuse_materials',
      parentRef: 'b',
      content: { materialIds: ['m-a1', 'm-b'], block },
      reason: '融合',
      ...over,
    }]), snap);

    expect(fuse({ content: { materialIds: ['m-b'], block } }).rejections.map(r => r.code))
      .toContain('missing_field');
    expect(fuse({ content: { materialIds: ['m-a1', 'm-nope'], block } }).rejections.map(r => r.code))
      .toContain('target_not_found');
    expect(fuse({ targetId: 'm-b-not-listed' }).rejections.map(r => r.code)).toContain('invalid_value');
    expect(fuse({ targetId: 'm-a1', content: { materialIds: ['m-b'], block } }).ok).toBe(false);
    expect(fuse({ parentRef: undefined }).rejections.map(r => r.code)).toContain('missing_field');
    // 融合必须给出重新综合后的内容：不像去重那样退回拼接原文
    const noContent = fuse({ content: { materialIds: ['m-a1', 'm-b'] } });
    expect(noContent.rejections.map(r => r.code)).toContain('missing_field');
    expect(noContent.rejections.some(r => r.message.includes('拼起来'))).toBe(true);
  });
});

/**
 * 结构纪律（8/16 规则 4.2 / 4.5）：岛内最多两层节点、材料只挂叶子。
 * 增量口径——只追究本计划触及的节点，存量的超深树与非叶子材料不追溯。
 */
describe('校验器 · 层数与叶子规则', () => {
  it('AC-新建节点挂到二级节点下会产生第三层，驳回', () => {
    const result = validate(plan([
      { op: 'create_claim', ref: 'n1', parentRef: 'a1', content: { text: '再深一层' }, reason: '细化' },
    ]));
    expect(result.rejections.map(r => r.code)).toContain('depth_exceeded');
    expect(result.rejections[0].message).toContain('第 3 层');
  });

  it('AC-移动节点连同它的子树一起算高度：把带子节点的 a 挂到 b 下超限', () => {
    const result = validate(plan([{ op: 'move_node', targetId: 'a', parentRef: 'b', reason: '归到 b 下' }]));
    expect(result.rejections.map(r => r.code)).toContain('depth_exceeded');
    // 同一棵子树挂到章下就是合法的（a 回到第一层、a1/a2 第二层）
    expect(validate(plan([{ op: 'move_node', targetId: 'a', parentRef: 'ch2', reason: '归到第二章' }])).ok).toBe(true);
  });

  it('AC-给带子节点的父节点补材料，驳回', () => {
    const result = validate(plan([
      { op: 'append_material', ref: 'm1', parentRef: 'a', content: { text: '一条材料' }, reason: '补材料' },
    ]));
    expect(result.rejections.map(r => r.code)).toContain('material_on_branch');
    expect(result.rejections[0].message).toContain('叶子');
  });

  it('AC-展开带材料的叶子：同一份计划里迁移了旧材料才放行', () => {
    const snap = snapshot({ materials: [mat('m-b', 'b')] });
    const expand: CanvasChangePlan['operations'] = [
      { op: 'create_claim', ref: 'n1', parentRef: 'b', content: { text: '第一个子模块' }, reason: '展开' },
      { op: 'create_claim', ref: 'n2', parentRef: 'b', content: { text: '第二个子模块' }, reason: '展开' },
      { op: 'append_material', ref: 'm-new', parentRef: 'n2', content: { text: '本次新增的材料' }, reason: '补材料' },
    ];

    const orphaned = validate(plan(expand), snap);
    expect(orphaned.ok).toBe(false);
    expect(orphaned.rejections[0].code).toBe('material_on_branch');
    expect(orphaned.rejections[0].message).toContain('move_material');

    const migrated = validate(plan([
      ...expand,
      { op: 'move_material', targetId: 'm-b', parentRef: 'n1', reason: '旧材料下沉到新叶子' },
    ]), snap);
    expect(migrated.rejections).toEqual([]);
  });

  it('AC-融合把材料从叶子上带走：同一份计划里这个叶子挂上子节点也不算违规', () => {
    const snap = snapshot({ materials: [mat('m-b', 'b'), mat('m-c', 'c')] });
    const result = validate(plan([
      { op: 'create_claim', ref: 'n1', parentRef: 'b', content: { text: '第一个子模块' }, reason: '展开' },
      { op: 'create_claim', ref: 'n2', parentRef: 'b', content: { text: '第二个子模块' }, reason: '展开' },
      {
        op: 'fuse_materials', targetId: 'm-b', parentRef: 'n1',
        content: {
          materialIds: ['m-b', 'm-c'],
          block: { type: 'text', title: '融合后的主题', content: '两条旧材料重新综合' },
        },
        reason: '两条讲同一个主题，融合后落到新叶子上',
      },
    ]), snap);
    // b 的材料被融走 → 它成为父节点也不报 material_on_branch；c 也不再挂着那条
    expect(result.rejections).toEqual([]);
  });

  it('AC-增量口径：没被本计划碰到的存量违规不追溯', () => {
    // a 是既有的非叶子却挂着材料（存量脏数据），本次只在别处补材料 → 照样放行
    const snap = snapshot({ materials: [mat('m-a', 'a')] });
    const result = validate(plan([
      { op: 'append_material', ref: 'm1', parentRef: 'a1', content: { text: '挂在叶子上' }, reason: '补材料' },
    ]), snap);
    expect(result.ok).toBe(true);
  });
});
