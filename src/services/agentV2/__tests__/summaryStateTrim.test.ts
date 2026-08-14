/**
 * summaryStateTrim.test.ts — 摘要 state 的增长兜底与线程稳定键（A3-c）
 *
 * 三件事：
 *  1. trimState 的条数上界 + 硬兜底——落库的 state 恒 ≤ TOKEN_BUDGET.summaryMax，
 *     无论输入多大（旧实现只能裁三类，其余只增不减，长会话下必然超限落库）。
 *  2. openThreads 的匹配键升级（(sourceMessageId, text) 复合键、text 兜底）与显式关闭线程。
 *  3. 硬兜底的复杂度：全量估算次数与被裁元素数无关（A3-e，见文末用例）。
 */
import { describe, it, expect, vi } from 'vitest';

/**
 * 统计 estimateStateTokens 的调用次数（A3-e 复杂度断言用）。
 * 只包一层计数后原样转调，行为与真身完全一致，不影响其余用例。
 */
const tokenCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('../tokens', async (orig) => {
  const actual = await orig<typeof import('../tokens')>();
  return {
    ...actual,
    estimateStateTokens: (state: Parameters<typeof actual.estimateStateTokens>[0]) => {
      tokenCalls.count += 1;
      return actual.estimateStateTokens(state);
    },
  };
});

import { applySummaryPatch, SUMMARIZER_VERSION } from '../summary';
import { TOKEN_BUDGET, estimateStateTokens } from '../tokens';
import {
  SUMMARY_SCHEMA_VERSION,
  type RollingSummary,
  type RollingSummaryState,
  type SummaryPatch,
} from '../protocol';

const alwaysValid = () => true;

function basePatch(over: Partial<SummaryPatch> = {}): SummaryPatch {
  return { summarizerVersion: SUMMARIZER_VERSION, coveredThroughMessageId: 'm1', ...over };
}

function emptyState(): RollingSummaryState {
  return {
    userProvidedContext: [], constraints: [], decisions: [], referents: [],
    priorAnswers: [], openThreads: [], corrections: [],
  };
}

function summaryWith(state: Partial<RollingSummaryState>): RollingSummary {
  return {
    conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion: SUMMARIZER_VERSION, status: 'current',
    coveredThroughMessageId: 'm0', sourceHash: 'h',
    state: { ...emptyState(), ...state },
  };
}

/** 在给定 prev 上应用 patch（默认空 patch，只为触发 trimState） */
function applyFull(prev: RollingSummary | null, patch: SummaryPatch = basePatch()) {
  return applySummaryPatch({
    prev, patch, conversationId: 'c1', sourceHash: 'h',
    coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION,
    refValidator: alwaysValid,
  });
}

function apply(prev: RollingSummary | null, patch: SummaryPatch = basePatch()) {
  return applyFull(prev, patch).summary;
}

/** 约 n token 的中文填充（CJK 约 1 token/字）——用来把 state 顶过 summaryMax */
const pad = (n: number) => '词'.repeat(n);

/**
 * A3-e：条数上界只在 token 超限后才动手，所以每个用例都得先把对应集合堆过 summaryMax。
 * 各字段的填充量都按「超限时刚好超一点、裁到上限后回落到限内」调过：填充再大一点就会
 * 连硬兜底一起触发，测的就不是条数上界这一档了。
 */
const REFERENTS_35 = Array.from({ length: 35 }, (_, i) => ({
  expression: `e${i}`, targetRef: `m${i}`, label: pad(12), lastMentionMessageId: `m${i}`,
}));

