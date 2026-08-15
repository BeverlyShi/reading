/**
 * outlineExtractEvalSet.test.ts — 「提炼到大纲」样例集的确定性断言（大纲 2.0 · 阶段 3a）
 *
 * **不调模型**。样例集里的 expectedPlan 是「一份合格回答」的参照答案，这里拿它对确定性系统
 * 跑一遍，钉住三件事：
 *   1. 六个分支（建章 / 新建 / 并入 / 子话题 / 上位概念 / 待整理区）在新协议下都写得出来，
 *      且能整批过校验——预期分支表如果与协议对不上，是协议或分支表要改，别等跑真模型才发现；
 *   2. 风险重算与 PRD 4.4 一致：新增恒低、把带后代的既有观点挪到新建节点下必须转待确认；
 *   3. 风险清单点名的「预算见底时仍能提交」——护栏收口必须给提交工具留最后一次机会。
 *
 * 跑真模型的对拍（同一批材料喂 OUTLINE_COMBINED_PROMPT 看分支判对没有）留在 Agent Lab，
 * 不进 CI：CI 里的测试必须自足，不依赖 key、不依赖网络。
 */

import { describe, it, expect } from 'vitest';

import { createAgentGuards } from '../../agentV2/agent/guards';
import { DEFAULT_AGENT_LIMITS } from '../../agentV2/agent/limits';
import { READ_OUTLINE, SUBMIT_CANVAS_CHANGE_PLAN } from '../../agentV2/agent/tools';
import { normalizeChangePlan } from '../../canvas/changePlan';
import { recomputePlanRisk } from '../../canvas/changePlanRisk';
import { validateChangePlan } from '../../canvas/changePlanValidate';
import {
  BRANCH_OPS, OUTLINE_EVAL_SESSION_MESSAGE_IDS, OUTLINE_EVAL_SNAPSHOT, OUTLINE_EXTRACT_SAMPLES,
  planOf, type OutlineExtractSample,
} from '../outlineExtractEvalSet';
import { OUTLINE_COMBINED_PROMPT } from '../outlineExtractPrompt';

const validate = (sample: OutlineExtractSample) => validateChangePlan(
  normalizeChangePlan(planOf(sample)),
  OUTLINE_EVAL_SNAPSHOT,
  { sessionMessageIds: OUTLINE_EVAL_SESSION_MESSAGE_IDS },
);

const risk = (sample: OutlineExtractSample) => {
  const plan = normalizeChangePlan(planOf(sample));
  const validation = validateChangePlan(
    plan, OUTLINE_EVAL_SNAPSHOT, { sessionMessageIds: OUTLINE_EVAL_SESSION_MESSAGE_IDS },
  );
  return recomputePlanRisk(plan, OUTLINE_EVAL_SNAPSHOT, validation.refKinds);
};

