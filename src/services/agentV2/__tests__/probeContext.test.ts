/**
 * probeContext.test.ts — 探测上下文纯函数组装（BEV-362 §4）
 */
import { describe, it, expect } from 'vitest';
import { buildProbeContext, trimRecentTurns } from '../context';
import { frozenTask } from '../testing';
import {
  SUMMARY_SCHEMA_VERSION,
  bookRef,
  type ConversationTurn,
  type RecalledTurn,
  type RollingSummary,
} from '../protocol';

function turn(id: string, content: string): ConversationTurn {
  return { messageId: id, role: 'user', content, createdAt: '2026-07-24T00:00:00.000Z' };
}

function summary(status: RollingSummary['status']): RollingSummary {
  return {
    conversationId: 'conversation-1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion: 'v', status, coveredThroughMessageId: 'm', sourceHash: 'h',
    state: {
      userProvidedContext: [], constraints: [], decisions: [], referents: [],
      priorAnswers: [], openThreads: [], corrections: [],
    },
  };
}

describe('trimRecentTurns', () => {
  it('从最新往回保留、不超预算，返回时间升序', () => {
    const turns = [turn('a', 'x'.repeat(4000)), turn('b', 'hi'), turn('c', 'yo')];
    const kept = trimRecentTurns(turns, 50);
    expect(kept.map(t => t.messageId)).toEqual(['b', 'c']);
  });

  it('至少保留最新一条（即便超预算）', () => {
    const kept = trimRecentTurns([turn('a', 'x'.repeat(4000))], 10);
    expect(kept.map(t => t.messageId)).toEqual(['a']);
  });
});

describe('buildProbeContext', () => {
  it('task 取原始问题 + 会话级约束', () => {
    const task = frozenTask();
    task.contract.answerRequirements = [{ type: 'language', value: 'zh' }];
    const ctx = buildProbeContext({ task, recentTurns: [] });
    expect(ctx.task.userMessage).toBe('test question');
    expect(ctx.task.activeConstraints).toEqual([{ type: 'language', value: 'zh' }]);
  });

  it('滚动摘要仅在 current 时注入，stale/failed 降级为不注入', () => {
    const task = frozenTask();
    expect(buildProbeContext({ task, recentTurns: [], rollingSummary: summary('current') })
      .memory.rollingSummary).toBeDefined();
    expect(buildProbeContext({ task, recentTurns: [], rollingSummary: summary('stale') })
      .memory.rollingSummary).toBeUndefined();
    expect(buildProbeContext({ task, recentTurns: [], rollingSummary: summary('failed') })
      .memory.rollingSummary).toBeUndefined();
  });

  it('recalledTurns 最多 3 条', () => {
    const recalled: RecalledTurn[] = Array.from({ length: 5 }, (_, i) => ({
      ref: `r${i}`, role: 'user', excerpt: 'e',
    }));
    const ctx = buildProbeContext({ task: frozenTask(), recentTurns: [], recalledTurns: recalled });
    expect(ctx.memory.recalledTurns).toHaveLength(3);
  });

  it('未提供 focus 时为空对象；pendingDecision 透传（含候选 label）', () => {
    const ctx = buildProbeContext({
      task: frozenTask(), recentTurns: [],
      pendingDecision: {
        originalQuestion: 'Q?',
        selectedOption: { id: 'turn-1', label: '余华《活着》', targetRefs: ['turn-1'] },
      },
    });
    expect(ctx.focus).toEqual({});
    // label 必须可达：只给 id 时模型拼不出合法 ScopeTarget（label 必填）
    expect(ctx.task.pendingDecision?.selectedOption?.label).toBe('余华《活着》');
  });

  it('冻结任务的 sourceConstraint 必须可达（否则会把 book_only 降级成 none）', () => {
    const task = frozenTask();
    task.contract.sourceConstraint = { mode: 'book_only' };
    const ctx = buildProbeContext({ task, recentTurns: [] });
    expect(ctx.task.sourceConstraint).toEqual({ mode: 'book_only' });
  });

  it('schema 版本不匹配或 state 结构残缺的摘要不注入', () => {
    const task = frozenTask();
    const oldSchema = { ...summary('current'), schemaVersion: 999 };
    expect(buildProbeContext({ task, recentTurns: [], rollingSummary: oldSchema })
      .memory.rollingSummary).toBeUndefined();
    // DB 列默认值 '{}' 反序列化后各数组为 undefined —— 不能当成可用摘要注入
    const brokenState = { ...summary('current'), state: {} as never };
    expect(buildProbeContext({ task, recentTurns: [], rollingSummary: brokenState })
      .memory.rollingSummary).toBeUndefined();
  });

  it('不注入 Evidence/ResearchState 等（结构上只含 task/focus/memory）', () => {
    const ctx = buildProbeContext({ task: frozenTask(), recentTurns: [] });
    expect(Object.keys(ctx).sort()).toEqual(['focus', 'memory', 'schemaVersion', 'task']);
  });
});

