/**
 * summary.test.ts — 滚动摘要核心逻辑（BEV-362 §3）
 * 覆盖：SummaryPatch 校验、应用（版本/去重/覆盖/引用真值）、sourceHash 失效、生成编排与降级。
 */
import { describe, it, expect } from 'vitest';
import {
  applySummaryPatch,
  assertSummaryPatch,
  SummaryPatchError,
  computeSourceHash,
  isSummaryStale,
  refValidatorFromTurns,
  updateRollingSummary,
  rebuildRollingSummary,
  SUMMARIZER_VERSION,
} from '../summary';
import {
  SUMMARY_SCHEMA_VERSION,
  messageRef,
  type ConversationTurn,
  type RollingSummary,
  type SummaryPatch,
} from '../protocol';

const alwaysValid = () => true;

function turn(id: string, content = 'c'): ConversationTurn {
  return { messageId: id, role: 'user', content, createdAt: '2026-07-24T00:00:00.000Z' };
}

function basePatch(over: Partial<SummaryPatch> = {}): SummaryPatch {
  return { summarizerVersion: SUMMARIZER_VERSION, coveredThroughMessageId: 'm1', ...over };
}

describe('assertSummaryPatch', () => {
  it('缺 summarizerVersion 报错', () => {
    expect(() => assertSummaryPatch({ coveredThroughMessageId: 'm' })).toThrow(SummaryPatchError);
  });
  it('数组字段非数组报错', () => {
    expect(() => assertSummaryPatch(basePatch({ addConstraints: {} as never }))).toThrow();
  });
  it('合法 patch 通过', () => {
    expect(() => assertSummaryPatch(basePatch())).not.toThrow();
  });
});

