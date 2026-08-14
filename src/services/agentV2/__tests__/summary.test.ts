/**
 * summary.test.ts — 滚动摘要核心逻辑（BEV-362 §3）
 * 覆盖：SummaryPatch 校验、应用（版本/去重/覆盖/引用真值）、sourceHash 失效、生成编排与降级。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  applySummaryPatch,
  assertSummaryPatch,
  buildPrompt,
  SummaryPatchError,
  computeChainedSourceHash,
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
    const { summary } = applySummaryPatch({ prev: null, patch: basePatch(), conversationId: 'c1', sourceHash: 'hash-1',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid });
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
    const { summary } = applySummaryPatch({ prev, patch: basePatch(), conversationId: 'c1', sourceHash: 'h1',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid });
    expect(summary.version).toBe(4);
  });

  it('约束去重 + supersede 标记', () => {
    const patch = basePatch({
      addConstraints: [
        { type: 'source', value: 'book', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
        { type: 'source', value: 'book', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
      ],
    });
    const step1 = applySummaryPatch({ prev: null, patch, conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
    expect(step1.state.constraints).toHaveLength(1);
    const step2 = applySummaryPatch({ prev: step1, patch: basePatch({ supersedeConstraintSourceIds: ['m1'] }), conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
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
    const { summary, rejectedReferents } = applySummaryPatch({ prev: null, patch, conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: validator });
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
    const { summary, rejectedReferents } = applySummaryPatch({ prev: null, patch, conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: validator });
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
    const seeded = applySummaryPatch({ prev: null, patch: basePatch({
      addConstraints: [
        { type: 'source', value: 'book', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
      ],
      upsertOpenThreads: [{ text: '待办', sourceMessageId: 'm1', status: 'open' }],
    }), conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;

    // 应用一个会 supersede 约束、并把线程改为 resolved 的 patch，然后丢弃结果
    applySummaryPatch({ prev: seeded, patch: basePatch({
      supersedeConstraintSourceIds: ['m1'],
      upsertOpenThreads: [{ text: '待办', sourceMessageId: 'm1', status: 'resolved' }],
    }), conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid });

    // prev 必须原样：否则一次被丢弃的 patch 会永久毁掉仍然生效的用户约束
    expect(seeded.state.constraints[0].status).toBe('active');
    expect(seeded.state.openThreads[0].status).toBe('open');
  });

  it('对同一 prev 重复应用同一 patch 结果一致（幂等）', () => {
    const prev = applySummaryPatch({ prev: null, patch: basePatch(), conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
    const patch = basePatch({ supersedeConstraintSourceIds: ['m1'] });
    const a = applySummaryPatch({ prev, patch, conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
    const b = applySummaryPatch({ prev, patch, conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
    expect(a.state).toEqual(b.state);
  });

  it('setActiveGoal null 清空目标', () => {
    const withGoal = applySummaryPatch({ prev: null, patch: basePatch({ setActiveGoal: { text: 'g', sourceMessageId: 'm1' } }), conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
    expect(withGoal.state.activeGoal).toEqual({ text: 'g', sourceMessageId: 'm1' });
    const cleared = applySummaryPatch({ prev: withGoal, patch: basePatch({ setActiveGoal: null }), conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid }).summary;
    expect(cleared.state.activeGoal).toBeUndefined();
  });

  it('模型输出的 coveredThroughMessageId / summarizerVersion 与权威值不一致 → 落库为权威值且仅 warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { summary } = applySummaryPatch({
        prev: null,
        patch: basePatch({ coveredThroughMessageId: 'm-模型编的', summarizerVersion: '模型编的版本' }),
        conversationId: 'c1',
        sourceHash: 'h',
        coveredThroughMessageId: 'm-权威',
        summarizerVersion: SUMMARIZER_VERSION,
        refValidator: alwaysValid,
      });
      // 落库一律权威值：覆盖游标是代码可推导的事实，不能交给模型编造
      expect(summary.coveredThroughMessageId).toBe('m-权威');
      expect(summary.summarizerVersion).toBe(SUMMARIZER_VERSION);
      // 仅打点、不拒绝：patch 的其余内容照常应用
      expect(warn).toHaveBeenCalledWith(
        '[agentV2] SummaryPatch 打点字段与代码权威值不一致',
        expect.objectContaining({
          patchCoveredThroughMessageId: 'm-模型编的',
          authoritativeCoveredThroughMessageId: 'm-权威',
        }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('模型输出与权威值一致 → 不 warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      applySummaryPatch({
        prev: null, patch: basePatch(), conversationId: 'c1', sourceHash: 'h',
        coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid,
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * A3-a：提示词是这条链上最容易悄悄退化的环节（改了 protocol 却忘了改提示词，模型照着
 * 过时 schema 产出，元素级校验把它整条拒收，表面上「摘要一直是空的」却没人报错）。
 * 这里把「schema 字段名逐一出现」钉死成用例。
 */