// ── BEV-361 ─────────────────────────────────────────────────────────────────

function summaryWithConstraints(
  constraints: RollingSummary['state']['constraints'],
): RollingSummary {
  const base = summary('current');
  return { ...base, state: { ...base.state, constraints } };
}

describe('buildProbeContext：焦点与会话级约束（BEV-361）', () => {
  it('焦点注入（发送时冻结，探测时不读实时状态）', () => {
    const focus = { currentBook: { ref: bookRef('b-1'), label: '《活着》' } };
    const ctx = buildProbeContext({ task: frozenTask(), recentTurns: [], focus });
    expect(ctx.focus).toEqual(focus);
  });

  it('派生会话级来源约束与作答要求', () => {
    const ctx = buildProbeContext({
      task: frozenTask(),
      recentTurns: [],
      rollingSummary: summaryWithConstraints([
        { type: 'source', value: 'book_only', scope: 'conversation', status: 'active', sourceMessageId: 'm-1',
          provenance: 'explicit_user', validation: 'validated' },
        { type: 'language', value: '中文', scope: 'conversation', status: 'active', sourceMessageId: 'm-2',
          provenance: 'explicit_user', validation: 'validated' },
      ]),
    });
    expect(ctx.task.sessionSourceConstraint).toEqual({ mode: 'book_only' });
    expect(ctx.task.activeConstraints).toEqual([{ type: 'language', value: '中文' }]);
  });

  it('单轮约束与已失效约束都不延续', () => {
    const ctx = buildProbeContext({
      task: frozenTask(),
      recentTurns: [],
      rollingSummary: summaryWithConstraints([
        { type: 'source', value: 'no_retrieval', scope: 'turn', status: 'active', sourceMessageId: 'm-1' },
        { type: 'source', value: 'web_required', scope: 'conversation', status: 'superseded', sourceMessageId: 'm-2' },
        { type: 'format', value: '列表', scope: 'turn', status: 'active', sourceMessageId: 'm-3' },
      ]),
    });
    expect(ctx.task.sessionSourceConstraint).toBeUndefined();
    expect(ctx.task.activeConstraints).toBeUndefined();
  });

  it('旧行缺 provenance/validation 与模型摘要自述的约束都安全降级，不影响新任务', () => {
    const ctx = buildProbeContext({
      task: frozenTask(), recentTurns: [],
      rollingSummary: summaryWithConstraints([
        { type: 'source', value: 'book_only', scope: 'conversation', status: 'active', sourceMessageId: 'm-old' },
        { type: 'language', value: '中文', scope: 'conversation', status: 'active', sourceMessageId: 'm-model',
          provenance: 'model_summary', validation: 'validated' },
      ]),
    });
    expect(ctx.task.sessionSourceConstraint).toBeUndefined();
    expect(ctx.task.activeConstraints).toBeUndefined();
  });

  it('摘要里认不出的来源值直接丢弃，不猜（猜错方向会违背用户明确约束）', () => {
    const ctx = buildProbeContext({
      task: frozenTask(),
      recentTurns: [],
      rollingSummary: summaryWithConstraints([
        { type: 'source', value: '只看这本书', scope: 'conversation', status: 'active', sourceMessageId: 'm-1' },
      ]),
    });
    expect(ctx.task.sessionSourceConstraint).toBeUndefined();
  });

  it('摘要不可用时会话级约束一并降级为空', () => {
    const stale = { ...summaryWithConstraints([
      { type: 'source', value: 'book_only', scope: 'conversation', status: 'active', sourceMessageId: 'm-1' },
    ] as RollingSummary['state']['constraints']), status: 'stale' as const };
    const ctx = buildProbeContext({ task: frozenTask(), recentTurns: [], rollingSummary: stale });
    expect(ctx.task.sessionSourceConstraint).toBeUndefined();
  });

  it('契约约束与会话级约束合并去重', () => {
    const task = frozenTask();
    task.contract.answerRequirements = [{ type: 'language', value: '中文' }];
    const ctx = buildProbeContext({
      task,
      recentTurns: [],
      rollingSummary: summaryWithConstraints([
        { type: 'language', value: '中文', scope: 'conversation', status: 'active', sourceMessageId: 'm-1',
          provenance: 'explicit_user', validation: 'validated' },
        { type: 'depth', value: '详细', scope: 'conversation', status: 'active', sourceMessageId: 'm-2',
          provenance: 'explicit_user', validation: 'validated' },
      ]),
    });
    expect(ctx.task.activeConstraints).toEqual([
      { type: 'language', value: '中文' },
      { type: 'depth', value: '详细' },
    ]);
  });

  it('retrievalGrant 透传（仅本任务有效）', () => {
    const ctx = buildProbeContext({
      task: frozenTask(), recentTurns: [], retrievalGrant: 'allow_once',
    });
    expect(ctx.task.retrievalGrant).toBe('allow_once');
  });
});
