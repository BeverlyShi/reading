/**
 * scopedMemoryE2E.test.ts — 滚动摘要分桶的端到端链路（方案 §4.2）
 *
 * 跑的是真实的 applySummaryPatch + projectSummary，只把「模型产 patch」这一步换成手写
 * patch（那本就是模型的输出物）。要钉住的是**逐条贴 scope 标签救不回来的那半件事**：
 * 标签只决定「读不读」，桶才保证「写入与裁剪时互不覆盖」。
 *
 * 剧本：主题 A 定目标 → 主题 B 定目标 → 主题 C 聊很长（撑过裁剪线）→ 显式问 A+B →
 * 回到 A 接着聊。没有分桶时，第三步就会把 A 的目标覆盖掉，第五步只能干瞪眼。
 */
import { describe, it, expect } from 'vitest';

import { projectSummary, type SummaryProjection } from '../context/summaryProjection';
import {
  SUMMARY_SCHEMA_VERSION,
  type MemoryScope,
  type RollingSummary,
  type RollingSummaryState,
  type SummaryPatch,
  type TaskScope,
} from '../protocol';
import { applySummaryPatch, SUMMARIZER_VERSION } from '../summary';
import { TOKEN_BUDGET, estimateStateTokens } from '../tokens';

const TOPIC_A = 'topic_a';
const TOPIC_B = 'topic_b';
const TOPIC_C = 'topic_c';

/** 消息上的范围留痕（生产上由 loadMessageScopes 回查，这里直接给） */
const MESSAGE_SCOPES: Record<string, MemoryScope> = {
  m_a1: { topicIds: [TOPIC_A], bookIds: [] },
  m_a2: { topicIds: [TOPIC_A], bookIds: [] },
  m_b1: { topicIds: [TOPIC_B], bookIds: [] },
  m_ab: { topicIds: [TOPIC_A, TOPIC_B], bookIds: [] },
};
for (let i = 1; i <= 12; i += 1) MESSAGE_SCOPES[`m_c${i}`] = { topicIds: [TOPIC_C], bookIds: [] };

const scopeOf = (sourceMessageId: string): MemoryScope | undefined => MESSAGE_SCOPES[sourceMessageId];

function apply(prev: RollingSummary | null, patch: Partial<SummaryPatch>, covered: string): RollingSummary {
  const { summary } = applySummaryPatch({
    prev,
    patch: { summarizerVersion: SUMMARIZER_VERSION, coveredThroughMessageId: covered, ...patch },
    conversationId: 'c1',
    sourceHash: 'h',
    coveredThroughMessageId: covered,
    summarizerVersion: SUMMARIZER_VERSION,
    refValidator: () => true,
    scopeOf,
  });
  // 全程不 bump schema：bump 会让存量摘要被读成 stale，等于一次集体失忆
  expect(summary.schemaVersion).toBe(SUMMARY_SCHEMA_VERSION);
  return summary;
}

function taskScope(topicIds: string[]): TaskScope {
  return { topicIds, bookIds: [], mode: 'explicit' };
}

function project(state: RollingSummaryState, scope: TaskScope): SummaryProjection {
  return projectSummary({
    state,
    envChanged: false,
    taskScope: scope,
    retrievalGrant: { allowedBookIds: [],
    preferredBookIds: [], webAllowed: true },
    knownTopicIds: [TOPIC_A, TOPIC_B, TOPIC_C],
    knownBookIds: [],
  });
}

/** digest 里用得上的那几段（投影产物是 JSON 串，测试侧只声明要断言的字段） */
interface Digest {
  historicalGoal?: { text: string; sourceMessageId: string };
  decisions: Array<{ text: string; sourceMessageId: string }>;
  referents: Array<{ expression: string; label: string }>;
  openThreads: Array<{ text: string }>;
  userProvidedContext: Array<{ text: string }>;
}

function digestOf(projection: SummaryProjection): Digest {
  if (!projection.digest) throw new Error('本轮应当产出摘要正文');
  return JSON.parse(projection.digest) as Digest;
}

/** 约 n token 的中文填充（CJK 约 1 token/字）——用来把主题 C 的桶堆过裁剪线 */
const pad = (n: number) => '词'.repeat(n);

function bucketOf(state: RollingSummaryState, topicId: string) {
  return (state.scopedMemories ?? []).find(
    bucket => bucket.scope.topicIds.length === 1 && bucket.scope.topicIds[0] === topicId,
  );
}