describe('buildPrompt（A3-a：内联 schema + few-shot）', () => {
  const evicted = [turn('m1', '我在读《置身事内》'), turn('m2', '书里分了三类')];

  it('含 SummaryPatch 全部字段名（与 protocol/context.ts 两处同步的守卫）', () => {
    const prompt = buildPrompt(null, evicted);
    for (const field of [
      'summarizerVersion', 'coveredThroughMessageId', 'setActiveGoal', 'addUserProvidedContext',
      'addConstraints', 'supersedeConstraintSourceIds', 'addDecisions', 'upsertReferents',
      'addPriorAnswers', 'upsertOpenThreads', 'resolveThreadSourceIds', 'addCorrections',
    ]) {
      expect(prompt).toContain(field);
    }
    // 元素字段与枚举字面量同样要在提示词里出现，否则模型只能猜
    for (const token of [
      'relatedRefs', 'evidenceIds', 'limitations', 'lastMentionMessageId', 'supersededRef',
      '"source"', '"conversation"', '"active"', '"abandoned"',
    ]) {
      expect(prompt).toContain(token);
    }
  });

  it('含 few-shot 示例（两轮对话 → 最小 patch）', () => {
    const prompt = buildPrompt(null, evicted);
    expect(prompt).toContain('示例');
    expect(prompt).toContain('[msg-a1] user:');
    expect(prompt).toContain('"setActiveGoal"');
    expect(prompt).toContain('"upsertReferents"');
  });

  it('明确历史 goal 与可信度边界：当前目标只来自最新 user message，模型不得自认证', () => {
    const prompt = buildPrompt(null, evicted);
    expect(prompt).toContain('historicalGoal');
    expect(prompt).toContain('最新 user message');
    expect(prompt).toContain('不得输出或猜测');
    expect(prompt).toContain('不能自行声明 validated');
    expect(prompt).toContain('普通领域实体');
    expect(prompt).toContain('不得登记为 referent');
  });

  it('不含已废弃的「E/W ID」术语（那是作答层证据编号，摘要层要的是来源消息 id）', () => {
    expect(buildPrompt(null, evicted)).not.toContain('E/W');
    expect(buildPrompt(null, evicted, 'rebuild')).not.toContain('E/W');
  });

  it('带上旧摘要状态与移出对话轮原文；rebuild 模式额外给保留旧条目的指令', () => {
    const prev: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      coveredThroughMessageId: 'm0', sourceHash: 'h',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [], activeGoal: { text: '梳理融资渠道', sourceMessageId: 'm0' } },
    };
    const update = buildPrompt(prev, evicted);
    expect(update).toContain('梳理融资渠道');
    expect(update).toContain('[m1] user: 我在读《置身事内》');
    expect(update).not.toContain('本次为「重建」');
    expect(buildPrompt(prev, evicted, 'rebuild')).toContain('本次为「重建」');
  });
});

