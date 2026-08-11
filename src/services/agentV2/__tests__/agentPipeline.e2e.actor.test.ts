/**
 * agentPipeline.e2e.actor.test.ts — actor 级端到端：脚本模型 → 真驱动器 → 真工具层 →
 * 真登记簿 → 引用晋升 → FinalAnswer（硬切 §2.9-1）
 *
 * 与 agentAnswerActor.test.ts 的分工：那份把 agentDriver 整个换成桩，只验接线层自己的逻辑；
 * 这份把生产装配（appEntryV2Assembly.ts 的那棵依赖树）原样搭起来，只换模型与外部 IO——
 * 验的是「模型打的 src_N 一路走到用户看见的 [C n] 与出处卡片」这条全链，包括证据别名由
 * 真实登记簿分配（node:sqlite 跑真实迁移）。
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

import { conversationStore, registryStore } from '../persistence';
import { createAgentAnswerActor } from '../agentAnswerActor';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION, type Evidence } from '../protocol';
import { runAgentLoop } from '../agent/agentDriver';
import { DEFAULT_AGENT_LIMITS, type AgentLimits } from '../agent/limits';
import { createToolRuntime, type ToolRuntimeDeps } from '../agent/toolRuntime';
import type { AgentDriverService, AgentWorkflowServices } from '../services';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import { FIXED_DATE_LINE, scriptedModel, webHit, type ScriptStep } from './agentPipelineHarness';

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

const TASK_ID = 'task-agent-e2e';
const SESSION_ID = `research:${TASK_ID}`;
const CONVERSATION_ID = 'conversation-1';
const REPORT_URL = 'https://example.com/quantum/2026-report';
const REPORT_TEXT = '量子计算在 2026 年进入了小规模商业试点，金融与制药是最先落地的两个行业。';

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  await conversationStore.createConversation({ id: CONVERSATION_ID, scopeKind: 'book', scopeId: 'book-1' });
});

/**
 * 生产装配的等价物（appEntryV2Assembly.createProductionAgentDriver）：只把 callModelStream
 * 换成脚本、把三件外部 IO 换成桩，登记簿写入走真 registryStore。
 */
function e2eDriver(options: {
  script: ScriptStep[];
  limits?: Partial<AgentLimits>;
  webResults?: () => ReturnType<typeof webHit>[];
}): AgentDriverService {
  const model = scriptedModel(options.script);
  return {
    run: async input => {
      let round = 1;
      const deps: ToolRuntimeDeps = {
        searchBooks: async () => [],
        webSearch: async () => ({
          results: options.webResults?.() ?? [],
          isWeakHit: false,
          unavailable: false,
        }),
        readWebpage: async () => ({ content: REPORT_TEXT, title: '2026 量子计算年度报告', truncated: false }),
        insertAttempt: record => registryStore.insertAttempt(record),
        registerCandidate: record => registryStore.registerCandidate(record),
        upgradeCandidateSnapshot: (sessionId, candidateRef, snapshot) =>
          registryStore.upgradeCandidateSnapshot(sessionId, candidateRef, snapshot),
      };
      const runtime = createToolRuntime(
        {
          researchSessionId: input.packet.researchSessionId,
          currentTurnIndex: () => round - 1,
          searchableBookIds: input.packet.searchableBookIds,
          bookTitles: input.packet.bookTitles,
          policy: input.packet.policy,
        },
        deps,
      );
      return runAgentLoop(input.packet, {
        callModelStream: model.callModelStream,
        executeTool: (name, argsJson) => {
          input.onToolStarted(name, argsJson);
          return runtime.executeTool(name, argsJson);
        },
        evidenceList: runtime.evidenceList,
        limits: { ...DEFAULT_AGENT_LIMITS, ...options.limits },
        currentDateLine: FIXED_DATE_LINE,
        softBookPreference: input.softBookPreference,
        onEvent: event => {
          if (event.type === 'round_started') round = event.round;
          input.onEvent(event);
        },
        onAnswerDelta: input.onAnswerDelta,
        signal: input.signal,
      });
    },
  };
}

