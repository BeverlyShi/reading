/**
 * summaryMaintenance.test.ts — 滚动摘要生产接线编排（P1-6）
 *
 * 全部走注入 deps + 桩 generator，不打网络、不碰真实 DB。触发/回落/失效语义沿用
 * summarizer.ts 既有设计，本文件只验证 maintenance.ts 的编排决策与移出轮切分口径。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// A3-d：维护各出口的遥测打点。只替换这一个函数，traceAdapter 其余部分保持真身。
const traceSpy = vi.hoisted(() => ({ traceV2SummaryMaintenance: vi.fn() }));
vi.mock('../traceAdapter', async (orig) => {
  const actual = await orig<typeof import('../traceAdapter')>();
  return { ...actual, ...traceSpy };
});

import {
  maintainRollingSummary,
  type SummaryMaintenanceDeps,
} from '../summary/maintenance';
import { SUMMARIZER_VERSION, computeChainedSourceHash } from '../summary';
import { isSummaryUsable, trimRecentTurns } from '../context/probeContext';
import { loadProbeContext } from '../context';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  SUMMARY_SCHEMA_VERSION,
  messageRef,
  type ConversationTurn,
  type RollingSummary,
  type SummaryPatch,
} from '../protocol';
import { TOKEN_BUDGET, estimateTurnTokens } from '../tokens';

const ISO = '2026-07-24T00:00:00.000Z';

function turn(id: string, role: 'user' | 'assistant', content = 'c'): ConversationTurn {
  return { messageId: id, role, content, createdAt: ISO };
}

/** 约 84 token/轮（非 CJK：ceil(320/4)=80 + 4 role 开销），足以堆出超阈值场景 */
function fillerTurns(count: number, startIndex = 0): ConversationTurn[] {
  const content = 'x'.repeat(320);
  return Array.from({ length: count }, (_, i) => {
    const idx = startIndex + i;
    return turn(`f${idx}`, idx % 2 === 0 ? 'user' : 'assistant', content);
  });
}

/**
 * 尊重 limit 的 loadRecentTurns 桩工厂：生产实现（persistence/conversationStore 与
 * testing/InMemoryAgentRepository）都按 limit 截断，桩若无视 limit 就会让「游标滑出
 * 60 条加载窗口」这类长会话场景在测试里根本复现不出来。
 */
function recentTurnsStub(turns: ConversationTurn[]) {
  return async (_id: string, limit = 20) => turns.slice(-limit);
}

function stubDeps(over: Partial<SummaryMaintenanceDeps> & Pick<SummaryMaintenanceDeps, 'generate'>): SummaryMaintenanceDeps {
  return {
    loadRecentTurns: over.loadRecentTurns ?? (async () => []),
    loadRollingSummary: over.loadRollingSummary ?? (async () => null),
    saveRollingSummary: over.saveRollingSummary ?? (async () => 'saved' as const),
    markSummaryFailed: over.markSummaryFailed,
    generate: over.generate,
    onFailure: over.onFailure,
  };
}