describe('computeChainedSourceHash', () => {
  it('确定性且对内容敏感', () => {
    expect(computeChainedSourceHash(null, [turn('m1', 'a')]))
      .toBe(computeChainedSourceHash(null, [turn('m1', 'a')]));
    expect(computeChainedSourceHash(null, [turn('m1', 'a')]))
      .not.toBe(computeChainedSourceHash(null, [turn('m1', 'b')]));
  });

  it('prevHash=null 与空串等价（空串折入是 FNV 恒等操作 → 老库全量 hash 可直接当链种子）', () => {
    const turns = [turn('m1', 'a'), turn('m2', 'b')];
    expect(computeChainedSourceHash(null, turns)).toBe(computeChainedSourceHash('', turns));
  });

  it('接链：不同前序 hash 得到不同结果（血统可区分）', () => {
    const seg = [turn('m3', 'c')];
    expect(computeChainedSourceHash('abc', seg)).not.toBe(computeChainedSourceHash('def', seg));
    expect(computeChainedSourceHash('abc', seg)).not.toBe(computeChainedSourceHash(null, seg));
  });

  it('链式 ≠ 全量重算：分两段接链与一次性折入全量不同（覆盖范围不再靠 hash 比对）', () => {
    const a = [turn('m1', 'a')];
    const b = [turn('m2', 'b')];
    const chained = computeChainedSourceHash(computeChainedSourceHash(null, a), b);
    expect(chained).not.toBe(computeChainedSourceHash(null, [...a, ...b]));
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
    expect(summary.sourceHash).toBe(computeChainedSourceHash(null, covered));
  });

  it('coveredThroughMessageId 取挤出段末条（模型输出不采信）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const evicted = [turn('m1', 'a'), turn('m2', 'b')];
      const { summary } = await updateRollingSummary({
        conversationId: 'c1', prev: null, evictedTurns: evicted, coveredTurns: evicted,
        generate: async () => basePatch({ coveredThroughMessageId: 'm-乱写' }),
      });
      expect(summary.coveredThroughMessageId).toBe('m2');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('evictedTurns 为空 → 显式抛错（无法派生覆盖游标）', async () => {
    await expect(updateRollingSummary({
      conversationId: 'c1', prev: null, evictedTurns: [], coveredTurns: [turn('m1')],
      generate: async () => basePatch(),
    })).rejects.toThrow('evictedTurns 为空');
  });

  it('生成器抛错 → 向上抛（由调用方降级，不静默产坏摘要）', async () => {
    await expect(updateRollingSummary({
      conversationId: 'c1', prev: null, evictedTurns: [turn('m1')], coveredTurns: [turn('m1')],
      generate: async () => { throw new Error('model down'); },
    })).rejects.toThrow('model down');
  });

  it('sourceHash 在上一版 hash 上接链（只折入本次挤出段，不重算全量）', async () => {
    const prevSummary: RollingSummary = {
      conversationId: 'c1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'current',
      coveredThroughMessageId: 'm0', sourceHash: 'seed-hash',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [] },
    };
    const evicted = [turn('m1', 'hi')];
    const { summary } = await updateRollingSummary({
      conversationId: 'c1', prev: prevSummary, evictedTurns: evicted, coveredTurns: evicted,
      generate: async () => basePatch(),
    });
    expect(summary.sourceHash).toBe(computeChainedSourceHash('seed-hash', evicted));
  });
});

describe('rebuildRollingSummary（保状态重建）', () => {
  it('prev 透传给生成器、mode=rebuild，hash 在当前窗口重锚', async () => {
    const covered = [turn('m1', 'x')];
    const prevSummary: RollingSummary = {
      conversationId: 'c1', version: 4, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: SUMMARIZER_VERSION, status: 'stale',
      coveredThroughMessageId: 'm0', sourceHash: 'old',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [] },
    };
    const generate = vi.fn(async () => basePatch());
    const { summary } = await rebuildRollingSummary({
      conversationId: 'c1', prev: prevSummary, coveredTurns: covered, generate,
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ prev: prevSummary, evictedTurns: covered, mode: 'rebuild' }),
    );
    // 保状态重建：在旧摘要基础上续版本，不是从 1 重新开始
    expect(summary.version).toBe(5);
    expect(summary.status).toBe('current');
    expect(summary.sourceHash).toBe(computeChainedSourceHash(null, covered));
  });

  it('prev=null（从未有过摘要）时行为等同从零重建', async () => {
    const { summary } = await rebuildRollingSummary({
      conversationId: 'c1', prev: null, coveredTurns: [turn('m1', 'x')],
      generate: async () => basePatch(),
    });
    expect(summary.version).toBe(1);
  });
});

