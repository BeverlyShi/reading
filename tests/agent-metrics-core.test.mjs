// BEV-378 / P0-2：Agent 质量哨兵聚合核心的纯逻辑单测。用合成 chat-trace NDJSON 行覆盖
// run 聚合、since 过滤、model 字段有/无、系统代提交识别、fallback 终局识别。
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectAgentMetrics } from '../scripts/agent-metrics-core.mjs';

function withTmpDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-metrics-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function writeNdjson(dir, name, lines) {
  writeFileSync(join(dir, name), lines.map(l => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
}

const line = (kind, ts, turn, extra = {}) => ({ ts, turn, phase: null, kind, ...extra });

describe('collectAgentMetrics：run 聚合（按 文件+turn）', () => {
  it('两个 turn 聚合成两个独立 run，各自按路由分类', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        // run turn=1：direct 路由
        line('turn_start', '2026-08-01T00:00:00.000Z', 1),
        line('probe_io', '2026-08-01T00:00:01.000Z', 1, { probeDecision: { kind: 'direct' } }),
        line('timing', '2026-08-01T00:00:02.000Z', 1, { label: '直接作答', elapsedMs: 2000 }),
        line('agent_runtime', '2026-08-01T00:00:03.000Z', 1, { runtimeEvent: { type: 'task_completed' } }),
        // run turn=2：investigate 路由
        line('turn_start', '2026-08-01T01:00:00.000Z', 2),
        line('probe_io', '2026-08-01T01:00:01.000Z', 2, { probeDecision: { kind: 'investigate' } }),
        line('agent_runtime', '2026-08-01T01:00:02.000Z', 2, { runtimeEvent: { type: 'research_turn_started', turnIndex: 0 } }),
        line('agent_runtime', '2026-08-01T01:00:10.000Z', 2, { runtimeEvent: { type: 'task_completed' } }),
      ]);
      const m = await collectAgentMetrics({ traceDir: dir });
      expect(m.overview.runTotal).toBe(2);
      expect(m.overview.agentRunCount).toBe(2);
      const routes = Object.fromEntries(m.routing.map(r => [r.route, r.runs]));
      expect(routes.direct).toBe(1);
      expect(routes.investigate).toBe(1);
    });
  });

  it('无探测/研究记录的 run（如卡片提炼独立管线）不计入 agent run', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        line('turn_start', '2026-08-01T00:00:00.000Z', 1),
        line('timing', '2026-08-01T00:00:01.000Z', 1, { label: '卡片提炼', elapsedMs: 500 }),
      ]);
      const m = await collectAgentMetrics({ traceDir: dir });
      expect(m.overview.runTotal).toBe(1);
      expect(m.overview.agentRunCount).toBe(0);
      expect(m.overview.skippedNotAgentCount).toBe(1);
    });
  });
});

describe('collectAgentMetrics：since 过滤', () => {
  it('since 之前的记录整行被过滤——turn_start 被滤掉的 run 归入缺 start 剔除，不计入 agent run', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        // run turn=1：整体早于 since，应被滤掉
        line('turn_start', '2026-07-01T00:00:00.000Z', 1),
        line('probe_io', '2026-07-01T00:00:01.000Z', 1, { probeDecision: { kind: 'direct' } }),
        line('agent_runtime', '2026-07-01T00:00:02.000Z', 1, { runtimeEvent: { type: 'task_completed' } }),
        // run turn=2：晚于 since，应保留
        line('turn_start', '2026-08-01T00:00:00.000Z', 2),
        line('probe_io', '2026-08-01T00:00:01.000Z', 2, { probeDecision: { kind: 'direct' } }),
        line('agent_runtime', '2026-08-01T00:00:02.000Z', 2, { runtimeEvent: { type: 'task_completed' } }),
      ]);
      const withoutSince = await collectAgentMetrics({ traceDir: dir });
      expect(withoutSince.overview.agentRunCount).toBe(2);

      const withSince = await collectAgentMetrics({ traceDir: dir, since: '2026-07-15' });
      expect(withSince.overview.agentRunCount).toBe(1);
      expect(withSince.overview.timeRangeStart).toBe('2026-08-01T00:00:00.000Z');
    });
  });
});

describe('collectAgentMetrics：模型使用（model 字段有/无）', () => {
  it('同 label 下有 model 与无 model 分成不同行；无 model 的行 model 为 null', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        line('turn_start', '2026-08-01T00:00:00.000Z', 1),
        line('probe_io', '2026-08-01T00:00:01.000Z', 1, { probeDecision: { kind: 'direct' } }),
        line('timing', '2026-08-01T00:00:02.000Z', 1, { label: '直接作答', elapsedMs: 2000 }),
        line('usage', '2026-08-01T00:00:02.500Z', 1, { label: '直接作答', promptTokens: 100, completionTokens: 50, totalTokens: 150, model: 'deepseek-v4-pro' }),
        line('agent_runtime', '2026-08-01T00:00:03.000Z', 1, { runtimeEvent: { type: 'task_completed' } }),
        // 第二个 run：同 label 但不带 model（存量 trace）
        line('turn_start', '2026-08-01T01:00:00.000Z', 2),
        line('probe_io', '2026-08-01T01:00:01.000Z', 2, { probeDecision: { kind: 'direct' } }),
        line('timing', '2026-08-01T01:00:02.000Z', 2, { label: '直接作答', elapsedMs: 3000 }),
        line('usage', '2026-08-01T01:00:02.500Z', 2, { label: '直接作答', promptTokens: 80, completionTokens: 40, totalTokens: 120 }),
        line('agent_runtime', '2026-08-01T01:00:03.000Z', 2, { runtimeEvent: { type: 'task_completed' } }),
      ]);
      const m = await collectAgentMetrics({ traceDir: dir });
      expect(m.modelUsage).toHaveLength(2);
      const withModel = m.modelUsage.find(g => g.model === 'deepseek-v4-pro');
      const withoutModel = m.modelUsage.find(g => g.model === null);
      expect(withModel).toBeTruthy();
      expect(withModel.calls).toBe(1);
      expect(withModel.outputTokenP50).toBe(50);
      expect(withoutModel).toBeTruthy();
      expect(withoutModel.calls).toBe(1);
      expect(withoutModel.outputTokenP50).toBe(40);
    });
  });
});