describe('trimState 条数上界（A3-c；A3-e 改为 token 超限后的第一档）', () => {
  it('token 未超限 → 条数上界一概不动手（A3-e：不为省预算白丢记忆）', () => {
    const { summary, stats } = applyFull(summaryWith({
      // 条数远超 STATE_LIMITS，但内容极短，state 离 summaryMax 还差得远
      referents: Array.from({ length: 35 }, (_, i) => ({
        expression: `e${i}`, targetRef: `m${i}`, label: `l${i}`, lastMentionMessageId: `m${i}`,
      })),
      userProvidedContext: Array.from({ length: 25 }, (_, i) => ({
        text: `u${i}`, sourceMessageId: `m${i}`,
      })),
    }));
    expect(estimateStateTokens(summary.state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
    expect(summary.state.referents).toHaveLength(35);
    expect(summary.state.userProvidedContext).toHaveLength(25);
    expect(stats.droppedByLimit).toBe(0);
  });

  it('corrections：去重保最新不看 token；20 条上限只在超限时生效', () => {
    const corrections = [
      { sourceMessageId: 'm1', supersededRef: 'm0', correction: `旧的说法${pad(26)}` },
      { sourceMessageId: 'm1', supersededRef: 'm0', correction: `最新的说法${pad(26)}` },
      ...Array.from({ length: 25 }, (_, i) => ({
        sourceMessageId: `s${i}`, supersededRef: `r${i}`, correction: `${i}${pad(26)}`,
      })),
    ];
    const { summary, stats } = applyFull(summaryWith({ corrections }));
    const trimmed = summary.state.corrections;
    expect(trimmed.length).toBe(20);
    expect(stats.droppedByLimit).toBe(6); // 27 条去重成 26，再裁到 20
    // 同一处的重复（m1+m0）只剩最新一条，且已被 20 条上限挤出
    expect(trimmed.filter(c => c.sourceMessageId === 'm1')).toHaveLength(0);

    // 未超限时：去重照做（语义正确性），条数上界不动
    const again = apply(summaryWith({
      corrections: [
        { sourceMessageId: 'm1', supersededRef: 'm0', correction: '旧的说法' },
        { sourceMessageId: 'm1', supersededRef: 'm0', correction: '最新的说法' },
        { sourceMessageId: 's0', supersededRef: 'r0', correction: '纠正 0' },
      ],
    })).state.corrections;
    expect(again).toEqual([
      { sourceMessageId: 'm1', supersededRef: 'm0', correction: '最新的说法' },
      { sourceMessageId: 's0', supersededRef: 'r0', correction: '纠正 0' },
    ]);
  });

  // 逐字段单独构造：多字段同时堆满会先撞上 token 硬兜底，测不出「条数上界」本身
  it('referents 上限 30（保最近）', () => {
    const { summary, stats } = applyFull(summaryWith({ referents: REFERENTS_35 }));
    expect(summary.state.referents.map(r => r.expression)).toEqual(
      Array.from({ length: 30 }, (_, i) => `e${i + 5}`));
    expect(stats.droppedByLimit).toBe(5);
  });

  it('decisions 上限 30（保最近）', () => {
    const state = apply(summaryWith({
      decisions: Array.from({ length: 35 }, (_, i) => ({
        text: `d${i}${pad(16)}`, sourceMessageId: `m${i}`, relatedRefs: [],
      })),
    })).state;
    expect(state.decisions.map(d => d.sourceMessageId)).toEqual(
      Array.from({ length: 30 }, (_, i) => `m${i + 5}`));
  });

  it('userProvidedContext 上限 20（保最近）', () => {
    const state = apply(summaryWith({
      userProvidedContext: Array.from({ length: 25 }, (_, i) => ({
        text: `u${i}${pad(30)}`, sourceMessageId: `m${i}`,
      })),
    })).state;
    expect(state.userProvidedContext.map(u => u.sourceMessageId)).toEqual(
      Array.from({ length: 20 }, (_, i) => `m${i + 5}`));
  });

  it('scope 桶内同样受条数上界约束（评审修复 B-3：桶原先只有 token 保底，短条目能写爆它）', () => {
    // 填充量同样按「裁到上限后刚好回落到限内」调过：再大一点就会连分桶保底一起触发，
    // 测的就不是条数上界这一档了
    const { summary, stats } = applyFull(summaryWith({
      scopedMemories: [{
        scope: { topicIds: ['topic_a'], bookIds: [] },
        userProvidedContext: [], decisions: [], priorAnswers: [], openThreads: [],
        referents: Array.from({ length: 35 }, (_, i) => ({
          expression: `e${i}`, targetRef: `m${i}`, label: pad(10), lastMentionMessageId: `m${i}`,
        })),
      }],
    }));
    const bucket = summary.state.scopedMemories![0];
    expect(bucket.referents.map(r => r.expression)).toEqual(
      Array.from({ length: 30 }, (_, i) => `e${i + 5}`));
    expect(stats.droppedByLimit).toBe(5); // 只走了条数上界这一档，分桶保底没被触发
  });

  it('token 未超限 → 桶内一条不动（与全局桶同一个触发条件）', () => {
    const { summary, stats } = applyFull(summaryWith({
      scopedMemories: [{
        scope: { topicIds: ['topic_a'], bookIds: [] },
        userProvidedContext: [], decisions: [], priorAnswers: [], openThreads: [],
        referents: Array.from({ length: 35 }, (_, i) => ({
          expression: `e${i}`, targetRef: `m${i}`, label: `l${i}`, lastMentionMessageId: `m${i}`,
        })),
      }],
    }));
    expect(estimateStateTokens(summary.state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
    expect(summary.state.scopedMemories![0].referents).toHaveLength(35);
    expect(stats.droppedByLimit).toBe(0);
  });

  it('referents 是 LRU：被再次提及的老指代移到尾部，不再被上限裁掉', () => {
    // 再次提及最老的 e0（体积不变，仍是超限状态）——命中即移尾，被裁的应该是 e1..e5
    const state = apply(summaryWith({ referents: REFERENTS_35 }), basePatch({
      upsertReferents: [
        { expression: 'e0', targetRef: 'm99', label: pad(12), lastMentionMessageId: 'm99' },
      ],
    })).state;
    const kept = state.referents.map(r => r.expression);
    expect(kept).toHaveLength(30);
    expect(kept).toContain('e0');
    expect(kept).not.toContain('e1');
    expect(kept[kept.length - 1]).toBe('e0');
  });
});

describe('trimState 硬兜底：绝不超限落库（A3-c）', () => {
  /** 生成约 n token 的中文串（CJK 约 1 token/字） */
  const bulk = (n: number) => '词'.repeat(n);

  const cases: Array<[string, Partial<RollingSummaryState>]> = [
    ['全是 active 约束（软上限裁不动）', {
      constraints: Array.from({ length: 60 }, (_, i) => ({
        type: 'scope' as const, value: `${bulk(50)}${i}`, scope: 'conversation' as const,
        sourceMessageId: `m${i}`, status: 'active' as const,
      })),
    }],
    ['历史回答 + 纠正 + 决定混合', {
      priorAnswers: Array.from({ length: 15 }, (_, i) => ({
        messageRef: `m${i}`, summary: bulk(120), evidenceIds: [], limitations: [],
      })),
      corrections: Array.from({ length: 15 }, (_, i) => ({
        sourceMessageId: `s${i}`, supersededRef: `r${i}`, correction: bulk(80),
      })),
      decisions: Array.from({ length: 15 }, (_, i) => ({
        text: bulk(80), sourceMessageId: `m${i}`, relatedRefs: [`m${i}`],
      })),
    }],
    ['全是 open 线程 + 指代索引', {
      openThreads: Array.from({ length: 40 }, (_, i) => ({
        text: `${bulk(60)}${i}`, sourceMessageId: `m${i}`, status: 'open' as const,
      })),
      referents: Array.from({ length: 30 }, (_, i) => ({
        expression: `e${i}`, targetRef: `m${i}`, label: bulk(40), lastMentionMessageId: `m${i}`,
      })),
    }],
  ];

  it.each(cases)('%s：落库 state ≤ summaryMax', (_name, state) => {
    const prev = summaryWith(state);
    expect(estimateStateTokens(prev.state)).toBeGreaterThan(TOKEN_BUDGET.summaryMax);
    expect(estimateStateTokens(apply(prev).state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
  });

  it('裁剪顺序：先丢 referents/openThreads，保护 validated priorAnswer 与显式会话约束', () => {
    const prev = summaryWith({
      referents: Array.from({ length: 6 }, (_, i) => ({
        expression: `第${i}点`, targetRef: `m${i}`, label: bulk(160), lastMentionMessageId: `m${i}`,
      })),
      openThreads: Array.from({ length: 6 }, (_, i) => ({
        text: bulk(160), sourceMessageId: `t${i}`, status: 'open' as const,
      })),
      priorAnswers: [
        { messageRef: 'm-answer', summary: bulk(80), evidenceIds: [], limitations: [],
          provenance: 'assistant_message', validation: 'validated' },
        { messageRef: 'm-unvalidated', summary: bulk(80), evidenceIds: [], limitations: [] },
      ],
      constraints: [{
        type: 'language', value: '以后都用中文', scope: 'conversation',
        sourceMessageId: 'm0', status: 'active', provenance: 'explicit_user', validation: 'validated',
      }],
    });
    const state = apply(prev).state;
    expect(estimateStateTokens(state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
    expect(state.referents.length + state.openThreads.length).toBeLessThan(12);
    expect(state.priorAnswers.map(answer => answer.messageRef)).toContain('m-answer');
    expect(state.constraints).toHaveLength(1);
  });

  it('未超限时不做任何裁剪（常态零影响）', () => {
    const prev = summaryWith({
      constraints: [{
        type: 'source', value: '只看书', scope: 'conversation',
        sourceMessageId: 'm0', status: 'superseded',
      }],
      openThreads: [{ text: '待办', sourceMessageId: 'm0', status: 'resolved' }],
    });
    const state = apply(prev).state;
    // superseded 约束与 resolved 线程在未超限时照样保留（软上限裁剪没被触发）
    expect(state.constraints).toHaveLength(1);
    expect(state.openThreads).toHaveLength(1);
  });

  it('全量估算次数与被裁元素数无关（A3-e：硬兜底不再二次方）', () => {
    // 老实现每删一个元素就 JSON.stringify(state) 重估一次——400 条要裁掉近 400 次全量
    // 序列化。改成增量记账后，全量估算只发生在「进硬兜底之前」的几次分档判断上。
    const prev = summaryWith({
      priorAnswers: Array.from({ length: 400 }, (_, i) => ({
        messageRef: `m${i}`, summary: pad(50), evidenceIds: [], limitations: [],
      })),
    });
    tokenCalls.count = 0;
    const state = apply(prev).state;
    const callsDuringTrim = tokenCalls.count;

    expect(estimateStateTokens(state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
    expect(state.priorAnswers.length).toBeLessThan(400); // 确实裁了几百条
    // 分档判断三次（初始 / 条数上界后 / 软上限过滤后），与元素数无关
    expect(callsDuringTrim).toBeLessThanOrEqual(4);
  });
});

describe('openThreads 稳定键与显式关闭（A3-c；A3-e 改复合键）', () => {
  const seeded = () => summaryWith({
    openThreads: [{ text: '还没查专项债', sourceMessageId: 'm-ask', status: 'open' }],
  });

  it('(sourceMessageId, text) 复合键命中：就地更新不新增', () => {
    const state = apply(seeded(), basePatch({
      upsertOpenThreads: [{ text: '还没查专项债', sourceMessageId: 'm-ask', status: 'abandoned' }],
    })).state;
    expect(state.openThreads).toEqual([
      { text: '还没查专项债', sourceMessageId: 'm-ask', status: 'abandoned' },
    ]);
  });

  it('同一条消息里问了两件事 → 两条线程并存，后者不覆盖前者（A3-e）', () => {
    const state = apply(seeded(), basePatch({
      upsertOpenThreads: [
        { text: '专项债和城投债有什么区别', sourceMessageId: 'm-ask', status: 'open' },
      ],
    })).state;
    // 单键实现下第二个问题会原地覆盖第一个，线程表里只剩最后被提到的那个
    expect(state.openThreads).toEqual([
      { text: '还没查专项债', sourceMessageId: 'm-ask', status: 'open' },
      { text: '专项债和城投债有什么区别', sourceMessageId: 'm-ask', status: 'open' },
    ]);
  });

  it('sourceMessageId 未命中、text 命中：按 text 兜底更新（兼容老数据）', () => {
    const state = apply(seeded(), basePatch({
      upsertOpenThreads: [{ text: '还没查专项债', sourceMessageId: 'm-别的', status: 'resolved' }],
    })).state;
    expect(state.openThreads).toHaveLength(1);
    expect(state.openThreads[0].status).toBe('resolved');
  });

  it('两个键都未命中：新增一条', () => {
    const state = apply(seeded(), basePatch({
      upsertOpenThreads: [{ text: '新问题', sourceMessageId: 'm-new', status: 'open' }],
    })).state;
    expect(state.openThreads).toHaveLength(2);
  });

  it('resolveThreadSourceIds：按来源消息 id 关闭线程，无需复述原文', () => {
    const state = apply(seeded(), basePatch({ resolveThreadSourceIds: ['m-ask'] })).state;
    expect(state.openThreads[0].status).toBe('resolved');
  });

  it('要关的老线程 sourceMessageId 已滑出校验窗口 → 照样能关（A3-e）', () => {
    // 校验域是「最近 60 条」，而要关闭的线程按定义是老问题——它的来源消息几乎必然不在
    // 窗口里。若一律走窗口校验，线程就永远关不掉（A3-e 之前的行为）。
    const outOfWindow = () => false;
    const { summary, stats } = applySummaryPatch({
      prev: seeded(), patch: basePatch({ resolveThreadSourceIds: ['m-ask'] }),
      conversationId: 'c1', sourceHash: 'h', coveredThroughMessageId: 'm1',
      summarizerVersion: SUMMARIZER_VERSION, refValidator: outOfWindow,
    });
    expect(summary.state.openThreads[0].status).toBe('resolved');
    expect(stats.rejectedByRef).toBe(0);
    expect(stats.fieldCounts.resolvedThreadSourceIds).toBe(1);
  });

  it('既不在 state、也不在窗口里的 id → 仍按编造拒收', () => {
    const outOfWindow = () => false;
    const { summary, stats } = applySummaryPatch({
      prev: seeded(), patch: basePatch({ resolveThreadSourceIds: ['m-编的'] }),
      conversationId: 'c1', sourceHash: 'h', coveredThroughMessageId: 'm1',
      summarizerVersion: SUMMARIZER_VERSION, refValidator: outOfWindow,
    });
    expect(summary.state.openThreads[0].status).toBe('open');
    expect(stats.rejectedByRef).toBe(1);
  });
});
