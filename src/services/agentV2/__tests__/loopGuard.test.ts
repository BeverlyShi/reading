/**
 * loopGuard.test.ts — research/loopGuard.ts 单测（BEV-375）
 *
 * 前半段用纯内存桩（不打库）直测五项触发条件与 blocked 直判、continue 放行；
 * 后半段换真实 SQLite 后端（同 loopDriver.test.ts 的手法）证明「连续无进展」判定从持久化
 * 事实派生——两个各自独立构造的 LoopGuard 实例读同一份库数据，裁决完全一致，不依赖任何
 * 内存态（模拟跨进程重建）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../db';

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../persistence/agentDb', async (orig) => {
  const actual = await orig<typeof import('../persistence/agentDb')>();
  return {
    ...actual,
    agentDb: async () => holder.db,
    requireAgentDb: async (operation: string) => {
      if (!holder.db) throw new actual.AgentPersistenceUnavailableError(operation);
      return holder.db;
    },
  };
});

import { registryStore, transcriptStore } from '../persistence';
import { createLoopGuard, DEFAULT_LOOP_LIMITS, type ResearchLoopLimits } from '../research/loopGuard';
import { COVERAGE_SEARCH_CALLS_BUDGET, SINGLE_POINT_SEARCH_CALLS_BUDGET } from '../research/limits';
import type {
  ResearchBudgetState,
  SearchCandidateRecord,
  TranscriptEntry,
  TranscriptToolCall,
} from '../protocol';

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
}

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
});

const SESSION_ID = 'research:t1';

function budget(overrides: Partial<ResearchBudgetState> = {}): ResearchBudgetState {
  return {
    limits: { searchCalls: 12, pageReads: 6 },
    spentSearchCalls: 0,
    spentPageReads: 0,
    turnCount: 1,
    elapsedMs: 0,
    ...overrides,
  };
}

function candidate(citable: boolean): SearchCandidateRecord {
  return {
    candidateRef: `cand_${citable ? 'y' : 'n'}`,
    actionId: 'a1',
    researchSessionId: SESSION_ID,
    sourceType: 'book',
    citable,
    snippet: 's',
    sourceFacts: {},
    aliasOrdinal: 1,
  };
}

function protocolTranscript(codes: string[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [{
    kind: 'assistant', turnIndex: 0, ordinal: 0,
    toolCalls: [{ toolUseId: 'begin', tool: 'begin_research', input: {} }],
  }, {
    kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'begin', content: 'research started',
  }];
  codes.forEach((code, index) => {
    const turnIndex = index + 1;
    const toolUseId = `repair-${turnIndex}`;
    entries.push(
      {
        kind: 'assistant', turnIndex, ordinal: 0,
        toolCalls: [{ toolUseId, tool: 'search_books', input: { query: 'q' } }],
      },
      {
        kind: 'tool_result', turnIndex, ordinal: 1, toolUseId,
        content: `status: rejected\nrejection: ${code}`,
        isError: true,
        errorCode: code,
      },
    );
  });
  return entries;
}

const ENTRANCE_ASSESSMENT = {
  answerDimensions: [
    { id: 'd1', label: '定义', necessity: 'required', status: 'missing', supportingAliases: [] },
    { id: 'd2', label: '例证', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
};

/** 把 d1 从 missing 推到 supported——同一份 patch 第二次提交起就是 no-op */
const D1_PATCHES = [{ dimensionId: 'd1', supportingAliases: ['src_1'] }];

type ProgressTurnSpec =
  | { kind: 'search' }
  | { kind: 'search_rejected'; code: string }
  | { kind: 'update_rejected'; code: string }
  | { kind: 'update'; patches: Array<{ dimensionId: string; supportingAliases: string[] }> };

/**
 * 带入口清单的 transcript：turn 0 的 begin_research 建立两个 required 维度，turn 1..n 按 spec
 * 生成。update 轮同时带一次 open-gap 检索（生产里 landProgressUpdates 要求如此），检索结果
 * 恒为零命中，从而把「该轮算不算进展」完全交给 update 的实质性判定。
 */