describe('collectAgentMetrics：系统代提交识别', () => {
  it('research_transcript 含 system_forced_submit 的 run 计入 systemSubmitRuns（分母=research run）', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        line('turn_start', '2026-08-01T00:00:00.000Z', 1),
        line('probe_io', '2026-08-01T00:00:01.000Z', 1, { probeDecision: { kind: 'investigate' } }),
        line('agent_runtime', '2026-08-01T00:00:02.000Z', 1, { runtimeEvent: { type: 'research_turn_started', turnIndex: 0 } }),
        line('agent_runtime', '2026-08-01T00:00:03.000Z', 1, { runtimeEvent: { type: 'research_turn_started', turnIndex: 1 } }),
        line('agent_runtime', '2026-08-01T00:00:04.000Z', 1, { runtimeEvent: { type: 'research_forced_closure' } }),
        line('research_transcript', '2026-08-01T00:00:05.000Z', 1, {
          transcriptEntry: { kind: 'assistant', toolCalls: [{ toolUseId: 'system_forced_submit', tool: 'submit_answer' }] },
        }),
        line('agent_runtime', '2026-08-01T00:00:06.000Z', 1, { runtimeEvent: { type: 'task_completed' } }),
      ]);
      const m = await collectAgentMetrics({ traceDir: dir });
      expect(m.closure.researchRunCount).toBe(1);
      expect(m.closure.systemSubmitRuns).toBe(1);
      expect(m.closure.systemSubmitPct).toBe(100);
      expect(m.closure.forcedClosureRuns).toBe(1);
      expect(m.closure.forcedClosurePct).toBe(100);
    });
  });
});

describe('collectAgentMetrics：fallback 终局识别', () => {
  it('answer_finalize destination=fallback 计入 gate.fallbackCount', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        line('turn_start', '2026-08-01T00:00:00.000Z', 1),
        line('probe_io', '2026-08-01T00:00:01.000Z', 1, { probeDecision: { kind: 'investigate' } }),
        line('agent_runtime', '2026-08-01T00:00:02.000Z', 1, { runtimeEvent: { type: 'research_turn_started', turnIndex: 0 } }),
        line('answer_finalize', '2026-08-01T00:00:03.000Z', 1, { answerFinalizeInfo: { destination: 'fallback', coverage: 'partial' } }),
        line('agent_runtime', '2026-08-01T00:00:04.000Z', 1, { runtimeEvent: { type: 'task_completed' } }),
        // 对照：非 fallback 终局
        line('turn_start', '2026-08-01T01:00:00.000Z', 2),
        line('probe_io', '2026-08-01T01:00:01.000Z', 2, { probeDecision: { kind: 'investigate' } }),
        line('agent_runtime', '2026-08-01T01:00:02.000Z', 2, { runtimeEvent: { type: 'research_turn_started', turnIndex: 0 } }),
        line('answer_finalize', '2026-08-01T01:00:03.000Z', 2, { answerFinalizeInfo: { destination: 'normal' } }),
        line('agent_runtime', '2026-08-01T01:00:04.000Z', 2, { runtimeEvent: { type: 'task_completed' } }),
      ]);
      const m = await collectAgentMetrics({ traceDir: dir });
      expect(m.gate.withFinalizeCount).toBe(2);
      expect(m.gate.fallbackCount).toBe(1);
      expect(m.gate.fallbackPct).toBe(50);
      expect(m.gate.salvageCount).toBe(0);
    });
  });
});

describe('collectAgentMetrics：blocked reasonCode 明细', () => {
  it('task_blocked 终态优先于 probe 决策，归入 blocked 路由并记录 reasonCode', async () => {
    await withTmpDir(async dir => {
      writeNdjson(dir, 'a.ndjson', [
        line('turn_start', '2026-08-01T00:00:00.000Z', 1),
        line('probe_io', '2026-08-01T00:00:01.000Z', 1, { probeDecision: { kind: 'investigate' } }),
        line('agent_runtime', '2026-08-01T00:00:02.000Z', 1, {
          runtimeEvent: { type: 'task_blocked', blocked: { reasonCode: 'risk_policy' } },
        }),
      ]);
      const m = await collectAgentMetrics({ traceDir: dir });
      const blockedRoute = m.routing.find(r => r.route === 'blocked');
      expect(blockedRoute?.runs).toBe(1);
      expect(m.gate.blockedCount).toBe(1);
      expect(m.gate.blockedReasons).toEqual([{ reasonCode: 'risk_policy', count: 1 }]);
    });
  });
});
