/**
 * summaryPatchSanitize.test.ts — SummaryPatch 元素级校验与 ref 真值推广（A3-a）
 *
 * 口径：assertSummaryPatch 只管顶层外形，数组元素的必填/枚举由 sanitizeSummaryPatch 管，
 * ref 真值由 applySummaryPatch 内的 refValidator 管。三道门都是「单条拒收并计数」，
 * 绝不因一条坏元素让整份 patch 降级，也绝不让坏元素静默污染 state。
 */
import { describe, it, expect } from 'vitest';
import {
  applySummaryPatch,
  sanitizeSummaryPatch,
  refValidatorFromTurns,
  SUMMARIZER_VERSION,
} from '../summary';
import { messageRef, type ConversationTurn, type SummaryPatch } from '../protocol';

const alwaysValid = () => true;

function turn(id: string, content = 'c'): ConversationTurn {
  return { messageId: id, role: 'user', content, createdAt: '2026-07-24T00:00:00.000Z' };
}

function basePatch(over: Partial<SummaryPatch> = {}): SummaryPatch {
  return { summarizerVersion: SUMMARIZER_VERSION, coveredThroughMessageId: 'm1', ...over };
}

/** 用真实消息 m1/m2 建校验器：ref 真值用例都在这个域里判 */
const realTurns = [turn('m1'), turn('m2')];

function apply(patch: SummaryPatch, refValidator: (ref: string) => boolean = alwaysValid) {
  return applySummaryPatch({
    prev: null, patch, conversationId: 'c1', sourceHash: 'h',
    coveredThroughMessageId: 'm1', summarizerVersion: SUMMARIZER_VERSION, refValidator,
  });
}