function progressTranscript(specs: ProgressTurnSpec[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [{
    kind: 'assistant', turnIndex: 0, ordinal: 0,
    toolCalls: [{ toolUseId: 'begin', tool: 'begin_research', input: { assessment: ENTRANCE_ASSESSMENT } }],
  }, {
    kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'begin', content: 'research started',
  }];
  specs.forEach((spec, index) => {
    const turnIndex = index + 1;
    const updateId = `u-${turnIndex}`;
    if (spec.kind === 'update_rejected') {
      entries.push(
        {
          kind: 'assistant', turnIndex, ordinal: 0,
          toolCalls: [{ toolUseId: updateId, tool: 'update_research_progress', input: { patches: D1_PATCHES } }],
        },
        {
          kind: 'tool_result', turnIndex, ordinal: 1, toolUseId: updateId,
          content: `status: rejected\nrejection: ${spec.code}`, isError: true, errorCode: spec.code,
        },
      );
      return;
    }
    const searchId = `s-${turnIndex}`;
    const toolCalls: TranscriptToolCall[] = [
      { toolUseId: searchId, tool: 'search_books', input: { query: `q${turnIndex}`, gapId: 'd1' } },
    ];
    if (spec.kind === 'update') {
      toolCalls.push({ toolUseId: updateId, tool: 'update_research_progress', input: { patches: spec.patches } });
    }
    entries.push({ kind: 'assistant', turnIndex, ordinal: 0, toolCalls });
    entries.push(spec.kind === 'search_rejected'
      ? {
          kind: 'tool_result', turnIndex, ordinal: 1, toolUseId: searchId,
          content: `status: rejected\nrejection: ${spec.code}`, isError: true, errorCode: spec.code,
        }
      : { kind: 'tool_result', turnIndex, ordinal: 1, toolUseId: searchId, content: 'status: empty' });
    if (spec.kind === 'update') {
      entries.push({
        kind: 'tool_result', turnIndex, ordinal: 2, toolUseId: updateId,
        content: 'status: ok\nresearch progress updated',
      });
    }
  });
  return entries;
}

describe('createLoopGuard · 纯逻辑（内存桩）', () => {
  it('未触发任何维度 → continue', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 1, budget: budget(),
    });
    expect(verdict).toBe('continue');
  });

  it('轮次耗尽 → force_closure，dimension=max_turns', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: DEFAULT_LOOP_LIMITS.maxTurns + 1,
      budget: budget({ turnCount: DEFAULT_LOOP_LIMITS.maxTurns + 1 }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_turns' } });
  });

  it('检索预算耗尽 → force_closure，dimension=max_search_calls', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 1,
      budget: budget({ spentSearchCalls: DEFAULT_LOOP_LIMITS.maxSearchCalls }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_search_calls' } });
  });

  it('翻页预算耗尽 → force_closure，dimension=max_page_reads', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 1,
      budget: budget({ spentPageReads: DEFAULT_LOOP_LIMITS.maxPageReads }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_page_reads' } });
  });

  it('墙钟耗尽 → force_closure，dimension=max_elapsed_ms', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 1,
      budget: budget({ elapsedMs: DEFAULT_LOOP_LIMITS.maxElapsedMs }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_elapsed_ms' } });
  });

  it('连续 N 轮语义零新增候选 → force_closure，dimension=no_progress', async () => {
    const limits: ResearchLoopLimits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 };
    const guard = createLoopGuard(limits, {
      // turnCount=3：检查 turn 2、turn 1；turn 2 干脆不在 map 里（整轮全被拒，无任何候选关联）
      newCandidateCountsByTurn: async () => new Map([[0, 5], [1, 0]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 3, budget: budget({ turnCount: 3 }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });

  it('连续重复查询拒绝以 duplicate_query_loop 可观测收口', async () => {
    const limits: ResearchLoopLimits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 };
    const guard = createLoopGuard(limits, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => protocolTranscript(['duplicate_query', 'duplicate_query']),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 3, budget: budget({ turnCount: 3 }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'duplicate_query_loop' } });
  });

  it('只有 begin_research 的入口轮 + query_language_mismatch 修复轮不消耗语义 no-progress', async () => {
    const limits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 1 };
    const guard = createLoopGuard(limits, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => protocolTranscript(['query_language_mismatch']),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 2, budget: budget({ turnCount: 2 }),
    });
    expect(verdict).toBe('continue');
  });

  // 行为变化（阶段 0 第 6 项 → 阶段 3 原子切换）：判据先从「成功落地的 update」收紧为「实质
  // 推进了 ResearchProgress 的 update」，阶段 3 起**任何 update 都不算 evidence progress**——
  // canonical 状态的唯一写入者是受校验的 Gate 判定，进度声明本身从来不是证据进展。新运行的
  // 工具面已无此工具；旧 transcript 恢复时统一按新语义判（不保留旧语义，避免同一份持久化事实
  // 在两套判据下给出两种空转结论）。
  it('实质推进的 update_research_progress 也不再算进展（阶段 3：任何 update 都不算证据进展）', async () => {
    const guard = createLoopGuard({ ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 1 }, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => progressTranscript([{ kind: 'update', patches: D1_PATCHES }]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    expect(await guard.check({
      researchSessionId: SESSION_ID, turnCount: 2, budget: budget({ turnCount: 2 }),
    })).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });

  it('no-op 的 update_research_progress 连续 N 轮 → 仍判 no_progress（不能靠空 patch 续命）', async () => {
    // turn 1 实质落位 d1；turn 2、3 重复提交同一份 patch，状态不再变化
    const transcript = progressTranscript([
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
    ]);
    const guard = createLoopGuard({ ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 }, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => transcript,
      citableCandidatesForSession: async () => [candidate(true)],
    });
    expect(await guard.check({
      researchSessionId: SESSION_ID, turnCount: 4, budget: budget({ turnCount: 4 }),
    })).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });

  it('no-op update 轮触发收口但会话无 citable 候选 → blocked no_usable_evidence', async () => {
    const transcript = progressTranscript([
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
    ]);
    const guard = createLoopGuard({ ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 }, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => transcript,
      citableCandidatesForSession: async () => [],
    });
    expect(await guard.check({
      researchSessionId: SESSION_ID, turnCount: 4, budget: budget({ turnCount: 4 }),
    })).toMatchObject({ blocked: { reasonCode: 'no_usable_evidence' } });
  });

  it('同轮登记了新候选 → 无论 update 是否 no-op 都算进展', async () => {
    const transcript = progressTranscript([
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
    ]);
    const guard = createLoopGuard({ ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 }, {
      newCandidateCountsByTurn: async () => new Map([[3, 2]]),
      loadTranscript: async () => transcript,
      citableCandidatesForSession: async () => [candidate(true)],
    });
    expect(await guard.check({
      researchSessionId: SESSION_ID, turnCount: 4, budget: budget({ turnCount: 4 }),
    })).toBe('continue');
  });

  it('multiple_progress_updates / invalid_progress_update 连续两轮 → protocol_repair_exhausted', async () => {
    // 行为变化（阶段 0 第 7 项）：这两个 code 原本不在可修复协议拒绝集合里，被当成语义无进展
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => progressTranscript([
        { kind: 'update_rejected', code: 'multiple_progress_updates' },
        { kind: 'update_rejected', code: 'invalid_progress_update' },
      ]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    expect(await guard.check({
      researchSessionId: SESSION_ID, turnCount: 3, budget: budget({ turnCount: 3 }),
    })).toMatchObject({ forceClosure: { dimension: 'protocol_repair_exhausted' } });
  });

  it('progress 协议拒绝轮夹在两轮语义无进展中间：不消耗语义预算（但也不打断连续性）', async () => {
    const transcript = progressTranscript([
      { kind: 'search' },
      { kind: 'update_rejected', code: 'invalid_progress_update' },
      { kind: 'search' },
    ]);
    const deps = {
      newCandidateCountsByTurn: async () => new Map<number, number>(),
      loadTranscript: async () => transcript,
      citableCandidatesForSession: async () => [candidate(true)],
    };
    const stats = { researchSessionId: SESSION_ID, turnCount: 4, budget: budget({ turnCount: 4 }) };
    // 语义无进展只累计 2 轮：预算给 3 时不该收口（修复前协议轮也算一轮，凑够 3 会误判）
    expect(await createLoopGuard(
      { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 3 }, deps,
    ).check(stats)).toBe('continue');
    // 协议轮不重置计数：预算给 2 时前后两轮语义无进展仍然连得上
    expect(await createLoopGuard(
      { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 }, deps,
    ).check(stats)).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });

  it('连续协议修复达到独立上限 → protocol_repair_exhausted，不会无限绕过 no-progress', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => protocolTranscript(['assessment_mismatch', 'assessment_structure_changed']),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 3, budget: budget({ turnCount: 3 }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'protocol_repair_exhausted' } });
  });

  it('真实 empty 与协议拒绝混在同轮时仍算语义 no-progress', async () => {
    const transcript = protocolTranscript(['query_language_mismatch']);
    const assistant = transcript.find(entry => entry.kind === 'assistant' && entry.turnIndex === 1);
    if (!assistant || assistant.kind !== 'assistant') throw new Error('fixture assistant missing');
    assistant.toolCalls.push({ toolUseId: 'empty-1', tool: 'search_books', input: { query: 'q2' } });
    transcript.push({
      kind: 'tool_result', turnIndex: 1, ordinal: 2, toolUseId: 'empty-1', content: 'status: empty',
    });
    const limits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 1 };
    const guard = createLoopGuard(limits, {
      newCandidateCountsByTurn: async () => new Map(),
      loadTranscript: async () => transcript,
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 2, budget: budget({ turnCount: 2 }),
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });

  it('历史轮数不足 N 轮 → 不判无进展（即使已有轮次全零）', async () => {
    const limits: ResearchLoopLimits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 3 };
    const guard = createLoopGuard(limits, {
      newCandidateCountsByTurn: async () => new Map(),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID, turnCount: 2, budget: budget({ turnCount: 2 }),
    });
    expect(verdict).toBe('continue');
  });

  it('触发即 blocked 直判：force_closure 命中但会话内无 citable 候选 → blocked no_usable_evidence', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map(),
      citableCandidatesForSession: async () => [],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: DEFAULT_LOOP_LIMITS.maxTurns + 1,
      budget: budget({ turnCount: DEFAULT_LOOP_LIMITS.maxTurns + 1 }),
    });
    expect(verdict).toMatchObject({ blocked: { reasonCode: 'no_usable_evidence' } });
  });
});