describe('applySummaryPatch', () => {
  it('版本自增、状态 current、携带 sourceHash', () => {
    const { summary } = applySummaryPatch(null, basePatch(), 'c1', 'hash-1', alwaysValid);
    expect(summary.version).toBe(1);
    expect(summary.status).toBe('current');
    expect(summary.sourceHash).toBe('hash-1');
    expect(summary.schemaVersion).toBe(SUMMARY_SCHEMA_VERSION);
  });

  it('基于上一版自增', () => {
    const prev: RollingSummary = {
      conversationId: 'c1', version: 3, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: 'v', status: 'current', coveredThroughMessageId: 'm0', sourceHash: 'h0',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [] },
    };
    const { summary } = applySummaryPatch(prev, basePatch(), 'c1', 'h1', alwaysValid);
    expect(summary.version).toBe(4);
  });

  it('约束去重 + supersede 标记', () => {
    const patch = basePatch({
      addConstraints: [
        { type: 'source', value: 'book', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
        { type: 'source', value: 'book', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
      ],
    });
    const step1 = applySummaryPatch(null, patch, 'c1', 'h', alwaysValid).summary;
    expect(step1.state.constraints).toHaveLength(1);
    const step2 = applySummaryPatch(step1, basePatch({ supersedeConstraintSourceIds: ['m1'] }), 'c1', 'h', alwaysValid).summary;
    expect(step2.state.constraints[0].status).toBe('superseded');
  });

  it('引用真值：referent 的 ref 校验失败则被拒绝、不入摘要', () => {
    const validator = refValidatorFromTurns([turn('m1')]);
    const patch = basePatch({
      upsertReferents: [
        { expression: '它', targetRef: 'm1', label: 'ok', lastMentionMessageId: 'm1' },
        { expression: '那个', targetRef: 'ghost', label: 'bad', lastMentionMessageId: 'm1' },
      ],
    });
    const { summary, rejectedReferents } = applySummaryPatch(null, patch, 'c1', 'h', validator);
    expect(summary.state.referents.map(r => r.expression)).toEqual(['它']);
    expect(rejectedReferents).toEqual(['那个']);
  });

  it('referent.targetRef 落库形态归一化为 message:<id> 前缀（不论模型输出裸 id 还是已带前缀）', () => {
    const validator = refValidatorFromTurns([turn('m1')]);
    const patch = basePatch({
      upsertReferents: [
        { expression: '它', targetRef: 'm1', label: 'ok', lastMentionMessageId: 'm1' },
        { expression: '那个', targetRef: messageRef('m1'), label: 'ok2', lastMentionMessageId: 'm1' },
      ],
    });
    const { summary, rejectedReferents } = applySummaryPatch(null, patch, 'c1', 'h', validator);
    // 两种输入形态都通过校验、都落库为同一种前缀形态——recall.ts 的 parseRef 消费时
    // 无需再猜测两种写法（写侧归一，读侧不用改）。
    expect(rejectedReferents).toEqual([]);
    expect(summary.state.referents.map(r => r.targetRef)).toEqual([messageRef('m1'), messageRef('m1')]);
  });

  it('refValidatorFromTurns 同时接受裸 messageId 与 message:<id> 前缀', () => {
    const validator = refValidatorFromTurns([turn('m1')]);
    expect(validator('m1')).toBe(true);
    expect(validator(messageRef('m1'))).toBe(true);
    expect(validator('m-ghost')).toBe(false);
    expect(validator(messageRef('m-ghost'))).toBe(false);
    // 非消息类 ref 本就不在消息 id 集合里，校验失败是既有、预期行为
    expect(validator('book:b1')).toBe(false);
  });

  it('不得改写调用方的 prev：patch 被丢弃后 prev 仍完好', () => {
    const seeded = applySummaryPatch(null, basePatch({
      addConstraints: [
        { type: 'source', value: 'book', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
      ],
      upsertOpenThreads: [{ text: '待办', sourceMessageId: 'm1', status: 'open' }],
    }), 'c1', 'h', alwaysValid).summary;

    // 应用一个会 supersede 约束、并把线程改为 resolved 的 patch，然后丢弃结果
    applySummaryPatch(seeded, basePatch({
      supersedeConstraintSourceIds: ['m1'],
      upsertOpenThreads: [{ text: '待办', sourceMessageId: 'm1', status: 'resolved' }],
    }), 'c1', 'h', alwaysValid);

    // prev 必须原样：否则一次被丢弃的 patch 会永久毁掉仍然生效的用户约束
    expect(seeded.state.constraints[0].status).toBe('active');
    expect(seeded.state.openThreads[0].status).toBe('open');
  });

  it('对同一 prev 重复应用同一 patch 结果一致（幂等）', () => {
    const prev = applySummaryPatch(null, basePatch(), 'c1', 'h', alwaysValid).summary;
    const patch = basePatch({ supersedeConstraintSourceIds: ['m1'] });
    const a = applySummaryPatch(prev, patch, 'c1', 'h', alwaysValid).summary;
    const b = applySummaryPatch(prev, patch, 'c1', 'h', alwaysValid).summary;
    expect(a.state).toEqual(b.state);
  });

  it('setActiveGoal null 清空目标', () => {
    const withGoal = applySummaryPatch(null,
      basePatch({ setActiveGoal: { text: 'g', sourceMessageId: 'm1' } }), 'c1', 'h', alwaysValid).summary;
    expect(withGoal.state.activeGoal).toEqual({ text: 'g', sourceMessageId: 'm1' });
    const cleared = applySummaryPatch(withGoal, basePatch({ setActiveGoal: null }), 'c1', 'h', alwaysValid).summary;
    expect(cleared.state.activeGoal).toBeUndefined();
  });
});

describe('sourceHash / stale', () => {
  it('确定性且对内容敏感', () => {
    expect(computeSourceHash([turn('m1', 'a')])).toBe(computeSourceHash([turn('m1', 'a')]));
    expect(computeSourceHash([turn('m1', 'a')])).not.toBe(computeSourceHash([turn('m1', 'b')]));
  });
  it('内容变化 → stale', () => {
    const covered = [turn('m1', 'a')];
    const { summary } = applySummaryPatch(null, basePatch(), 'c1', computeSourceHash(covered), alwaysValid);
    expect(isSummaryStale(summary, covered)).toBe(false);
    expect(isSummaryStale(summary, [turn('m1', 'edited')])).toBe(true);
  });
});

describe('updateRollingSummary（注入生成器）', () => {
  it('生成器产出 patch → 得到新摘要', async () => {
    const covered = [turn('m1', 'hi')];
    const { summary } = await updateRollingSummary({
      conversationId: 'c1', prev: null, evictedTurns: covered, coveredTurns: covered,
      generate: async () => basePatch({ setActiveGoal: { text: '目标', sourceMessageId: 'm1' } }),
    });
    expect(summary.state.activeGoal?.text).toBe('目标');
    expect(summary.sourceHash).toBe(computeSourceHash(covered));
  });

  it('生成器抛错 → 向上抛（由调用方降级，不静默产坏摘要）', async () => {
    await expect(updateRollingSummary({
      conversationId: 'c1', prev: null, evictedTurns: [turn('m1')], coveredTurns: [turn('m1')],
      generate: async () => { throw new Error('model down'); },
    })).rejects.toThrow('model down');
  });

  it('rebuild 从零重建（prev=null）', async () => {
    const covered = [turn('m1', 'x')];
    const { summary } = await rebuildRollingSummary({
      conversationId: 'c1', coveredTurns: covered,
      generate: async () => basePatch(),
    });
    expect(summary.version).toBe(1);
  });
});