describe('maintainRollingSummary', () => {
  it('未超阈值 → skipped，不调 generator、不落库', async () => {
    const turns = [turn('m1', 'user', 'hi'), turn('m2', 'assistant', '短回答')];
    const generate = vi.fn();
    const saveRollingSummary = vi.fn(async () => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate,
      saveRollingSummary,
    }));
    expect(result).toBe('skipped');
    expect(generate).not.toHaveBeenCalled();
    expect(saveRollingSummary).not.toHaveBeenCalled();
  });

  it('超阈值无既有摘要 → 增量路径，evictedTurns 只含最旧段', async () => {
    const turns = fillerTurns(40);
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    const keptIds = new Set(kept.map(t => t.messageId));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(turns.length);

    let seenEvicted: ConversationTurn[] = [];
    const generate = vi.fn(async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => {
      seenEvicted = evictedTurns;
      return {
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      } satisfies SummaryPatch;
    });
    const saveRollingSummary = vi.fn(async (_summary: RollingSummary) => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate,
      saveRollingSummary,
    }));

    expect(result).toBe('updated');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(seenEvicted.length).toBeGreaterThan(0);
    expect(seenEvicted.every(t => !keptIds.has(t.messageId))).toBe(true);
    expect(saveRollingSummary).toHaveBeenCalledTimes(1);
    const saved = saveRollingSummary.mock.calls[0][0];
    expect(saved.status).toBe('current');
  });

  it('既有摘要 + 会话自然增长（无编辑）→ 增量路径，prev 非 null，evictedTurns 只含新移出段（发现2回归用例）', async () => {
    const turns = fillerTurns(40);
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    const keptIds = new Set(kept.map(t => t.messageId));
    const olderTurns = turns.filter(t => !keptIds.has(t.messageId));
    expect(olderTurns.length).toBeGreaterThan(0);

    const existing: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      coveredThroughMessageId: olderTurns[olderTurns.length - 1].messageId,
      sourceHash: computeChainedSourceHash(null, olderTurns),
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };

    // 会话继续、无任何编辑：追加新消息，让保留窗口向前滑动，把此前「保得住」的一些消息
    // 也挤出窗口——这正是发现2要修的场景：olderTurns 本身随会话增长而变化，但内容未变，
    // 不该被误判 stale。
    const grown = [...turns, ...fillerTurns(15, 40)];
    const keptGrown = trimRecentTurns(grown, TOKEN_BUDGET.recentMax);
    const keptGrownIds = new Set(keptGrown.map(t => t.messageId));
    const olderGrown = grown.filter(t => !keptGrownIds.has(t.messageId));
    // 断言前提：olderGrown 确实比 olderTurns 多（窗口滑动纳入了新的历史段）——否则测的
    // 就不是回归场景本身
    expect(olderGrown.length).toBeGreaterThan(olderTurns.length);

    let seenPrev: RollingSummary | null | undefined;
    let seenEvicted: ConversationTurn[] = [];
    const generate = vi.fn(async ({ prev, evictedTurns }: { prev: RollingSummary | null; evictedTurns: ConversationTurn[] }) => {
      seenPrev = prev;
      seenEvicted = evictedTurns;
      return {
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      } satisfies SummaryPatch;
    });
    const saveRollingSummary = vi.fn(async (_summary: RollingSummary) => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(grown),
      loadRollingSummary: async () => existing,
      generate,
      saveRollingSummary,
    }));

    expect(result).toBe('updated');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(seenPrev).toBe(existing); // 增量：在旧摘要上打补丁，不是从零重建
    // evictedTurns 只含「新」移出的一段——不含已被上一份摘要覆盖过的那段
    const coveredIds = new Set(olderTurns.map(t => t.messageId));
    expect(seenEvicted.every(t => !coveredIds.has(t.messageId))).toBe(true);
    expect(seenEvicted.length).toBe(olderGrown.length - olderTurns.length);
    expect(saveRollingSummary).toHaveBeenCalledTimes(1);
  });

  it('既有摘要 status=stale（写侧编辑消息置位）→ 保状态重建路径', async () => {
    const turns = fillerTurns(40);
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    const keptIds = new Set(kept.map(t => t.messageId));
    const olderTurns = turns.filter(t => !keptIds.has(t.messageId));
    expect(olderTurns.length).toBeGreaterThan(0);

    // 用户编辑了一条已覆盖消息：写侧（conversationStore）把摘要行置 stale，
    // 内容变化本身不再由 hash 比对发现——status 是唯一失效通道。
    const existing: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: olderTurns[olderTurns.length - 1].messageId,
      sourceHash: computeChainedSourceHash(null, olderTurns),
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    const edited = turns.map(t =>
      t.messageId === olderTurns[0].messageId ? { ...t, content: '被编辑过的内容' } : t);

    const generate = vi.fn(async (input: { prev: RollingSummary | null; evictedTurns: ConversationTurn[] }) => ({
      summarizerVersion: SUMMARIZER_VERSION,
      coveredThroughMessageId: input.evictedTurns[input.evictedTurns.length - 1].messageId,
    } satisfies SummaryPatch));
    const saveRollingSummary = vi.fn(async (_summary: RollingSummary) => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(edited),
      loadRollingSummary: async () => existing,
      generate,
      saveRollingSummary,
    }));

    expect(result).toBe('rebuilt');
    expect(generate).toHaveBeenCalledTimes(1);
    const call = generate.mock.calls[0][0];
    // 保状态重建：prev 是既有摘要本身，不是 null——窗口外的历史记忆必须留着
    expect(call.prev).toBe(existing);
    expect(call.evictedTurns.length).toBe(olderTurns.length);
    expect(saveRollingSummary).toHaveBeenCalledTimes(1);
    expect(saveRollingSummary.mock.calls[0][0].status).toBe('current');
  });

  it('generator 抛错 → 返回 failed，不抛出、不落坏摘要', async () => {
    const turns = fillerTurns(40);
    const saveRollingSummary = vi.fn(async () => 'saved' as const);
    const markSummaryFailed = vi.fn(async () => {});
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate: async () => { throw new Error('model down'); },
      saveRollingSummary,
      markSummaryFailed,
    }));
    expect(result).toBe('failed');
    expect(saveRollingSummary).not.toHaveBeenCalled();
    expect(markSummaryFailed).toHaveBeenCalledWith('c1');
  });

  it('增量更新失败路径调用 onFailure，入参为原始错误（P1-4）', async () => {
    const turns = fillerTurns(40);
    const error = new Error('model down');
    const onFailure = vi.fn();
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate: async () => { throw error; },
      onFailure,
    }));
    expect(result).toBe('failed');
    expect(onFailure).toHaveBeenCalledWith(error);
  });

  it('重建失败路径（既有摘要 stale）调用 onFailure，入参为原始错误（P1-4）', async () => {
    const turns = fillerTurns(40);
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    const keptIds = new Set(kept.map(t => t.messageId));
    const olderTurns = turns.filter(t => !keptIds.has(t.messageId));

    const existing: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: olderTurns[olderTurns.length - 1].messageId,
      sourceHash: computeChainedSourceHash(null, olderTurns),
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    const tampered = turns.map(t =>
      t.messageId === olderTurns[0].messageId ? { ...t, content: '被编辑过的内容' } : t);

    const error = new Error('rebuild down');
    const onFailure = vi.fn();
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(tampered),
      loadRollingSummary: async () => existing,
      generate: async () => { throw error; },
      onFailure,
    }));
    expect(result).toBe('failed');
    expect(onFailure).toHaveBeenCalledWith(error);
  });

  it('onFailure 自身抛错仍返回 failed（不影响降级路径）', async () => {
    const turns = fillerTurns(40);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate: async () => { throw new Error('model down'); },
      onFailure: () => { throw new Error('onFailure 自身也炸了'); },
    }));
    expect(result).toBe('failed');
  });

  it('in-flight 去重：同会话并发两次，第二次 skipped，generator 只调一次', async () => {
    const turns = fillerTurns(40);
    // deferred 在调用前就构造好，与 generate 何时被真正调用（要经过若干次 await）解耦——
    // 否则同步调用 resolveGenerate 时 generate 可能还没被执行到。
    let resolveGenerate!: (patch: SummaryPatch) => void;
    const deferred = new Promise<SummaryPatch>((resolve) => { resolveGenerate = resolve; });
    const generate = vi.fn(() => deferred);
    const saveRollingSummary = vi.fn(async () => 'saved' as const);
    const deps = stubDeps({ loadRecentTurns: recentTurnsStub(turns), generate, saveRollingSummary });

    const p1 = maintainRollingSummary('c-concurrent', deps);
    const p2 = maintainRollingSummary('c-concurrent', deps);
    resolveGenerate({
      summarizerVersion: SUMMARIZER_VERSION,
      coveredThroughMessageId: turns[0].messageId,
    });
    const results = await Promise.all([p1, p2]);

    expect(results).toContain('skipped');
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

/**
 * P0-2 回归：长会话下的覆盖切分与失效判据。
 *
 * 旧实现拿「重算全量 sourceHash」当 stale 判据，而已覆盖原文会随会话增长滑出 60 条加载
 * 窗口，比对必然对不上——长会话每轮都被误判重建、且重建 prev=null 等于每轮清空长期记忆。
 * 本组用例锁死修复后的口径：切分无缺口无重叠、正常增长恒走增量、失效只认 status。
 * 断言口径一律按「MAINTENANCE_LOAD_LIMIT = 60 条加载窗口内」写（桩已尊重 limit）。
 */
describe('链式 hash 与长会话', () => {
  const emptyState = () => ({
    userProvidedContext: [], constraints: [], decisions: [], referents: [],
    priorAnswers: [], openThreads: [], corrections: [],
  });

  function summaryOf(over: Partial<RollingSummary> & Pick<RollingSummary, 'coveredThroughMessageId'>): RollingSummary {
    return {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      sourceHash: 'seed', state: emptyState(),
      ...over,
    };
  }

  it('① 120 条分 4 轮逐轮维护：各挤出段首尾相接，两两无交集，并集 ∪ 最终 kept = 全量', async () => {
    const all = fillerTurns(120);
    let stored: RollingSummary | null = null;
    const segments: ConversationTurn[][] = [];

    for (let round = 1; round <= 4; round++) {
      const visible = all.slice(0, round * 30);
      const generate = vi.fn(async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => {
        segments.push(evictedTurns);
        return {
          summarizerVersion: SUMMARIZER_VERSION,
          coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
        } satisfies SummaryPatch;
      });
      const result = await maintainRollingSummary('c1', stubDeps({
        loadRecentTurns: recentTurnsStub(visible),
        loadRollingSummary: async () => stored,
        saveRollingSummary: async (s) => { stored = s; return 'saved'; },
        generate,
      }));
      expect(result).toBe('updated');
    }

    expect(segments).toHaveLength(4);
    // 无重叠：各段 id 不相交
    const flat = segments.flat().map(t => t.messageId);
    expect(new Set(flat).size).toBe(flat.length);
    // 无缺口：拼接起来正好是全量的一段前缀，且顺序与原会话一致
    expect(flat).toEqual(all.slice(0, flat.length).map(t => t.messageId));

    // 并集 ∪ 最后一轮的逐字窗口 = 全量（既没漏归纳，也没被摘要与原文同时丢掉）
    const lastVisible = all.slice(-60);
    const finalKept = trimRecentTurns(lastVisible, TOKEN_BUDGET.recentMax).map(t => t.messageId);
    expect([...flat, ...finalKept]).toEqual(all.map(t => t.messageId));
  });

  it('② >60 条无编辑：每轮恒 updated 不 rebuilt，第 1 轮的 constraint 到最后一轮仍在', async () => {
    const all = fillerTurns(120);
    let stored: RollingSummary | null = null;
    const results: string[] = [];

    for (let round = 1; round <= 4; round++) {
      const visible = all.slice(0, round * 30);
      // 只有第一轮往摘要里塞约束，之后各轮都是空 patch——约束能不能活到最后，
      // 全看维护是否一直走增量（重建路径旧实现会把它连同整份状态丢掉）。
      const generate = async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => ({
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
        ...(round === 1
          ? {
            addConstraints: [{
              type: 'language' as const, value: '以后都用中文回答', scope: 'conversation' as const,
              sourceMessageId: all[0].messageId, status: 'active' as const,
            }],
          }
          : {}),
      } satisfies SummaryPatch);
      results.push(await maintainRollingSummary('c1', stubDeps({
        loadRecentTurns: recentTurnsStub(visible),
        loadRollingSummary: async () => stored,
        saveRollingSummary: async (s) => { stored = s; return 'saved'; },
        generate,
      })));
    }

    expect(results).toEqual(['updated', 'updated', 'updated', 'updated']);
    expect(stored!.state.constraints).toEqual([{
      type: 'language', value: '以后都用中文回答', scope: 'conversation',
      sourceMessageId: all[0].messageId, status: 'active',
    }]);
    expect(stored!.version).toBe(4);
  });

  it('③ 置 stale → 停止注入；维护走保状态重建（prev=existing、mode=rebuild），落库回 current', async () => {
    const turns = fillerTurns(40);
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    const keptIds = new Set(kept.map(t => t.messageId));
    const olderTurns = turns.filter(t => !keptIds.has(t.messageId));

    const existing = summaryOf({
      status: 'stale',
      coveredThroughMessageId: olderTurns[olderTurns.length - 1].messageId,
    });
    // stale 期间摘要不可注入：探测环只用近期原文，不拿过时状态冒充权威
    expect(isSummaryUsable(existing)).toBe(false);

    const generate = vi.fn(async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => ({
      summarizerVersion: SUMMARIZER_VERSION,
      coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
    } satisfies SummaryPatch));
    const saveRollingSummary = vi.fn(async (_s: RollingSummary) => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => existing,
      saveRollingSummary,
      generate,
    }));

    expect(result).toBe('rebuilt');
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ prev: existing, mode: 'rebuild' }),
    );
    const saved = saveRollingSummary.mock.calls[0][0];
    expect(saved.status).toBe('current');
    expect(isSummaryUsable(saved)).toBe(true);
  });

  it('④ 重建保留窗口外状态：patch 不含的旧 constraint 仍在落库结果里', async () => {
    const turns = fillerTurns(40);
    const outOfWindowConstraint = {
      type: 'source' as const, value: '只看《资本论》', scope: 'conversation' as const,
      sourceMessageId: 'm-早已滑出窗口', status: 'active' as const,
    };
    const existing = summaryOf({
      status: 'stale',
      coveredThroughMessageId: turns[0].messageId,
      state: { ...emptyState(), constraints: [outOfWindowConstraint] },
    });

    // 重建 patch 完全不提这条约束（模型压根看不到它的原文）——它必须靠 prev 基线活下来
    const saveRollingSummary = vi.fn(async (_s: RollingSummary) => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => existing,
      saveRollingSummary,
      generate: async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => ({
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      } satisfies SummaryPatch),
    }));

    expect(result).toBe('rebuilt');
    expect(saveRollingSummary.mock.calls[0][0].state.constraints).toEqual([outOfWindowConstraint]);
  });

  it('⑤ stale 但窗口内没有待覆盖历史 → skipped（无原文可对齐，不空转重建）', async () => {
    const turns = [turn('m1', 'user', 'hi'), turn('m2', 'assistant', '短回答')];
    expect(trimRecentTurns(turns, TOKEN_BUDGET.recentMax)).toHaveLength(turns.length);

    const generate = vi.fn();
    const saveRollingSummary = vi.fn(async () => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => summaryOf({ status: 'stale', coveredThroughMessageId: 'm0' }),
      generate,
      saveRollingSummary,
    }));

    expect(result).toBe('skipped');
    expect(generate).not.toHaveBeenCalled();
    expect(saveRollingSummary).not.toHaveBeenCalled();
  });
});