/** 走完整条剧本，返回最后一版摘要 */
function runScript(): RollingSummary {
  // 主题 A：定目标、留一条未决线程、出现指代「第二点」
  let summary = apply(null, {
    setActiveGoal: { text: '制定戒糖计划', sourceMessageId: 'm_a1' },
    upsertOpenThreads: [{ text: '还没定每天的碳水上限', sourceMessageId: 'm_a1', status: 'open' }],
    upsertReferents: [{
      expression: '第二点', targetRef: 'm_a1', label: '戒糖计划的第二步：替换含糖饮料',
      lastMentionMessageId: 'm_a1',
    }],
  }, 'm_a1');

  // 主题 B：定另一个目标，同样出现「第二点」——指的是完全不同的东西
  summary = apply(summary, {
    setActiveGoal: { text: '分析睡眠机制', sourceMessageId: 'm_b1' },
    upsertOpenThreads: [{ text: '还没查深睡比例的正常区间', sourceMessageId: 'm_b1', status: 'open' }],
    upsertReferents: [{
      expression: '第二点', targetRef: 'm_b1', label: '睡眠周期的第二阶段：浅睡',
      lastMentionMessageId: 'm_b1',
    }],
  }, 'm_b1');

  // 主题 C：定目标后聊很长，足够把 state 顶过 summaryMax 触发裁剪
  summary = apply(summary, {
    setActiveGoal: { text: '比较三种注意力理论', sourceMessageId: 'm_c1' },
    addDecisions: Array.from({ length: 12 }, (_, i) => ({
      text: `注意力理论比较的第 ${i} 条结论${pad(120)}`,
      sourceMessageId: `m_c${i + 1}`,
      relatedRefs: [],
    })),
  }, 'm_c12');

  // 显式问「把主题 A 和主题 B 的观点综合起来」：A+B 是自己的一个范围，不是 A 桶也不是 B 桶
  summary = apply(summary, {
    setActiveGoal: { text: '综合戒糖与睡眠两条线的观点', sourceMessageId: 'm_ab' },
    addDecisions: [{ text: '先各自列要点再找交叉', sourceMessageId: 'm_ab', relatedRefs: [] }],
  }, 'm_ab');

  // 回到主题 A：「接着刚才的计划」
  return apply(summary, {
    upsertOpenThreads: [{ text: '还没定每天的碳水上限', sourceMessageId: 'm_a1', status: 'open' }],
    addDecisions: [{ text: '先把含糖饮料换掉', sourceMessageId: 'm_a2', relatedRefs: [] }],
  }, 'm_a2');
}