describe('createLoopGuard · coverage 任务预算硬闸（延迟优化第二轮）', () => {
  it('evidenceGoal=coverage：轮次上限收紧到 5，未到 DEFAULT_LOOP_LIMITS.maxTurns 就已 force_closure', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 6,
      budget: budget({ turnCount: 6 }),
      evidenceGoal: 'coverage',
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_turns' } });
  });

  it('evidenceGoal=coverage：检索预算上限收紧到 COVERAGE_SEARCH_CALLS_BUDGET（4，P0-4b 起不含 bootstrap），未到默认 12 就已 force_closure', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 1,
      budget: budget({ spentSearchCalls: COVERAGE_SEARCH_CALLS_BUDGET }),
      evidenceGoal: 'coverage',
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_search_calls' } });
  });

  it('evidenceGoal=relevance（或未传）：轮次/检索仍走 DEFAULT_LOOP_LIMITS，5 轮/5 次检索不触发', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3], [1, 1], [2, 1], [3, 1], [4, 1]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 5,
      budget: budget({ turnCount: 5, spentSearchCalls: COVERAGE_SEARCH_CALLS_BUDGET }),
      evidenceGoal: 'relevance',
    });
    expect(verdict).toBe('continue');
  });
});

describe('createLoopGuard · 单点题复杂度分级预算（延迟优化第三轮）', () => {
  it('complexity=single_point：轮次上限收紧到 3，未到 DEFAULT_LOOP_LIMITS.maxTurns 就已 force_closure', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 4,
      budget: budget({ turnCount: 4 }),
      complexity: 'single_point',
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_turns' } });
  });

  it('complexity=single_point：Turn 0 不占研究轮次，两个 Researcher 轮后仍可继续', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[1, 1], [2, 1]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 3,
      budget: budget({ turnCount: 3 }),
      complexity: 'single_point',
    });
    expect(verdict).toBe('continue');
  });

  it('complexity=single_point：检索预算上限收紧到 SINGLE_POINT_SEARCH_CALLS_BUDGET（5），未到默认 12 就已 force_closure', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 1,
      budget: budget({ spentSearchCalls: SINGLE_POINT_SEARCH_CALLS_BUDGET }),
      complexity: 'single_point',
    });
    expect(verdict).toMatchObject({ forceClosure: { dimension: 'max_search_calls' } });
  });

  it('complexity=multi_part（或未传）：轮次/检索仍走 DEFAULT_LOOP_LIMITS，3 轮/5 次检索不触发', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3], [1, 1], [2, 1]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 3,
      budget: budget({ turnCount: 3, spentSearchCalls: SINGLE_POINT_SEARCH_CALLS_BUDGET }),
      complexity: 'multi_part',
    });
    expect(verdict).toBe('continue');
  });

  it('evidenceGoal=coverage 优先级高于 complexity=single_point：轮次上限用 coverage 的 5，不是 single_point 的 3', async () => {
    const guard = createLoopGuard(DEFAULT_LOOP_LIMITS, {
      newCandidateCountsByTurn: async () => new Map([[0, 3], [1, 1], [2, 1]]),
      citableCandidatesForSession: async () => [candidate(true)],
    });
    const verdict = await guard.check({
      researchSessionId: SESSION_ID,
      turnCount: 3,
      budget: budget({ turnCount: 3 }),
      evidenceGoal: 'coverage',
      complexity: 'single_point',
    });
    // coverage 的 maxTurns=5，第 3 轮尚未耗尽——若误用 single_point 的 3 会在此判 force_closure
    expect(verdict).toBe('continue');
  });
});