/**
 * 范围盖章（§4.2）：模型只写内容，scope 由代码按 sourceMessageId 回查消息留痕后盖上。
 * 盖不上不是事故——条目落进会话全局桶每轮必注入，宁可啰嗦不可失忆。
 */
describe('scope 盖章', () => {
  const SCOPE = { topicIds: ['topic_a'], bookIds: ['b7'] };

  function applyWithScope(patch: SummaryPatch, scopeOf?: (id: string) => typeof SCOPE | undefined) {
    return applySummaryPatch({
      prev: null, patch, conversationId: 'c1', sourceHash: 'h',
      coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION,
      refValidator: alwaysValid,
      ...(scopeOf ? { scopeOf } : {}),
    });
  }

  const richPatch = basePatch({
    setActiveGoal: { text: '梳理融资渠道', sourceMessageId: 'm1' },
    addUserProvidedContext: [{ text: '我是法学背景', sourceMessageId: 'm1' }],
    addConstraints: [{
      type: 'source', value: '只用书内内容', scope: 'conversation',
      sourceMessageId: 'm1', status: 'active',
    }],
    addDecisions: [{ text: '先看第三章', sourceMessageId: 'm1', relatedRefs: [] }],
    upsertReferents: [{
      expression: '这三类', targetRef: 'm1', label: '土地财政等', lastMentionMessageId: 'm1',
    }],
    addPriorAnswers: [{ messageRef: messageRef('m1'), summary: '结论', evidenceIds: [], limitations: [] }],
    upsertOpenThreads: [{ text: '还没讲专项债', sourceMessageId: 'm1', status: 'open' }],
  });

  it('scopeOf 给得出：本次新增的各类条目进对应的桶，并被盖上同一个 scope', () => {
    const { summary } = applyWithScope(richPatch, () => SCOPE);
    const state = summary.state;
    const bucket = state.scopedMemories?.[0];
    expect(bucket?.scope).toEqual(SCOPE);
    expect(bucket?.activeGoal?.scope).toEqual(SCOPE);
    expect(bucket?.userProvidedContext[0].scope).toEqual(SCOPE);
    expect(bucket?.decisions[0].scope).toEqual(SCOPE);
    expect(bucket?.referents[0].scope).toEqual(SCOPE);
    expect(bucket?.priorAnswers[0].scope).toEqual(SCOPE);
    expect(bucket?.openThreads[0].scope).toEqual(SCOPE);
    // 全局桶里一条都不剩（它们全进桶了），只有不分桶的约束还在：约束是会话级规矩，
    // 关进某个桶只会让它在别的主题下悄悄失效；资料归属仍照盖 memoryScope 章
    expect(state.decisions).toEqual([]);
    expect(state.openThreads).toEqual([]);
    expect(state.activeGoal).toBeUndefined();
    expect(state.constraints[0].memoryScope).toEqual(SCOPE);
    expect(state.constraints[0].scope).toBe('conversation');
  });

  it('scopeOf 给不出（消息上没有留痕）：一律不盖也不建桶，条目落进会话全局桶', () => {
    const { summary } = applyWithScope(richPatch, () => undefined);
    expect(summary.state.activeGoal).not.toHaveProperty('scope');
    expect(summary.state.decisions[0]).not.toHaveProperty('scope');
    expect(summary.state.openThreads[0]).not.toHaveProperty('scope');
    expect(summary.state.scopedMemories).toBeUndefined();
  });

  it('scope 两侧都空等于没打标签：不建桶，条目照旧进全局桶', () => {
    const { summary } = applyWithScope(richPatch, () => ({ topicIds: [], bookIds: [] }));
    expect(summary.state.scopedMemories).toBeUndefined();
    expect(summary.state.decisions[0]).not.toHaveProperty('scope');
  });

  it('压根不传 scopeOf 时行为与今天一致：没有任何条目带 scope，也没有桶', () => {
    const { summary } = applyWithScope(richPatch);
    expect(summary.state.priorAnswers[0]).not.toHaveProperty('scope');
    expect(summary.state.constraints[0]).not.toHaveProperty('memoryScope');
    expect(summary.state.scopedMemories).toBeUndefined();
  });

  it('已存在的条目不回填：第二轮的 scope 盖不到第一轮记下的线程上', () => {
    const first = applyWithScope(
      basePatch({ upsertOpenThreads: [{ text: '还没讲专项债', sourceMessageId: 'm1', status: 'open' }] }),
    );
    const second = applySummaryPatch({
      prev: first.summary,
      patch: basePatch({ upsertOpenThreads: [{ text: '还没讲专项债', sourceMessageId: 'm1', status: 'resolved' }] }),
      conversationId: 'c1', sourceHash: 'h2', coveredThroughMessageId: 'm2',
      summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid, scopeOf: () => SCOPE,
    });
    // 第一轮那条在全局桶里，第二轮照样能就地更新（全局桶是每个范围都看得见的那一半记忆，
    // 只认桶会让所有存量线程永远关不掉），但 scope 不回填——那是它当初的归属
    expect(second.summary.state.openThreads[0].status).toBe('resolved');
    expect(second.summary.state.openThreads[0]).not.toHaveProperty('scope');
    expect(second.summary.state.scopedMemories).toBeUndefined();
  });

  it('模型自己塞的 scope 被丢掉并计数，元素本身照常入库', () => {
    const { summary, stats } = applyWithScope(basePatch({
      addDecisions: [{
        text: '先看第三章', sourceMessageId: 'm1', relatedRefs: [],
        scope: { topicIds: ['模型编的主题'], bookIds: [] },
      } as never],
      upsertOpenThreads: [{
        text: '还没讲专项债', sourceMessageId: 'm1', status: 'open',
        scope: { topicIds: ['模型编的主题'], bookIds: [] },
      } as never],
      addConstraints: [{
        type: 'source', value: '只用书内内容', scope: 'conversation',
        sourceMessageId: 'm1', status: 'active',
        memoryScope: { topicIds: ['模型编的主题'], bookIds: [] },
      } as never],
      setActiveGoal: {
        text: '梳理融资渠道', sourceMessageId: 'm1',
        scope: { topicIds: ['模型编的主题'], bookIds: [] },
      } as never,
    }));
    expect(stats.rejectedScopes).toBe(4);
    // 丢字段不丢元素：内容本身没问题
    expect(stats.rejectedByShape).toBe(0);
    expect(summary.state.decisions[0]).toEqual({ text: '先看第三章', sourceMessageId: 'm1', relatedRefs: [] });
    expect(summary.state.openThreads[0]).not.toHaveProperty('scope');
    expect(summary.state.constraints[0]).not.toHaveProperty('memoryScope');
    expect(summary.state.activeGoal).toEqual({ text: '梳理融资渠道', sourceMessageId: 'm1' });
  });

  it('模型塞的 scope 拦不住代码盖章：最终 scope 恒为代码回查到的那一个', () => {
    const { summary } = applyWithScope(basePatch({
      addDecisions: [{
        text: '先看第三章', sourceMessageId: 'm1', relatedRefs: [],
        scope: { topicIds: ['模型编的主题'], bookIds: [] },
      } as never],
    }), () => SCOPE);
    expect(summary.state.scopedMemories?.[0].decisions[0].scope).toEqual(SCOPE);
  });
});
