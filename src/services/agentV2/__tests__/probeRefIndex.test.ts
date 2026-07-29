/**
 * probeRefIndex.test.ts — ref 全集与真值校验（BEV-361 §3.4）
 */
import { describe, it, expect } from 'vitest';
import { buildRefIndex, validateTargets } from '../probe';
import { probeContext } from '../testing';
import {
  SUMMARY_SCHEMA_VERSION,
  bookRef,
  chapterRef,
  messageRef,
  selectionRef,
  topicRef,
  type RollingSummary,
  type ScopeTarget,
} from '../protocol';

function summaryWithReferent(targetRef: string): RollingSummary {
  return {
    conversationId: 'conversation-1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion: 'v', status: 'current', coveredThroughMessageId: 'm-1', sourceHash: 'h',
    state: {
      userProvidedContext: [], constraints: [], decisions: [], priorAnswers: [],
      openThreads: [], corrections: [],
      referents: [{
        expression: '第二个观点', targetRef, label: '规模扩张会降低成本',
        lastMentionMessageId: 'm-1',
      }],
    },
  };
}

describe('buildRefIndex', () => {
  it('收录焦点、召回片段与摘要 referents', () => {
    const index = buildRefIndex(probeContext({
      focus: {
        selection: { ref: selectionRef('task-1'), label: '选区', preview: '正文' },
        currentBook: { ref: bookRef('b-1'), label: '《活着》' },
        currentTopic: { ref: topicRef('t-1'), label: '现实主义' },
        mentionedResources: [{ ref: bookRef('b-2'), label: '《反脆弱》' }],
      },
      memory: {
        recentTurns: [],
        recalledTurns: [{ ref: messageRef('m-9'), role: 'assistant', excerpt: '旧回答' }],
        rollingSummary: summaryWithReferent(messageRef('m-1')),
      },
    }));
    expect([...index.keys()].sort()).toEqual([
      'book:b-1', 'book:b-2', 'message:m-1', 'message:m-9', 'selection:task-1', 'topic:t-1',
    ]);
    expect(index.get(bookRef('b-1'))?.type).toBe('current_book');
    expect(index.get(bookRef('b-2'))?.type).toBe('named_book');
    expect(index.get(messageRef('m-9'))?.type).toBe('prior_turn');
  });

  it('近期原文的 messageId 不入全集（payload 里不带 ref，模型无从合法引用）', () => {
    const index = buildRefIndex(probeContext({
      focus: {},
      memory: {
        recentTurns: [
          { messageId: 'm-100', role: 'user', content: '你好', createdAt: '2026-07-24T00:00:00.000Z' },
        ],
      },
    }));
    expect(index.size).toBe(0);
  });

  it('章节不入全集（ScopeTarget 无章节类型），不合命名约定的 ref 也不入', () => {
    const index = buildRefIndex(probeContext({
      focus: {
        currentBook: { ref: bookRef('b-1'), label: '《活着》' },
        currentChapter: { ref: chapterRef('b-1', 'chap01.xhtml'), label: '第一章' },
        mentionedResources: [{ ref: 'book-2', label: '旧写法' }],
      },
    }));
    expect([...index.keys()]).toEqual([bookRef('b-1')]);
  });

  it('用户刚选中的候选 ref 仍可引用（否则重探会把它当编造的剔掉）', () => {
    const index = buildRefIndex(probeContext({
      focus: {},
      task: {
        userMessage: '就是那本',
        pendingDecision: {
          originalQuestion: '你指的是哪一本？',
          selectedOption: { id: bookRef('b-7'), label: '余华《活着》', targetRefs: [bookRef('b-7')] },
        },
      },
    }));
    expect(index.get(bookRef('b-7'))?.label).toBe('余华《活着》');
  });

  // ── BEV-380：书目类条目语言标注 ──────────────────────────────────────────

  it('current_book/named_book 条目按 bookLanguages 打上 language（其余类型不打）', () => {
    const index = buildRefIndex(probeContext({
      focus: {
        currentBook: { ref: bookRef('b-1'), label: '《The Window Has Closed》' },
        currentTopic: { ref: topicRef('t-1'), label: '现实主义' },
        mentionedResources: [{ ref: bookRef('b-2'), label: '《活着》' }],
      },
      bookLanguages: { 'b-1': 'en', 'b-2': 'zh' },
    }));
    expect(index.get(bookRef('b-1'))?.language).toBe('en');
    expect(index.get(bookRef('b-2'))?.language).toBe('zh');
    expect(index.get(topicRef('t-1'))?.language).toBeUndefined();
  });

  it('bookLanguages 未覆盖或缺省时 language 保持 undefined（判不准宁可不标）', () => {
    const index = buildRefIndex(probeContext({
      focus: { currentBook: { ref: bookRef('b-1'), label: '《活着》' } },
    }));
    expect(index.get(bookRef('b-1'))?.language).toBeUndefined();

    const indexPartial = buildRefIndex(probeContext({
      focus: { currentBook: { ref: bookRef('b-1'), label: '《活着》' } },
      bookLanguages: { 'b-9': 'en' }, // 不含 b-1
    }));
    expect(indexPartial.get(bookRef('b-1'))?.language).toBeUndefined();
  });

  it('language 不流入 validateTargets 产出的 ScopeTarget（不能污染落库协议字段）', () => {
    const index = buildRefIndex(probeContext({
      focus: { currentBook: { ref: bookRef('b-1'), label: '《活着》' } },
      bookLanguages: { 'b-1': 'zh' },
    }));
    const result = validateTargets(
      [{ type: 'current_book', ref: bookRef('b-1'), label: '模型填的标签' }],
      index,
    );
    expect(result.kept).toEqual([{ type: 'current_book', ref: bookRef('b-1'), label: '《活着》' }]);
    expect(Object.keys(result.kept[0])).not.toContain('language');
  });
});

describe('validateTargets', () => {
  const index = buildRefIndex(probeContext());
  const target = (over: Partial<ScopeTarget> = {}): ScopeTarget => ({
    type: 'current_book', ref: bookRef('b-1'), label: '《活着》', ...over,
  });

  it('编造的 ref 被剔除并报 unknown_ref', () => {
    const result = validateTargets([target({ ref: bookRef('made-up') })], index);
    expect(result.kept).toEqual([]);
    expect(result.rejections).toEqual([{ ref: bookRef('made-up'), reason: 'unknown_ref' }]);
  });

  it('type 与 label 一律以索引真值覆盖（type 错会改变研究环检索路径）', () => {
    const result = validateTargets(
      [target({ type: 'named_book', label: '模型改的名字' })],
      index,
    );
    expect(result.kept).toEqual([{ type: 'current_book', ref: bookRef('b-1'), label: '《活着》' }]);
    expect(result.rejections).toEqual([{ ref: bookRef('b-1'), reason: 'type_mismatch' }]);
  });

  it('同 ref 去重', () => {
    const result = validateTargets([target(), target()], index);
    expect(result.kept).toHaveLength(1);
  });
});
