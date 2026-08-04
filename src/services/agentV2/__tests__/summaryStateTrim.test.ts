/**
 * summaryStateTrim.test.ts — 摘要 state 的增长兜底与线程稳定键（A3-c）
 *
 * 两件事：
 *  1. trimState 的条数上界 + 硬兜底——落库的 state 恒 ≤ TOKEN_BUDGET.summaryMax，
 *     无论输入多大（旧实现只能裁三类，其余只增不减，长会话下必然超限落库）。
 *  2. openThreads 的匹配键升级（sourceMessageId 优先、text 兜底）与显式关闭线程。
 */
import { describe, it, expect } from 'vitest';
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
function apply(prev: RollingSummary | null, patch: SummaryPatch = basePatch()) {
  return applySummaryPatch({
    prev, patch, conversationId: 'c1', sourceHash: 'h',
    coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION,
    refValidator: alwaysValid,
  }).summary;
}

describe('trimState 条数上界（A3-c）', () => {
  it('corrections：同 sourceMessageId+supersededRef 去重保最新，再按 20 条上限保最近', () => {
    const corrections = [
      { sourceMessageId: 'm1', supersededRef: 'm0', correction: '旧的说法' },
      { sourceMessageId: 'm1', supersededRef: 'm0', correction: '最新的说法' },
      ...Array.from({ length: 25 }, (_, i) => ({
        sourceMessageId: `s${i}`, supersededRef: `r${i}`, correction: `纠正 ${i}`,
      })),
    ];
    const trimmed = apply(summaryWith({ corrections })).state.corrections;
    expect(trimmed.length).toBe(20);
    // 同一处的重复只剩最新一条
    expect(trimmed.filter(c => c.sourceMessageId === 'm1')).toHaveLength(0); // 已被 20 条上限挤出
    const again = apply(summaryWith({ corrections: corrections.slice(0, 3) })).state.corrections;
    expect(again).toEqual([
      { sourceMessageId: 'm1', supersededRef: 'm0', correction: '最新的说法' },
      { sourceMessageId: 's0', supersededRef: 'r0', correction: '纠正 0' },
    ]);
  });

  // 逐字段单独构造：多字段同时堆满会先撞上 token 硬兜底，测不出「条数上界」本身
  it('referents 上限 30（保最近）', () => {
    const state = apply(summaryWith({
      referents: Array.from({ length: 35 }, (_, i) => ({
        expression: `e${i}`, targetRef: `m${i}`, label: `l${i}`, lastMentionMessageId: `m${i}`,
      })),
    })).state;
    expect(state.referents.map(r => r.expression)).toEqual(
      Array.from({ length: 30 }, (_, i) => `e${i + 5}`));
  });

  it('decisions 上限 30（保最近）', () => {
    const state = apply(summaryWith({
      decisions: Array.from({ length: 35 }, (_, i) => ({
        text: `d${i}`, sourceMessageId: `m${i}`, relatedRefs: [],
      })),
    })).state;
    expect(state.decisions.map(d => d.text)).toEqual(
      Array.from({ length: 30 }, (_, i) => `d${i + 5}`));
  });

  it('userProvidedContext 上限 20（保最近）', () => {
    const state = apply(summaryWith({
      userProvidedContext: Array.from({ length: 25 }, (_, i) => ({
        text: `u${i}`, sourceMessageId: `m${i}`,
      })),
    })).state;
    expect(state.userProvidedContext.map(u => u.text)).toEqual(
      Array.from({ length: 20 }, (_, i) => `u${i + 5}`));
  });

  it('referents 是 LRU：被再次提及的老指代移到尾部，不再被上限裁掉', () => {
    const prev = summaryWith({
      referents: Array.from({ length: 30 }, (_, i) => ({
        expression: `e${i}`, targetRef: `m${i}`, label: `l${i}`, lastMentionMessageId: `m${i}`,
      })),
    });
    // 再次提及最老的 e0，同时新增一条 —— 命中即移尾，被裁的应该是 e1
    const state = apply(prev, basePatch({
      upsertReferents: [
        { expression: 'e0', targetRef: 'm99', label: '新标签', lastMentionMessageId: 'm99' },
        { expression: 'e-new', targetRef: 'm100', label: 'l', lastMentionMessageId: 'm100' },
      ],
    })).state;
    const kept = state.referents.map(r => r.expression);
    expect(kept).toHaveLength(30);
    expect(kept).toContain('e0');
    expect(kept).not.toContain('e1');
    expect(kept[kept.length - 1]).toBe('e-new');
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

  it('裁剪顺序：历史回答先被裁光，约束最后才动', () => {
    const prev = summaryWith({
      priorAnswers: Array.from({ length: 10 }, (_, i) => ({
        messageRef: `m${i}`, summary: bulk(150), evidenceIds: [], limitations: [],
      })),
      constraints: [{
        type: 'language', value: '以后都用中文', scope: 'conversation',
        sourceMessageId: 'm0', status: 'active',
      }],
    });
    const state = apply(prev).state;
    expect(estimateStateTokens(state)).toBeLessThanOrEqual(TOKEN_BUDGET.summaryMax);
    expect(state.priorAnswers.length).toBeLessThan(10);
    expect(state.constraints).toHaveLength(1); // 约束毫发无损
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
});

describe('openThreads 稳定键与显式关闭（A3-c）', () => {
  const seeded = () => summaryWith({
    openThreads: [{ text: '还没查专项债', sourceMessageId: 'm-ask', status: 'open' }],
  });

  it('sourceMessageId 命中：text 换了说法也认作同一条，就地更新不新增', () => {
    const state = apply(seeded(), basePatch({
      upsertOpenThreads: [{ text: '专项债那块还没讲', sourceMessageId: 'm-ask', status: 'open' }],
    })).state;
    expect(state.openThreads).toEqual([
      { text: '专项债那块还没讲', sourceMessageId: 'm-ask', status: 'open' },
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
});