// ── 跨"进程"不归零：真实 SQLite 后端（同一份持久化数据，两个独立 guard 实例）─────

describe('createLoopGuard · 连续无进展跨"进程"不归零（真实 SQLite）', () => {
  it('协议修复预算从持久化 transcript 重建，两个 guard 实例得到同一裁决', async () => {
    const now = Date.now();
    const db = holder.db as { execute: (sql: string, params?: unknown[]) => Promise<unknown> };
    await db.execute(
      'INSERT INTO agent_conversations (id, created_at, updated_at) VALUES (?, ?, ?)',
      ['conv-protocol', now, now],
    );
    await db.execute(
      `INSERT INTO agent_research_sessions
         (research_session_id, task_id, conversation_id, status, created_at, updated_at, contract, budget_limits, elapsed_ms)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, 0)`,
      [SESSION_ID, 't1', 'conv-protocol', now, now, '{}', '{"searchCalls":12,"pageReads":6}'],
    );
    for (const entry of protocolTranscript(['query_language_mismatch', 'assessment_mismatch'])) {
      await transcriptStore.upsertTranscriptEntry(SESSION_ID, entry);
    }
    const deps = {
      newCandidateCountsByTurn: registryStore.newCandidateCountsByTurn,
      loadTranscript: transcriptStore.loadTranscript,
      citableCandidatesForSession: async () => [candidate(true)],
    };
    const stats = {
      researchSessionId: SESSION_ID, turnCount: 3, budget: budget({ turnCount: 3 }),
    };
    const verdictA = await createLoopGuard(DEFAULT_LOOP_LIMITS, deps).check(stats);
    const verdictB = await createLoopGuard(DEFAULT_LOOP_LIMITS, deps).check(stats);
    expect(verdictA).toEqual(verdictB);
    expect(verdictA).toMatchObject({ forceClosure: { dimension: 'protocol_repair_exhausted' } });
  });

  it('update 轮的判定从持久化 transcript 重建，两个 guard 实例得到同一裁决（fresh/resume 不分叉）', async () => {
    const now = Date.now();
    const db = holder.db as { execute: (sql: string, params?: unknown[]) => Promise<unknown> };
    await db.execute(
      'INSERT INTO agent_conversations (id, created_at, updated_at) VALUES (?, ?, ?)',
      ['conv-noop', now, now],
    );
    await db.execute(
      `INSERT INTO agent_research_sessions
         (research_session_id, task_id, conversation_id, status, created_at, updated_at, contract, budget_limits, elapsed_ms)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, 0)`,
      [SESSION_ID, 't1', 'conv-noop', now, now, '{}', '{"searchCalls":12,"pageReads":6}'],
    );
    const transcript = progressTranscript([
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
      { kind: 'update', patches: D1_PATCHES },
    ]);
    for (const entry of transcript) {
      await transcriptStore.upsertTranscriptEntry(SESSION_ID, entry);
    }
    const deps = {
      newCandidateCountsByTurn: registryStore.newCandidateCountsByTurn,
      loadTranscript: transcriptStore.loadTranscript,
      citableCandidatesForSession: async () => [candidate(true)],
    };
    const limits: ResearchLoopLimits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 };
    const stats = {
      researchSessionId: SESSION_ID, turnCount: 4, budget: budget({ turnCount: 4 }),
    };
    const verdictA = await createLoopGuard(limits, deps).check(stats);
    const verdictB = await createLoopGuard(limits, deps).check(stats);
    expect(verdictA).toEqual(verdictB);
    expect(verdictA).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });

  it('两个各自独立构造的 guard 实例读同一份库数据，裁决完全一致', async () => {
    const now = Date.now();
    const db = holder.db as { execute: (sql: string, params?: unknown[]) => Promise<unknown> };
    await db.execute(
      `INSERT INTO agent_conversations (id, created_at, updated_at) VALUES (?, ?, ?)`,
      ['conv-guard', now, now],
    );
    await db.execute(
      `INSERT INTO agent_research_sessions
         (research_session_id, task_id, conversation_id, status, created_at, updated_at, contract, budget_limits, elapsed_ms)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, 0)`,
      [SESSION_ID, 't1', 'conv-guard', now, now, '{}', '{"searchCalls":12,"pageReads":6}'],
    );
    // turn 0：一条命中并登记出一个 citable 候选（会话里"有过"可引用材料——不该走 blocked
    // 直判分支）；turn 1、2：检索认领了但零命中，newCandidateCountsByTurn 两轮皆为 0。
    await db.execute(
      `INSERT INTO agent_search_attempts
         (action_id, research_session_id, turn_index, tool, query, query_fingerprint, target_refs, status, created_at, updated_at)
       VALUES ('action-0', ?, 0, 'search_books', 'q', 'fp0', '[]', 'completed', ?, ?)`,
      [SESSION_ID, now, now],
    );
    await db.execute(
      `INSERT INTO agent_search_candidates
         (candidate_ref, action_id, research_session_id, source_type, citable, result_id, snippet, source_facts, alias_ordinal, created_at)
       VALUES ('cand-0', 'action-0', ?, 'book', 1, 'res-0', 's', '{}', 1, ?)`,
      [SESSION_ID, now],
    );
    for (const turn of [1, 2]) {
      await db.execute(
        `INSERT INTO agent_search_attempts
           (action_id, research_session_id, turn_index, tool, query, query_fingerprint, target_refs, status, created_at, updated_at)
         VALUES (?, ?, ?, 'search_books', 'q', 'fp', '[]', 'empty', ?, ?)`,
        [`action-${turn}`, SESSION_ID, turn, now, now],
      );
    }

    const limits: ResearchLoopLimits = { ...DEFAULT_LOOP_LIMITS, maxConsecutiveNoNewCandidateTurns: 2 };
    const deps = {
      newCandidateCountsByTurn: registryStore.newCandidateCountsByTurn,
      loadTranscript: transcriptStore.loadTranscript,
      citableCandidatesForSession: registryStore.citableCandidatesForSession,
    };
    const guardA = createLoopGuard(limits, deps);
    const guardB = createLoopGuard(limits, deps); // 模拟"另一个进程"重建的独立实例——无共享内存
    const stats = {
      researchSessionId: SESSION_ID, turnCount: 3, budget: budget({ turnCount: 3 }),
    };
    const verdictA = await guardA.check(stats);
    const verdictB = await guardB.check(stats);

    expect(verdictA).toEqual(verdictB);
    expect(verdictA).toMatchObject({ forceClosure: { dimension: 'no_progress' } });
  });
});