/**
 * A3-b：挤出段截断与分批增量。
 *
 * 背景：一条粘贴进来的长文能顶爆单次摘要调用，长会话积压的挤出段也可能远超单批预算。
 * 修法是「单条 clamp + 按 summaryInputMax 切连续批 + 串行叠加 + 全成功才落库」。
 */
describe('挤出段截断与分批（A3-b）', () => {
  /** 每轮约 804 token（3200 个非 CJK 字符 = 800 + 4 role 开销），刚好每 3 轮一批 */
  function longTurns(count: number, startIndex = 0): ConversationTurn[] {
    const content = 'y'.repeat(3200);
    return Array.from({ length: count }, (_, i) => {
      const idx = startIndex + i;
      return turn(`L${idx}`, idx % 2 === 0 ? 'user' : 'assistant', content);
    });
  }

  function olderOf(turns: ConversationTurn[]): ConversationTurn[] {
    const keptIds = new Set(trimRecentTurns(turns, TOKEN_BUDGET.recentMax).map(t => t.messageId));
    return turns.filter(t => !keptIds.has(t.messageId));
  }

  /** 记录每次生成调用拿到的挤出段，并按代码权威口径产出 patch */
  function recordingGenerate(batches: ConversationTurn[][]) {
    return vi.fn(async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => {
      batches.push(evictedTurns);
      return {
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      } satisfies SummaryPatch;
    });
  }

  it('① 单条超长消息 → 生成器拿到的 content 已被截断且带「…」标记', async () => {
    const huge = turn('m-long', 'user', 'x'.repeat(20000)); // 约 5000 token
    const turns = [huge, ...fillerTurns(40, 1)];
    const batches: ConversationTurn[][] = [];
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate: recordingGenerate(batches),
    }));

    expect(result).toBe('updated');
    const seen = batches.flat().find(t => t.messageId === 'm-long');
    expect(seen).toBeDefined();
    expect(seen!.content.length).toBeLessThan(huge.content.length);
    expect(seen!.content.endsWith('…')).toBe(true);
    // 原始对象不被改写（截断只发生在喂给模型的副本上）
    expect(huge.content.length).toBe(20000);
  });

  it('② 挤出段超 summaryInputMax → 多批串行：批次首尾相接、hash 逐批接链、游标=末批末条', async () => {
    const turns = longTurns(8);
    const older = olderOf(turns);
    expect(older.length).toBeGreaterThan(3); // 前提：确实需要切多批

    const batches: ConversationTurn[][] = [];
    const saveRollingSummary = vi.fn(async (_s: RollingSummary) => 'saved' as const);
    const generate = recordingGenerate(batches);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate,
      saveRollingSummary,
    }));

    expect(result).toBe('updated');
    expect(generate.mock.calls.length).toBeGreaterThan(1);
    // 每批都在预算内
    for (const batch of batches) {
      expect(batch.reduce((s, t) => s + estimateTurnTokens(t), 0))
        .toBeLessThanOrEqual(TOKEN_BUDGET.summaryInputMax);
    }
    // 批次首尾相接、无重叠，拼起来正好是挤出段的一段前缀
    const flat = batches.flat().map(t => t.messageId);
    expect(new Set(flat).size).toBe(flat.length);
    expect(flat).toEqual(older.slice(0, flat.length).map(t => t.messageId));

    // 全部成功后只写一次库
    expect(saveRollingSummary).toHaveBeenCalledTimes(1);
    const saved = saveRollingSummary.mock.calls[0][0];
    // 链式 hash 逐批接链（批序=消息序）；注意 hash(hash(p,b1),b2) ≠ hash(p, b1∪b2)，
    // 这无害——hash 只做血统打点，不参与失效判定（判定走 status）。
    let expectedHash: string | null = null;
    for (const batch of batches) expectedHash = computeChainedSourceHash(expectedHash, batch);
    expect(saved.sourceHash).toBe(expectedHash);
    expect(saved.sourceHash).not.toBe(computeChainedSourceHash(null, batches.flat()));
    // 覆盖游标恒为「本轮最后处理批的末条」
    expect(saved.coveredThroughMessageId).toBe(flat[flat.length - 1]);
    // version 一次跳 N（N=批数）：版本号只比新旧，不要求连续
    expect(saved.version).toBe(batches.length);
  });

  it('③ 超 3 批 → 本轮只推进 3 批，余料下一轮捡起且与本轮无重叠', async () => {
    const turns = longTurns(20);
    const older = olderOf(turns);
    let stored: RollingSummary | null = null;

    const round1: ConversationTurn[][] = [];
    expect(await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (s) => { stored = s; return 'saved'; },
      generate: recordingGenerate(round1),
    }))).toBe('updated');
    expect(round1).toHaveLength(3); // 硬上限 MAX_BATCHES_PER_RUN

    const round1Ids = round1.flat().map(t => t.messageId);
    expect(round1Ids.length).toBeLessThan(older.length); // 确有余料

    const round2: ConversationTurn[][] = [];
    expect(await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (s) => { stored = s; return 'saved'; },
      generate: recordingGenerate(round2),
    }))).toBe('updated');

    const round2Ids = round2.flat().map(t => t.messageId);
    // 无重叠、无缺口：两轮拼起来仍是挤出段的连续前缀
    expect(round1Ids.filter(id => round2Ids.includes(id))).toEqual([]);
    expect([...round1Ids, ...round2Ids])
      .toEqual(older.slice(0, round1Ids.length + round2Ids.length).map(t => t.messageId));
  });

  it('④ 第二批失败 → failed，库中摘要保持维护前原值（不落半截）', async () => {
    const turns = longTurns(8);
    const before: RollingSummary = {
      conversationId: 'c1', version: 7, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      coveredThroughMessageId: 'm-维护前', sourceHash: '维护前',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    let stored: RollingSummary = before;

    let calls = 0;
    const saveRollingSummary = vi.fn(async (s: RollingSummary) => { stored = s; return 'saved' as const; });
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => stored,
      saveRollingSummary,
      generate: async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => {
        calls += 1;
        if (calls === 2) throw new Error('第二批模型挂了');
        return {
          summarizerVersion: SUMMARIZER_VERSION,
          coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
        } satisfies SummaryPatch;
      },
    }));

    expect(result).toBe('failed');
    expect(calls).toBe(2);
    expect(saveRollingSummary).not.toHaveBeenCalled();
    expect(stored).toBe(before);
  });

  it('⑤ stale 重建同样分批：首批 mode=rebuild 重锚，后续批 mode=update 叠加', async () => {
    const turns = longTurns(8);
    const existing: RollingSummary = {
      conversationId: 'c1', version: 2, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: 'm0', sourceHash: 'old',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    const modes: Array<string | undefined> = [];
    const generate = vi.fn(async ({ evictedTurns, mode }: { evictedTurns: ConversationTurn[]; mode?: string }) => {
      modes.push(mode);
      // 超长内容必须已被 clamp——重建路径也走同一套截断
      expect(evictedTurns.every(t => t.content.length <= 3200)).toBe(true);
      return {
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      } satisfies SummaryPatch;
    });
    const saveRollingSummary = vi.fn(async (_s: RollingSummary) => 'saved' as const);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => existing,
      saveRollingSummary,
      generate,
    }));

    expect(result).toBe('rebuilt');
    expect(modes.length).toBeGreaterThan(1);
    expect(modes[0]).toBe('rebuild');
    expect(modes.slice(1).every(m => m === 'update')).toBe(true);
    expect(saveRollingSummary).toHaveBeenCalledTimes(1);
  });

  it('⑥ 重建有余料（超 3 批）→ 落库保持 stale，下一轮继续走重建（A3-e）', async () => {
    const turns = longTurns(20);
    const older = olderOf(turns);
    const existing: RollingSummary = {
      conversationId: 'c1', version: 2, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: 'm0', sourceHash: 'old',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    let stored: RollingSummary = existing;

    const round1: ConversationTurn[][] = [];
    expect(await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (s) => { stored = s; return 'saved'; },
      generate: recordingGenerate(round1),
    }))).toBe('rebuilt');
    expect(round1).toHaveLength(3); // 被 MAX_BATCHES_PER_RUN 截断
    expect(round1.flat().length).toBeLessThan(older.length); // 确有余料
    // 尾段还没按 rebuild 口径对齐过：写回 current 等于宣称「已全部重建完」，
    // 下一轮就只走增量，那段永远拿不到重建。
    expect(stored.status).toBe('stale');

    // 下一轮仍走重建路径（而不是退化成增量），且从余料处**续跑**——每轮重做同样的头三批
    // 会让 status 永远停在 stale、摘要永远不可注入。
    const round2: ConversationTurn[][] = [];
    const modes: Array<string | undefined> = [];
    expect(await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (s) => { stored = s; return 'saved'; },
      generate: async ({ evictedTurns, mode }: { evictedTurns: ConversationTurn[]; mode?: string }) => {
        modes.push(mode);
        round2.push(evictedTurns);
        return {
          summarizerVersion: SUMMARIZER_VERSION,
          coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
        } satisfies SummaryPatch;
      },
    }))).toBe('rebuilt');
    expect(modes[0]).toBe('rebuild'); // 尾段同样拿到 rebuild 口径
    const round1Ids = round1.flat().map(t => t.messageId);
    const round2Ids = round2.flat().map(t => t.messageId);
    expect(round1Ids.filter(id => round2Ids.includes(id))).toEqual([]); // 不重做头三批
    expect([...round1Ids, ...round2Ids])
      .toEqual(older.slice(0, round1Ids.length + round2Ids.length).map(t => t.messageId));
  });

  it('⑦ 续跑期间用户又编辑了已重建的前缀 → hash 对不上，退回整段重建', async () => {
    const turns = longTurns(20);
    const existing: RollingSummary = {
      conversationId: 'c1', version: 2, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: 'm0', sourceHash: 'old',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    let stored: RollingSummary = existing;

    const round1: ConversationTurn[][] = [];
    await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (s) => { stored = s; return 'saved'; },
      generate: recordingGenerate(round1),
    }));
    expect(stored.status).toBe('stale');

    // 用户编辑了首批里的一条消息：前缀内容变了 → 续跑判据（前缀链 hash）失配
    const firstId = round1[0][0].messageId;
    const edited = turns.map(t => (t.messageId === firstId ? { ...t, content: '改过了' } : t));
    const round2: ConversationTurn[][] = [];
    await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(edited),
      loadRollingSummary: async () => stored,
      saveRollingSummary: async (s) => { stored = s; return 'saved'; },
      generate: recordingGenerate(round2),
    }));
    expect(round2[0][0].messageId).toBe(firstId); // 从头重建，不是接着往下跑
  });

  it('⑧ 重建首批的 ref 校验域是 olderTurns 全量，不是当前这一批（A3-e）', async () => {
    const turns = longTurns(8);
    const older = olderOf(turns);
    const existing: RollingSummary = {
      conversationId: 'c1', version: 2, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: 'm0', sourceHash: 'old',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    // 首批只看得到 older 的前几条，但模型引用的是 older 里靠后的一条消息——
    // 校验域若跟着批走，这条合法引用会被当成编造拒收。
    const lateId = older[older.length - 1].messageId;
    const saveRollingSummary = vi.fn(async (_s: RollingSummary) => 'saved' as const);
    let firstBatch: ConversationTurn[] = [];
    let call = 0;
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => existing,
      saveRollingSummary,
      generate: async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => {
        call += 1;
        if (call === 1) firstBatch = evictedTurns;
        return {
          summarizerVersion: SUMMARIZER_VERSION,
          coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
          ...(call === 1
            ? {
              addConstraints: [{
                type: 'source' as const, value: '只用书里的内容', scope: 'conversation' as const,
                sourceMessageId: lateId, status: 'active' as const,
              }],
            }
            : {}),
        } satisfies SummaryPatch;
      },
    }));

    expect(result).toBe('rebuilt');
    // 前提：被引用的那条确实不在首批里（否则测不出校验域被收窄的问题）
    expect(firstBatch.some(t => t.messageId === lateId)).toBe(false);
    expect(saveRollingSummary.mock.calls[0][0].state.constraints).toEqual([{
      type: 'source', value: '只用书里的内容', scope: 'conversation',
      sourceMessageId: lateId, status: 'active',
    }]);
  });
});