describe('分桶记忆端到端（方案 §4.2）', () => {
  const summary = runScript();
  const state = summary.state;

  it('三个主题的目标同时在库里，谁也没覆盖谁（activeGoal 是标量，这是分桶前必挂的一条）', () => {
    const goals = (state.scopedMemories ?? []).map(bucket => bucket.activeGoal?.text);
    expect(goals).toEqual(expect.arrayContaining([
      '制定戒糖计划', '分析睡眠机制', '比较三种注意力理论', '综合戒糖与睡眠两条线的观点',
    ]));
    // 会话全局那个仍是空的：本轮所有目标都拿到了非空 scope，一条都不该落进全局桶
    expect(state.activeGoal).toBeUndefined();
  });

  it('A 和 B 的「第二点」是两条独立指代，各自落在自己的桶里', () => {
    const inA = bucketOf(state, TOPIC_A)?.referents.filter(r => r.expression === '第二点') ?? [];
    const inB = bucketOf(state, TOPIC_B)?.referents.filter(r => r.expression === '第二点') ?? [];
    expect(inA).toHaveLength(1);
    expect(inB).toHaveLength(1);
    expect(inA[0].label).toContain('戒糖');
    expect(inB[0].label).toContain('睡眠');
    // 共用一张 expression 表时后者会把前者原地盖掉，用户在 A 里问「第二点」拿到的是 B 的答案
    expect(inA[0].label).not.toBe(inB[0].label);
  });

  it('回到 A：A 的目标在场，C 的目标不在场且排除清单里说得清为什么', () => {
    const projection = project(state, taskScope([TOPIC_A]));
    const digest = digestOf(projection);
    expect(digest.historicalGoal?.text).toBe('制定戒糖计划');
    expect(projection.digest).not.toContain('比较三种注意力理论');
    // A 的线程与指代照常在场——「接着刚才的计划」靠的就是它们
    expect(digest.openThreads.map(thread => thread.text)).toContain('还没定每天的碳水上限');
    expect(digest.referents.some(referent => referent.label.includes('戒糖'))).toBe(true);

    const excludedGoalC = projection.filtered.find(item => item.id === 'summary:goal:m_c1');
    expect(excludedGoalC?.status).toBe('filtered_scope');
    expect(excludedGoalC?.reason).toContain('scope 未命中本轮范围');
    expect(excludedGoalC?.reason).toContain(TOPIC_C);
    // A+B 桶在本轮也命中（问 A 时它是相关的），但它的目标不如 A 自己的贴题——落选要记成
    // 「另有更贴合的目标」，写成范围不对会把排查的人引去查 scope 标签
    expect(projection.filtered.find(item => item.id === 'summary:goal:m_ab')?.reason)
      .toBe('另有更贴合本轮范围的目标');
  });

  it('显式问 A+B：两个桶都注入，C 桶整桶筛掉且每一条都进清单', () => {
    const projection = project(state, taskScope([TOPIC_A, TOPIC_B]));
    const digest = digestOf(projection);
    // 交集最大的那个桶（A+B）的目标胜出
    expect(digest.historicalGoal?.text).toBe('综合戒糖与睡眠两条线的观点');
    const labels = digest.referents.map(referent => referent.label);
    expect(labels.filter(label => label.includes('戒糖'))).toHaveLength(1);
    expect(labels.filter(label => label.includes('睡眠'))).toHaveLength(1);
    expect(digest.openThreads).toHaveLength(2);

    // C 桶：一条都不许静默消失——桶里剩下的每条决定 + 那个目标都要能在清单里查到
    const bucketC = bucketOf(state, TOPIC_C)!;
    const excluded = projection.filtered.filter(item => item.reason.includes(TOPIC_C));
    expect(excluded).toHaveLength(bucketC.decisions.length + 1);
    expect(excluded.map(item => item.id)).toContain('summary:goal:m_c1');
    for (const decision of bucketC.decisions) {
      expect(excluded.some(item => item.serialized === JSON.stringify(decision))).toBe(true);
    }
    expect(new Set(excluded.map(item => item.id)).size).toBe(excluded.length);
  });

  it('C 聊得很长之后 A 的记忆仍在库里：保底预算不让一个桶把别的桶挤空', () => {
    // 前提：这条链路确实触发过裁剪，否则本用例什么也没验证
    expect(estimateStateTokens(state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
    const bucketA = bucketOf(state, TOPIC_A)!;
    expect(bucketA.activeGoal?.text).toBe('制定戒糖计划');
    expect(bucketA.openThreads).toHaveLength(1);
    expect(bucketA.referents).toHaveLength(1);
    // 被裁的是最能扛的那个桶，而且它也没被清空（整桶消失就是那个主题的集体失忆）
    expect(bucketOf(state, TOPIC_C)!.decisions.length).toBeGreaterThan(0);
    expect(bucketOf(state, TOPIC_C)!.decisions.length).toBeLessThan(12);
    expect(bucketOf(state, TOPIC_B)!.referents).toHaveLength(1);
  });

  it('没有 scopedMemories 的旧摘要照常全量注入（存量零遗忘，schema 版本没动过）', () => {
    expect(SUMMARY_SCHEMA_VERSION).toBe(1);
    const legacy: RollingSummaryState = {
      activeGoal: { text: '存量目标：读完《活着》', sourceMessageId: 'm_old' },
      userProvidedContext: [{ text: '我是法学背景', sourceMessageId: 'm_old' }],
      constraints: [],
      decisions: [{ text: '先看第三章', sourceMessageId: 'm_old', relatedRefs: [] }],
      referents: [{
        expression: '那本书', targetRef: 'message:m_old', label: '活着', lastMentionMessageId: 'm_old',
      }],
      priorAnswers: [],
      openThreads: [{ text: '还没讲福贵的结局', sourceMessageId: 'm_old', status: 'open' }],
      corrections: [],
    };
    expect(legacy).not.toHaveProperty('scopedMemories');

    const projection = project(legacy, taskScope([TOPIC_A]));
    const digest = digestOf(projection);
    expect(digest.historicalGoal?.text).toBe('存量目标：读完《活着》');
    expect(digest.decisions).toHaveLength(1);
    expect(digest.referents).toHaveLength(1);
    expect(digest.openThreads).toHaveLength(1);
    expect(digest.userProvidedContext).toHaveLength(1);
    expect(projection.filtered).toEqual([]);
  });
});