async function servicesWith(
  driver: AgentDriverService,
): Promise<{ services: AgentWorkflowServices; repo: InMemoryAgentRepository; events: string[] }> {
  const repo = new InMemoryAgentRepository();
  await repo.saveTask(frozenTask(TASK_ID));
  const probeId = operationId(TASK_ID, 'probe', 0);
  await repo.claimOperation({
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: probeId,
    idempotencyKey: probeId,
    taskId: TASK_ID,
    runId: `run-${TASK_ID}`,
    phase: 'probe',
    status: 'running',
    attempt: 0,
    updatedAt: 'now',
  }, false);
  await repo.completeOperation(probeId, {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: '量子计算商业化到什么程度了？',
    resolvedScope: { status: 'none' },
    sourceConstraint: { mode: 'none' },
  }, 'now');
  const events: string[] = [];
  return {
    repo,
    events,
    services: {
      probe: { probe: () => { throw new Error('unexpected'); } },
      answer: { answerDirect: () => { throw new Error('unexpected'); } },
      repository: repo,
      eventSink: { emit: event => { events.push(event.type); } },
      now: () => 'now',
      agentDriver: driver,
    },
  };
}

function runActor(services: AgentWorkflowServices) {
  return createAgentAnswerActor(services)
    .agentRun({ taskId: TASK_ID, probeAttempt: 0, recover: false }, new AbortController().signal);
}

const TWO_HITS = () => [
  webHit(),
  webHit({ title: '量子计算年度报告', url: 'https://example.com/quantum/index' }),
];

describe('actor 级端到端 · 全链交付', () => {
  it('模型打的 src_N 经真实登记簿分配、晋升成 [C n] 角标与出处卡片', async () => {
    const { services, repo, events } = await servicesWith(e2eDriver({
      script: [
        { toolCalls: [{ name: 'search_web', args: { query: '量子计算 商业化' } }] },
        { toolCalls: [{ name: 'fetch_url', args: { url: REPORT_URL } }] },
        // 先引 src_3 再引 src_1：角标编号按正文出现顺序，不是登记顺序
        {
          content: '量子计算在 2026 年进入了小规模商业试点[[cite:src_3]]。'
            + '多家厂商宣布量子计算进入商业试点阶段[[cite:src_1]]。',
        },
      ],
      webResults: TWO_HITS,
    }));

    const final = await runActor(services);

    expect(final.coverage).toBe('complete');
    expect(final.body).toContain('[C1]');
    expect(final.body).toContain('[C2]');
    expect(final.body).not.toContain('[[cite:');
    expect(final.body).not.toContain('src_');

    const evidence = (final.evidence ?? []) as Array<Extract<Evidence, { sourceType: 'web' }>>;
    expect(evidence).toHaveLength(2);
    // [C1] = 读页产物（不标「来源页摘要」），[C2] = 检索摘要（标注出来）
    expect(evidence[0].url).toBe(REPORT_URL);
    expect(evidence[0].title).toBe('2026 量子计算年度报告');
    expect(evidence[0].excerpt).toBe(REPORT_TEXT);
    expect(evidence[1].url).toBe('https://example.com/quantum');
    expect(evidence[1].title).toBe('量子计算商业化观察（来源页摘要）');
    expect(evidence[1].publishedAt).toBe('2026-08-08');

    // 别名由登记簿分配：两条检索命中 + 一条读页 = src_1~src_3
    const candidates = await registryStore.candidateByAlias(SESSION_ID, 3);
    expect(candidates?.resultId).toBe(REPORT_URL);

    expect(events).toEqual(expect.arrayContaining([
      'research_loop_started',
      'research_tool_started',
      'research_tool_finished',
      'answer_stream',
    ]));
    expect((await repo.loadOperation(operationId(TASK_ID, 'agent', 0)))?.result).toEqual(final);
    expect(await registryStore.loadResearchSessionV2(SESSION_ID)).toMatchObject({ status: 'completed' });
  });

  it('护栏收口 → coverage=partial、正文附上限说明、会话落 partial', async () => {
    const { services, events } = await servicesWith(e2eDriver({
      script: [
        { toolCalls: [{ name: 'search_web', args: { query: '量子计算 商业化' } }] },
        { content: '多家厂商宣布量子计算进入商业试点阶段[[cite:src_1]]。' },
      ],
      limits: { maxSearchCalls: 1 },
      webResults: TWO_HITS,
    }));

    const final = await runActor(services);

    expect(final.coverage).toBe('partial');
    expect(final.body).toContain('本次检索达到上限');
    expect(final.body).toContain('[C1]');
    expect(final.evidence).toHaveLength(1);
    expect(events).toContain('research_forced_closure');
    expect(await registryStore.loadResearchSessionV2(SESSION_ID)).toMatchObject({ status: 'partial' });
  });
});