describe('维护出口遥测（A3-d）', () => {
  beforeEach(() => {
    traceSpy.traceV2SummaryMaintenance.mockClear();
  });

  it('skipped 出口也打点（「摘要一直没更新」的第一手证据）', async () => {
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub([turn('m1', 'user', 'hi')]),
      generate: vi.fn(),
    }));
    expect(result).toBe('skipped');
    expect(traceSpy.traceV2SummaryMaintenance).toHaveBeenCalledWith(
      'c1', expect.objectContaining({ result: 'skipped', batches: 0 }),
    );
  });

  it('updated 出口带批数、命中/拒收计数与裁剪后 state 体积', async () => {
    const turns = fillerTurns(40);
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      generate: async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => ({
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
        addConstraints: [
          {
            type: 'language' as const, value: '用中文', scope: 'conversation' as const,
            sourceMessageId: turns[0].messageId, status: 'active' as const,
          },
          // 枚举越界 → 外形拒收；假 id → ref 拒收
          { type: '语言' as never, value: 'x', scope: 'turn' as const, sourceMessageId: turns[0].messageId, status: 'active' as const },
          { type: 'source' as const, value: 'y', scope: 'turn' as const, sourceMessageId: 'm-编的', status: 'active' as const },
        ],
      } satisfies SummaryPatch),
    }));

    expect(result).toBe('updated');
    // 用下标而非 Array.prototype.at：tsconfig 的 lib 目标尚未到 ES2022
    const calls = traceSpy.traceV2SummaryMaintenance.mock.calls;
    const info = calls[calls.length - 1][1];
    expect(info.result).toBe('updated');
    expect(info.batches).toBeGreaterThanOrEqual(1);
    expect(info.fieldCounts.constraints).toBe(1);
    expect(info.rejectedByShape).toBe(1);
    expect(info.rejectedByRef).toBe(1);
    expect(info.stateTokens).toBeGreaterThan(0);
  });

  it('failed 出口打点', async () => {
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(fillerTurns(40)),
      generate: async () => { throw new Error('model down'); },
    }));
    expect(result).toBe('failed');
    expect(traceSpy.traceV2SummaryMaintenance).toHaveBeenCalledWith(
      'c1', expect.objectContaining({ result: 'failed' }),
    );
  });

  it('rebuilt 出口打点', async () => {
    const turns = fillerTurns(40);
    const existing: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: 'm0', sourceHash: 'h',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: recentTurnsStub(turns),
      loadRollingSummary: async () => existing,
      generate: async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => ({
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      } satisfies SummaryPatch),
    }));
    expect(result).toBe('rebuilt');
    expect(traceSpy.traceV2SummaryMaintenance).toHaveBeenCalledWith(
      'c1', expect.objectContaining({ result: 'rebuilt', batches: expect.any(Number) }),
    );
  });
});