describe('六组样例的预期计划（新协议口径）', () => {
  it.each(OUTLINE_EXTRACT_SAMPLES.map(sample => [sample.id, sample] as const))(
    '%s 整批过校验，且操作组合与分支口径表一致',
    (_id, sample) => {
      const validation = validate(sample);
      expect(validation.rejections).toEqual([]);
      expect(validation.ok).toBe(true);
      expect(sample.expectedPlan.map(op => op.op)).toEqual(BRANCH_OPS[sample.branch]);
    },
  );

  it.each(OUTLINE_EXTRACT_SAMPLES.map(sample => [sample.id, sample] as const))(
    '%s 的整批风险与预期一致',
    (_id, sample) => {
      expect(risk(sample).overall).toBe(sample.expectedRisk);
    },
  );

  it('AC-四类分支各有至少一例（新建 / 并入 / 建章 / 待整理区）', () => {
    const branches = new Set(OUTLINE_EXTRACT_SAMPLES.map(sample => sample.branch));
    expect(branches).toContain('new_chapter');
    expect(branches).toContain('merge_into');
    expect(branches).toContain('inbox');
    // 「新建观点」三支（并列 / 子话题 / 上位概念）都以 create_claim 落地
    expect([...branches].filter(branch => BRANCH_OPS[branch].includes('create_claim')).length)
      .toBeGreaterThanOrEqual(4);
  });

  it('AC-上位概念这一支必须转待确认：把带后代的既有观点挪到本次新建的节点下', () => {
    const sample = OUTLINE_EXTRACT_SAMPLES.find(item => item.branch === 'promote')!;
    const verdict = risk(sample);
    const move = verdict.ops.find(op => op.seq === 1)!;
    expect(move.risk).toBe('high');
    // c-land-finance 自己 + 两个子观点（分税制、土地出让金）全部计入影响面
    expect(verdict.impactedNodeIds.sort()).toEqual(
      ['c-land-finance', 'c-land-revenue', 'c-tax-reform'],
    );
  });

  it('AC-并入这一支不新建观点、也不改既有陈述（只补材料）', () => {
    const sample = OUTLINE_EXTRACT_SAMPLES.find(item => item.branch === 'merge_into')!;
    expect(sample.expectedPlan.every(op => op.op === 'append_material')).toBe(true);
    expect(sample.expectedPlan[0].parentRef).toBe('c-tax-reform');
  });

  it('AC-校验器不是躺平放行：版本过期与编造挂载点都会整批驳回', () => {
    const sample = OUTLINE_EXTRACT_SAMPLES[0];
    const stale = validateChangePlan(
      normalizeChangePlan({ ...planOf(sample), basedOnVersion: 1 }),
      OUTLINE_EVAL_SNAPSHOT,
      { sessionMessageIds: OUTLINE_EVAL_SESSION_MESSAGE_IDS },
    );
    expect(stale.ok).toBe(false);
    expect(stale.rejections.map(item => item.code)).toContain('version_conflict');

    const fabricated = validateChangePlan(
      normalizeChangePlan({
        ...planOf(sample),
        operations: [{
          op: 'create_claim', ref: 'c1', parentRef: 'ch-不存在',
          content: { text: '一句判断' }, reason: '试探',
        }],
      }),
      OUTLINE_EVAL_SNAPSHOT,
      { sessionMessageIds: OUTLINE_EVAL_SESSION_MESSAGE_IDS },
    );
    expect(fabricated.ok).toBe(false);
    expect(fabricated.rejections.map(item => item.code)).toContain('ref_unresolved');
  });

  it('AC-基线 prompt 随样例一起迁入，且仍是「一次调用出提炼 + 落位」那一份', () => {
    expect(OUTLINE_COMBINED_PROMPT).toContain('提炼 + 挂载');
    expect(OUTLINE_COMBINED_PROMPT).toContain('new_island|sibling_of|same_as|child_of|parent_of');
  });
});

/**
 * 风险清单专项：「收口护栏不给提交工具留活路 → 说写了没写」。
 * 这一条不是模型行为，是护栏的确定性行为，所以钉成单测而不是样例。
 */
describe('预算见底时仍能提交', () => {
  const limits = { ...DEFAULT_AGENT_LIMITS, maxSearchCalls: 1, maxRounds: 6 };

  it('AC-点击入口的提炼任务：检索预算耗尽的那一轮仍放行工具调用，并点名提交工具', () => {
    const guards = createAgentGuards(limits, { extractionTask: true });
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    const closure = guards.checkClosure(2);
    expect(closure?.kind).toBe('budget_exhausted');
    expect(closure?.toolChoice).toBe('auto');
    expect(closure?.detail).toContain('submit_canvas_change_plan');
  });

  it('AC-对话入口没有提炼载荷时，「读过大纲」同样算提炼中', () => {
    const guards = createAgentGuards(limits);
    guards.recordCall(READ_OUTLINE, '{"topicId":"t1"}', []);
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    expect(guards.checkClosure(2)?.toolChoice).toBe('auto');
  });

  it('AC-已经提交过就不再留活路：照常硬收口', () => {
    const guards = createAgentGuards(limits, { extractionTask: true });
    guards.recordCall(SUBMIT_CANVAS_CHANGE_PLAN, '{"topicId":"t1"}', []);
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    const closure = guards.checkClosure(2);
    expect(closure?.toolChoice).toBeUndefined();
    expect(closure?.detail).not.toContain('submit_canvas_change_plan');
  });

  it('AC-救生索只给一次，且提交工具本身不被去重护栏拦下', () => {
    const guards = createAgentGuards(limits, { extractionTask: true });
    guards.recordCall('search_book', '{"query":"分税制"}', []);
    expect(guards.checkClosure(2)?.toolChoice).toBe('auto');
    // 救过一次仍不提交 → 第二次收口是硬收口
    expect(guards.checkClosure(3)?.toolChoice).toBeUndefined();

    const args = '{"topicId":"t1","basedOnVersion":7}';
    guards.recordCall(SUBMIT_CANVAS_CHANGE_PLAN, args, []);
    expect(guards.checkCall(SUBMIT_CANVAS_CHANGE_PLAN, args)).toBeNull();
  });
});