describe('sanitizeSummaryPatch：每数组一条合法一条非法 → 合法入库、非法计数拒收', () => {
  it('addConstraints：枚举越界的整条拒收', () => {
    const { summary, stats } = apply(basePatch({
      addConstraints: [
        { type: 'source', value: '只看书', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
        // type 写成中文（模型常见错法）→ 拒收
        { type: '来源' as never, value: '只看书', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
      ],
    }));
    expect(summary.state.constraints).toHaveLength(1);
    expect(stats.rejectedByShape).toBe(1);
    expect(stats.fieldCounts.constraints).toBe(1);
  });

  it('addConstraints：缺 sourceMessageId 拒收；status 缺省回填 active（唯一宽进）', () => {
    const { summary, stats } = apply(basePatch({
      addConstraints: [
        { type: 'language', value: '用中文', scope: 'conversation', sourceMessageId: 'm1' } as never,
        { type: 'language', value: '用中文', scope: 'conversation' } as never,
      ],
    }));
    expect(summary.state.constraints).toEqual([
      { type: 'language', value: '用中文', scope: 'conversation', sourceMessageId: 'm1', status: 'active' },
    ]);
    expect(stats.rejectedByShape).toBe(1);
  });

  it('addDecisions：relatedRefs 非字符串数组 → 拒收', () => {
    const { summary, stats } = apply(basePatch({
      addDecisions: [
        { text: '就按方案 A', sourceMessageId: 'm1', relatedRefs: ['m1'] },
        { text: '坏的', sourceMessageId: 'm1', relatedRefs: [1] as never },
      ],
    }));
    expect(summary.state.decisions.map(d => d.text)).toEqual(['就按方案 A']);
    expect(stats.rejectedByShape).toBe(1);
    expect(stats.fieldCounts.decisions).toBe(1);
  });

  it('upsertReferents：四字段任一为空 → 拒收（且不计 ref 拒收）', () => {
    const { summary, stats } = apply(basePatch({
      upsertReferents: [
        { expression: '它', targetRef: 'm1', label: '书里那段', lastMentionMessageId: 'm1' },
        { expression: '那个', targetRef: 'm1', label: '', lastMentionMessageId: 'm1' },
      ],
    }));
    expect(summary.state.referents).toHaveLength(1);
    expect(stats.rejectedByShape).toBe(1);
    expect(stats.rejectedByRef).toBe(0);
  });

  it('addPriorAnswers：summary 为空 → 拒收', () => {
    const { summary, stats } = apply(basePatch({
      addPriorAnswers: [
        { messageRef: 'm1', summary: '讲了三类融资渠道', evidenceIds: [], limitations: [] },
        { messageRef: 'm2', summary: '  ', evidenceIds: [], limitations: [] },
      ],
    }));
    expect(summary.state.priorAnswers.map(a => a.messageRef)).toEqual(['m1']);
    expect(stats.rejectedByShape).toBe(1);
  });

  it('摘要模型不能用 provenance/validation 自认证 constraint/priorAnswer', () => {
    const { summary } = apply(basePatch({
      addConstraints: [{
        type: 'language', value: '用中文', scope: 'conversation', sourceMessageId: 'm1', status: 'active',
        provenance: 'explicit_user', validation: 'validated',
      }],
      addPriorAnswers: [{
        messageRef: 'm2', summary: '旧回答', evidenceIds: [], limitations: [],
        question: '模型自己编的问题',
        provenance: 'assistant_message', validation: 'validated',
        taskIdentityKey: 'forged', sourceTaskId: 'forged-task', outputRef: 'forged-output',
      }],
    }));
    expect(summary.state.constraints[0].provenance).toBeUndefined();
    expect(summary.state.constraints[0].validation).toBeUndefined();
    expect(summary.state.priorAnswers[0].provenance).toBeUndefined();
    expect(summary.state.priorAnswers[0].validation).toBeUndefined();
    expect(summary.state.priorAnswers[0].taskIdentityKey).toBeUndefined();
    expect(summary.state.priorAnswers[0].sourceTaskId).toBeUndefined();
    expect(summary.state.priorAnswers[0].outputRef).toBeUndefined();
    // question 只由可信写入侧从 resolvedQuestion 取，模型报的一律不透传（面越小越好）
    expect(summary.state.priorAnswers[0].question).toBeUndefined();
  });

  it('upsertOpenThreads：status 越界 → 拒收', () => {
    const { summary, stats } = apply(basePatch({
      upsertOpenThreads: [
        { text: '还没查专项债', sourceMessageId: 'm1', status: 'open' },
        { text: '坏的', sourceMessageId: 'm1', status: '进行中' as never },
      ],
    }));
    expect(summary.state.openThreads.map(t => t.text)).toEqual(['还没查专项债']);
    expect(stats.rejectedByShape).toBe(1);
  });

  it('addCorrections：缺 correction → 拒收', () => {
    const { summary, stats } = apply(basePatch({
      addCorrections: [
        { sourceMessageId: 'm1', supersededRef: 'm2', correction: '不是三类是四类' },
        { sourceMessageId: 'm1', supersededRef: 'm2' } as never,
      ],
    }));
    expect(summary.state.corrections).toHaveLength(1);
    expect(stats.rejectedByShape).toBe(1);
  });

  it('addUserProvidedContext：缺 sourceMessageId → 拒收', () => {
    const { summary, stats } = apply(basePatch({
      addUserProvidedContext: [
        { text: '我是财政专业的', sourceMessageId: 'm1' },
        { text: '孤儿上下文' } as never,
      ],
    }));
    expect(summary.state.userProvidedContext).toHaveLength(1);
    expect(stats.rejectedByShape).toBe(1);
  });

  it('sanitizeSummaryPatch 可单独调用，不改入参且返回净化后的副本', () => {
    const patch = basePatch({
      addConstraints: [{ type: '乱写' as never, value: 'v', scope: 'turn', sourceMessageId: 'm1', status: 'active' }],
    });
    const { patch: cleaned, rejectedByShape } = sanitizeSummaryPatch(patch);
    expect(rejectedByShape).toBe(1);
    expect(cleaned.addConstraints).toEqual([]);
    // 入参原样：净化是纯函数，不就地改写调用方手里的 patch
    expect(patch.addConstraints).toHaveLength(1);
  });

  it('非对象元素（模型吐了裸字符串）同样单条拒收', () => {
    const { summary, stats } = apply(basePatch({
      addDecisions: ['就按方案 A' as never],
    }));
    expect(summary.state.decisions).toHaveLength(0);
    expect(stats.rejectedByShape).toBe(1);
  });
});

describe('ref 真值校验推广（A3-a）：假 ref 整条拒收并计数', () => {
  const validator = refValidatorFromTurns(realTurns);

  it('addConstraints[].sourceMessageId 编造 → 整条拒收', () => {
    const { summary, stats } = apply(basePatch({
      addConstraints: [
        { type: 'source', value: '真', scope: 'turn', sourceMessageId: 'm1', status: 'active' },
        { type: 'source', value: '假', scope: 'turn', sourceMessageId: 'm-编的', status: 'active' },
      ],
    }), validator);
    expect(summary.state.constraints.map(c => c.value)).toEqual(['真']);
    expect(stats.rejectedByRef).toBe(1);
    expect(stats.rejectedByShape).toBe(0);
  });

  it('addPriorAnswers[].messageRef 编造 → 整条拒收', () => {
    const { summary, stats } = apply(basePatch({
      addPriorAnswers: [
        { messageRef: 'm2', summary: '真', evidenceIds: [], limitations: [] },
        { messageRef: 'm-编的', summary: '假', evidenceIds: [], limitations: [] },
      ],
    }), validator);
    expect(summary.state.priorAnswers.map(a => a.summary)).toEqual(['真']);
    expect(stats.rejectedByRef).toBe(1);
  });

  it('addCorrections 的 sourceMessageId / supersededRef 任一编造 → 整条拒收；supersededRef 认 message: 前缀', () => {
    const { summary, stats } = apply(basePatch({
      addCorrections: [
        { sourceMessageId: 'm1', supersededRef: messageRef('m2'), correction: '真' },
        { sourceMessageId: 'm-编的', supersededRef: 'm2', correction: '假1' },
        { sourceMessageId: 'm1', supersededRef: 'm-编的', correction: '假2' },
      ],
    }), validator);
    expect(summary.state.corrections.map(c => c.correction)).toEqual(['真']);
    expect(stats.rejectedByRef).toBe(2);
  });

  it('supersededRef 是非 message 类 ref（book:xxx）→ 不做窗口校验，不被错杀（A3-e）', () => {
    // extractMessageId 对 book:/chapter: 原样返回，拿去跟消息 id 集合比对必然失配——
    // 一律走窗口校验等于「纠正一条书里的错误说法」永远记不下来。
    const { summary, stats } = apply(basePatch({
      addCorrections: [
        { sourceMessageId: 'm1', supersededRef: 'book:b-1', correction: '书里那句是第二版改过的' },
      ],
    }), validator);
    expect(summary.state.corrections.map(c => c.supersededRef)).toEqual(['book:b-1']);
    expect(stats.rejectedByRef).toBe(0);
  });

  it('supersededRef 指向已滑出窗口、但在既有 state 里出现过的老消息 → 不被错杀（A3-e）', () => {
    const prev = applySummaryPatch({
      prev: null,
      patch: basePatch({
        addPriorAnswers: [{ messageRef: 'm2', summary: '旧回答', evidenceIds: [], limitations: [] }],
      }),
      conversationId: 'c1', sourceHash: 'h', coveredThroughMessageId: 'm1',
      summarizerVersion: SUMMARIZER_VERSION, refValidator: alwaysValid,
    }).summary;
    // 新窗口里只剩 m9（m2 早已滑出），但 m2 还躺在 state.priorAnswers 里——它是我们自己
    // 写进摘要的真 id，不是模型现编的。
    const narrowWindow = refValidatorFromTurns([turn('m9')]);
    const { summary, stats } = applySummaryPatch({
      prev,
      patch: basePatch({
        addCorrections: [
          { sourceMessageId: 'm9', supersededRef: 'm2', correction: '前面那个回答说反了' },
          { sourceMessageId: 'm9', supersededRef: 'm-编的', correction: '这条才是编的' },
        ],
      }),
      conversationId: 'c1', sourceHash: 'h', coveredThroughMessageId: 'm9',
      summarizerVersion: SUMMARIZER_VERSION, refValidator: narrowWindow,
    });
    expect(summary.state.corrections.map(c => c.correction)).toEqual(['前面那个回答说反了']);
    expect(stats.rejectedByRef).toBe(1);
  });

  it('resolveThreadSourceIds 假 id → 拒收计数（不误关别的线程）', () => {
    const seeded = apply(basePatch({
      upsertOpenThreads: [{ text: '还没查专项债', sourceMessageId: 'm1', status: 'open' }],
    }), validator).summary;
    const { summary, stats } = applySummaryPatch({
      prev: seeded, patch: basePatch({ resolveThreadSourceIds: ['m-编的'] }),
      conversationId: 'c1', sourceHash: 'h', coveredThroughMessageId: 'm1',
      summarizerVersion: SUMMARIZER_VERSION, refValidator: validator,
    });
    expect(summary.state.openThreads[0].status).toBe('open');
    expect(stats.rejectedByRef).toBe(1);
    expect(stats.fieldCounts.resolvedThreadSourceIds).toBe(0);
  });

  it('fieldCounts 统计的是「通过校验进入应用」的条数（含被内容去重跳过的）', () => {
    const { summary, stats } = apply(basePatch({
      addConstraints: [
        { type: 'source', value: '只看书', scope: 'turn', sourceMessageId: 'm1', status: 'active' },
        { type: 'source', value: '只看书', scope: 'turn', sourceMessageId: 'm1', status: 'active' },
      ],
      supersedeConstraintSourceIds: ['m2'],
    }), validator);
    expect(summary.state.constraints).toHaveLength(1);
    expect(stats.fieldCounts.constraints).toBe(2);
    expect(stats.fieldCounts.supersededConstraintSourceIds).toBe(1);
  });
});