describe('集成：摘要维护产出被探测上下文消费（真实 buildProbeContext/loadProbeContext 链路）', () => {
  it('摘要落库后，含远距离指代的问题命中 recalledTurns（证明摘要→召回链路端到端贯通）', async () => {
    const repo = new InMemoryAgentRepository();
    const early = turn('m-early', 'user', '第一句提问');
    const target = turn('m-target', 'assistant', '规模扩张会降低成本');
    const turns = [early, target, ...fillerTurns(40, 100)];
    repo.seedRecentTurns('conversation-1', turns);

    // 确认 m-target 确实会被移出逐字窗口、落入摘要覆盖范围（不然测的就不是摘要注入这条路径）
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    expect(kept.some(t => t.messageId === 'm-target')).toBe(false);

    // generator 按 summarizer.ts buildPrompt 的实际措辞产出裸 messageId（不带 message: 前缀）——
    // refValidatorFromTurns 现在接受这种形态，applySummaryPatch 落库前会归一化为 message:<id>，
    // recall.ts 的 parseRef 才能读到稳定的单一格式。
    const generate = vi.fn(async ({ evictedTurns }: { evictedTurns: ConversationTurn[] }) => ({
      summarizerVersion: SUMMARIZER_VERSION,
      coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
      upsertReferents: [{
        expression: '第二个观点',
        targetRef: 'm-target',
        label: '规模扩张会降低成本',
        lastMentionMessageId: 'm-target',
      }],
    } satisfies SummaryPatch));

    const result = await maintainRollingSummary('conversation-1', {
      loadRecentTurns: (id, limit) => repo.loadRecentTurns(id, limit),
      loadRollingSummary: id => repo.loadRollingSummary(id),
      saveRollingSummary: async (summary) => { repo.seedRollingSummary(summary); return 'saved'; },
      generate,
    });
    expect(result).toBe('updated');

    // 落库形态已归一为 message:<id> 前缀（约定见 patch.ts normalizeTargetRef）
    const saved = await repo.loadRollingSummary('conversation-1');
    expect(saved?.state.referents).toEqual([
      { expression: '第二个观点', targetRef: messageRef('m-target'), label: '规模扩张会降低成本', lastMentionMessageId: 'm-target' },
    ]);

    const task = frozenTask();
    task.request.userMessage = '展开说说第二个观点';
    const ctx = await loadProbeContext(repo, task);

    expect(ctx.memory.rollingSummary?.status).toBe('current');
    expect(ctx.memory.recalledTurns).toEqual([
      { ref: messageRef('m-target'), role: 'assistant', excerpt: '规模扩张会降低成本' },
    ]);
  });
});
