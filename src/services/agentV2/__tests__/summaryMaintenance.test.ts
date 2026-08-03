/**
 * summaryMaintenance.test.ts — 滚动摘要生产接线编排（P1-6）
 *
 * 全部走注入 deps + 桩 generator，不打网络、不碰真实 DB。触发/回落/失效语义沿用
 * summarizer.ts 既有设计，本文件只验证 maintenance.ts 的编排决策与移出轮切分口径。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  maintainRollingSummary,
  type SummaryMaintenanceDeps,
} from '../summary/maintenance';
import { SUMMARIZER_VERSION, computeSourceHash } from '../summary';
import { trimRecentTurns } from '../context/probeContext';
import { loadProbeContext } from '../context';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  SUMMARY_SCHEMA_VERSION,
  messageRef,
  type ConversationTurn,
  type RollingSummary,
  type SummaryPatch,
} from '../protocol';
import { TOKEN_BUDGET } from '../tokens';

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

function stubDeps(over: Partial<SummaryMaintenanceDeps> & Pick<SummaryMaintenanceDeps, 'generate'>): SummaryMaintenanceDeps {
  return {
    loadRecentTurns: over.loadRecentTurns ?? (async () => []),
    loadRollingSummary: over.loadRollingSummary ?? (async () => null),
    saveRollingSummary: over.saveRollingSummary ?? (async () => {}),
    markSummaryFailed: over.markSummaryFailed,
    generate: over.generate,
    onFailure: over.onFailure,
  };
}

describe('maintainRollingSummary', () => {
  it('未超阈值 → skipped，不调 generator、不落库', async () => {
    const turns = [turn('m1', 'user', 'hi'), turn('m2', 'assistant', '短回答')];
    const generate = vi.fn();
    const saveRollingSummary = vi.fn(async () => {});
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: async () => turns,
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
    const saveRollingSummary = vi.fn(async (_summary: RollingSummary) => {});
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: async () => turns,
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
      sourceHash: computeSourceHash(olderTurns),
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
    const saveRollingSummary = vi.fn(async (_summary: RollingSummary) => {});
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: async () => grown,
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

  it('既有摘要 stale（篡改已覆盖消息内容）→ 重建路径', async () => {
    const turns = fillerTurns(40);
    const kept = trimRecentTurns(turns, TOKEN_BUDGET.recentMax);
    const keptIds = new Set(kept.map(t => t.messageId));
    const olderTurns = turns.filter(t => !keptIds.has(t.messageId));
    expect(olderTurns.length).toBeGreaterThan(0);

    const existing: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      coveredThroughMessageId: olderTurns[olderTurns.length - 1].messageId,
      sourceHash: computeSourceHash(olderTurns),
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };

    // 篡改其中一条已覆盖消息的内容，模拟「编辑已覆盖消息」使摘要 stale
    const tampered = turns.map(t =>
      t.messageId === olderTurns[0].messageId ? { ...t, content: '被编辑过的内容' } : t);

    const generate = vi.fn(async (input: { prev: RollingSummary | null; evictedTurns: ConversationTurn[] }) => ({
      summarizerVersion: SUMMARIZER_VERSION,
      coveredThroughMessageId: input.evictedTurns[input.evictedTurns.length - 1].messageId,
    } satisfies SummaryPatch));
    const saveRollingSummary = vi.fn(async (_summary: RollingSummary) => {});
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: async () => tampered,
      loadRollingSummary: async () => existing,
      generate,
      saveRollingSummary,
    }));

    expect(result).toBe('rebuilt');
    expect(generate).toHaveBeenCalledTimes(1);
    const call = generate.mock.calls[0][0];
    expect(call.prev).toBeNull(); // 重建：从零开始，不是在旧摘要上增量打补丁
    expect(call.evictedTurns.length).toBe(olderTurns.length);
    expect(saveRollingSummary).toHaveBeenCalledTimes(1);
  });

  it('generator 抛错 → 返回 failed，不抛出、不落坏摘要', async () => {
    const turns = fillerTurns(40);
    const saveRollingSummary = vi.fn(async () => {});
    const markSummaryFailed = vi.fn(async () => {});
    const result = await maintainRollingSummary('c1', stubDeps({
      loadRecentTurns: async () => turns,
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
      loadRecentTurns: async () => turns,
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
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      coveredThroughMessageId: olderTurns[olderTurns.length - 1].messageId,
      sourceHash: computeSourceHash(olderTurns),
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
      loadRecentTurns: async () => tampered,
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
      loadRecentTurns: async () => turns,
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
    const saveRollingSummary = vi.fn(async () => {});
    const deps = stubDeps({ loadRecentTurns: async () => turns, generate, saveRollingSummary });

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
      saveRollingSummary: async (summary) => repo.seedRollingSummary(summary),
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
